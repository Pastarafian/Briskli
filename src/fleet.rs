use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::crypto::SuiteId;
use crate::harness::origin_server::{OriginDagServer, StaticServeOptions};
use crate::proxy::reverse_proxy::{ProxyGatewayOptions, ProxyTabState, ReverseProxyGateway};
use crate::seed::magnet_cas::ProjectCustodyVault;
use crate::telemetry::log_stream::{rainbow_color_name, unix_secs_now, LogInput, LogStreamHub};
use crate::vault::git_vault::{crawl_dag_allowlist, crawl_static_dir_allowlist, SealedNode};
use crate::vault::lock_table::GlobalLockTable;

#[allow(dead_code)]
pub struct ActiveTabSlot {
    pub tab_id: u8,
    pub tab_color: &'static str,
    pub entry_rel: String,
    pub entry_route: String,
    pub locked_paths: Vec<PathBuf>,
    pub idle_ttl_secs: u64,
    pub opened_secs: u64,
    pub proxy: ReverseProxyGateway,
    pub origin: Arc<OriginDagServer>,
}

#[derive(Debug, Clone)]
pub struct TabSummary {
    pub tab_id: u8,
    pub tab_color: &'static str,
    pub entry_rel: String,
    pub is_live: bool,
    pub state: Option<ProxyTabState>,
    pub activity_badge: &'static str,
}

pub struct TabFleetManager {
    workspace_root: PathBuf,
    suite: SuiteId,
    vault: Arc<ProjectCustodyVault>,
    locks: GlobalLockTable,
    logs: Arc<LogStreamHub>,
    tabs: Mutex<BTreeMap<u8, ActiveTabSlot>>,
}

#[allow(dead_code)]
impl TabFleetManager {
    pub fn new(
        workspace_root: &Path,
        suite: SuiteId,
        logs: Arc<LogStreamHub>,
    ) -> Result<Arc<Self>, String> {
        Self::new_with_vault_root(workspace_root, workspace_root, suite, logs)
    }

    pub fn new_with_vault_root(
        workspace_root: &Path,
        telemetry_root: &Path,
        suite: SuiteId,
        logs: Arc<LogStreamHub>,
    ) -> Result<Arc<Self>, String> {
        let vault_dir = telemetry_root.join(".briskli");
        let vault = ProjectCustodyVault::init_or_load_at(
            workspace_root,
            &vault_dir,
            suite,
            Arc::clone(&logs),
        )?;
        Ok(Arc::new(Self {
            workspace_root: workspace_root.to_path_buf(),
            suite,
            vault,
            locks: GlobalLockTable::new_with_journal(Some(vault_dir.join("locks.jsonl"))),
            logs,
            tabs: Mutex::new(BTreeMap::new()),
        }))
    }

    pub fn vault(&self) -> &Arc<ProjectCustodyVault> {
        &self.vault
    }

    pub fn logs(&self) -> &Arc<LogStreamHub> {
        &self.logs
    }

    pub fn locks(&self) -> &GlobalLockTable {
        &self.locks
    }

    pub fn open_tab(
        &self,
        tab_id: u8,
        entry_rel: &str,
        requested_proxy_port: u16,
        idle_ttl_secs: u64,
    ) -> Result<ProxyTabState, String> {
        self.open_tab_with_cycle(tab_id, entry_rel, requested_proxy_port, idle_ttl_secs, 0)
    }

    pub fn open_tab_with_cycle(
        &self,
        tab_id: u8,
        entry_rel: &str,
        requested_proxy_port: u16,
        idle_ttl_secs: u64,
        deadman_cycle_secs: u64,
    ) -> Result<ProxyTabState, String> {
        let sealed_nodes = crawl_dag_allowlist(&self.workspace_root, entry_rel)?;
        let mut proxy_opts = ProxyGatewayOptions::default();
        proxy_opts.idle_ttl_secs = idle_ttl_secs;
        proxy_opts.deadman_cycle_secs = deadman_cycle_secs;
        self.start_tab_slot(
            tab_id,
            entry_rel,
            requested_proxy_port,
            idle_ttl_secs,
            &sealed_nodes,
            StaticServeOptions::default(),
            proxy_opts,
        )
    }

    pub fn open_static_dir_tab(
        &self,
        tab_id: u8,
        explicit_entry: Option<&str>,
        requested_proxy_port: u16,
        idle_ttl_secs: u64,
        rate_limit_max_req: usize,
    ) -> Result<ProxyTabState, String> {
        self.open_static_dir_tab_with_cycle(
            tab_id,
            explicit_entry,
            requested_proxy_port,
            idle_ttl_secs,
            rate_limit_max_req,
            0,
        )
    }

    pub fn open_static_dir_tab_with_cycle(
        &self,
        tab_id: u8,
        explicit_entry: Option<&str>,
        requested_proxy_port: u16,
        idle_ttl_secs: u64,
        rate_limit_max_req: usize,
        deadman_cycle_secs: u64,
    ) -> Result<ProxyTabState, String> {
        let allowlist = crawl_static_dir_allowlist(&self.workspace_root, explicit_entry)?;
        let entry_rel = allowlist
            .nodes
            .first()
            .map(|n| n.rel_path.clone())
            .unwrap_or_else(|| "index.html".to_string());
        let serve_opts = StaticServeOptions {
            static_dir_mode: true,
            is_tkg_airgap: allowlist.is_tkg_airgap,
            custom_headers: allowlist.custom_headers,
            dual_leaf_attest: format!("slhdsa={}", self.vault.pub_fingerprint16()),
        };
        let proxy_opts = ProxyGatewayOptions {
            rate_limit_max_req,
            allow_localhost_host_alias: true,
            idle_ttl_secs,
            deadman_cycle_secs,
        };
        self.start_tab_slot(
            tab_id,
            &entry_rel,
            requested_proxy_port,
            idle_ttl_secs,
            &allowlist.nodes,
            serve_opts,
            proxy_opts,
        )
    }

    fn start_tab_slot(
        &self,
        tab_id: u8,
        entry_rel: &str,
        requested_proxy_port: u16,
        idle_ttl_secs: u64,
        sealed_nodes: &[SealedNode],
        serve_opts: StaticServeOptions,
        proxy_opts: ProxyGatewayOptions,
    ) -> Result<ProxyTabState, String> {
        if !(1..=7).contains(&tab_id) {
            return Err("Rainbow tab index must be in 1..=7".to_string());
        }

        // Stop any existing instance cleanly first so +R refcounts balance.
        self.close_tab(tab_id);

        let locked_paths: Vec<PathBuf> = sealed_nodes.iter().map(|n| n.abs_path.clone()).collect();
        self.locks.acquire_all(&locked_paths)?;

        let origin = match OriginDagServer::start_with_options(
            tab_id,
            self.suite,
            sealed_nodes,
            requested_proxy_port,
            Arc::clone(&self.vault),
            Arc::clone(&self.logs),
            serve_opts,
        ) {
            Ok(o) => Arc::new(o),
            Err(e) => {
                self.locks.release_all(&locked_paths);
                return Err(e);
            }
        };

        let proxy = match ReverseProxyGateway::start_with_options(
            tab_id,
            self.suite,
            requested_proxy_port,
            Arc::clone(&origin),
            Arc::clone(&self.vault),
            self.locks.clone(),
            Arc::clone(&self.logs),
            proxy_opts,
        ) {
            Ok(p) => p,
            Err(e) => {
                self.locks.release_all(&locked_paths);
                return Err(e);
            }
        };

        let st = proxy.state_snapshot();
        let entry_route = origin.entry_route().to_string();
        if let Ok(mut guard) = self.tabs.lock() {
            guard.insert(
                tab_id,
                ActiveTabSlot {
                    tab_id,
                    tab_color: rainbow_color_name(tab_id),
                    entry_rel: entry_rel.to_string(),
                    entry_route,
                    locked_paths,
                    idle_ttl_secs,
                    opened_secs: unix_secs_now(),
                    proxy,
                    origin,
                },
            );
        }
        Ok(st)
    }

    pub fn close_tab(&self, tab_id: u8) {
        let removed = if let Ok(mut guard) = self.tabs.lock() {
            guard.remove(&tab_id)
        } else {
            None
        };
        if let Some(mut slot) = removed {
            slot.proxy.stop();
            self.locks.release_all(&slot.locked_paths);
            self.logs.record(LogInput {
                tab_id,
                category: "CUSTODY_LOCK",
                suite: self.suite.label(),
                kem_group: self.suite.expected_kem(),
                method: "CLOSE",
                uri: &slot.entry_route,
                status: 200,
                bytes: 0,
                duration_us: 0,
                etag: "",
                page_title: "",
                magnet_xt: "",
                message: "Closed Tab ReverseProxy & restored prior write bits on non-policy files",
            });
        }
    }

    pub fn close_all(&self) {
        let ids: Vec<u8> = self
            .tabs
            .lock()
            .map(|g| g.keys().copied().collect())
            .unwrap_or_default();
        for id in ids {
            self.close_tab(id);
        }
    }

    pub fn sweep_expired_tabs(&self) {
        let now = unix_secs_now();
        let mut to_close: Vec<u8> = Vec::new();
        if let Ok(guard) = self.tabs.lock() {
            for (id, slot) in guard.iter() {
                if slot.proxy.is_deadman_closed() {
                    to_close.push(*id);
                    continue;
                }
                let st = slot.proxy.state_snapshot();
                let last = st.last_hit_secs.max(slot.opened_secs);
                if st.deadman_active {
                    slot.proxy.tick_deadman_cycle();
                } else if slot.idle_ttl_secs > 0 && now.saturating_sub(last) >= slot.idle_ttl_secs {
                    let _ = slot
                        .proxy
                        .arm_deadman_gate(slot.idle_ttl_secs.clamp(5, 60));
                }
            }
        }
        for id in to_close {
            self.close_tab(id);
        }
    }

    pub fn list_summaries(&self) -> Vec<TabSummary> {
        let now = unix_secs_now();
        let guard = match self.tabs.lock() {
            Ok(g) => g,
            Err(_) => return Vec::new(),
        };
        (1..=7u8)
            .map(|id| {
                if let Some(slot) = guard.get(&id) {
                    let st = slot.proxy.state_snapshot();
                    let badge = if st.last_error.is_some() {
                        "ind-error"
                    } else if st.deadman_active {
                        "ind-warn"
                    } else if st.last_hit_secs > 0 && now.saturating_sub(st.last_hit_secs) <= 60 {
                        "ind-active"
                    } else {
                        "ind-idle"
                    };
                    TabSummary {
                        tab_id: id,
                        tab_color: rainbow_color_name(id),
                        entry_rel: slot.entry_rel.clone(),
                        is_live: true,
                        state: Some(st),
                        activity_badge: badge,
                    }
                } else {
                    TabSummary {
                        tab_id: id,
                        tab_color: rainbow_color_name(id),
                        entry_rel: String::new(),
                        is_live: false,
                        state: None,
                        activity_badge: "ind-off",
                    }
                }
            })
            .collect()
    }

    pub fn prompt_for_tab(&self, tab_id: u8) -> Option<String> {
        let guard = self.tabs.lock().ok()?;
        let slot = guard.get(&tab_id)?;
        let st = slot.proxy.state_snapshot();
        Some(format!(
            "Use the Briskli web server: https://127.0.0.1:{}{} (pin: {}) to understand this workflow and the documentation for this workspace",
            st.proxy_port, slot.entry_route, st.spki_pin
        ))
    }

    pub fn error_snippet_for_tab(&self, tab_id: u8) -> Option<String> {
        let guard = self.tabs.lock().ok()?;
        let slot = guard.get(&tab_id)?;
        let st = slot.proxy.state_snapshot();
        let code = st.last_error.unwrap_or(st.last_status);
        Some(format!(
            "Tab {} ({}) ERROR #{} on https://127.0.0.1:{}{} :: {}",
            tab_id,
            slot.tab_color,
            code,
            st.proxy_port,
            slot.entry_route,
            st.last_repair_note
        ))
    }

    pub fn acknowledge_error_for_tab(&self, tab_id: u8) -> Option<String> {
        let snip = self.error_snippet_for_tab(tab_id)?;
        if let Ok(guard) = self.tabs.lock() {
            if let Some(slot) = guard.get(&tab_id) {
                let _ = slot.proxy.clear_soft_error();
            }
        }
        Some(snip)
    }

    pub fn set_tab_idle_ttl(&self, tab_id: u8, idle_ttl_secs: u64) {
        if let Ok(mut guard) = self.tabs.lock() {
            if let Some(slot) = guard.get_mut(&tab_id) {
                slot.idle_ttl_secs = idle_ttl_secs;
                slot.proxy.set_idle_ttl_secs(idle_ttl_secs);
            }
        }
    }

    pub fn arm_deadman_tab(&self, tab_id: u8) -> Result<String, String> {
        let guard = self.tabs.lock().map_err(|_| "Tabs mutex poisoned")?;
        let slot = guard
            .get(&tab_id)
            .ok_or_else(|| format!("Tab {tab_id} is not running"))?;
        slot.proxy.arm_deadman_gate(0)
    }

    pub fn force_deadman_cycle_tab(&self, tab_id: u8) -> Option<String> {
        let guard = self.tabs.lock().ok()?;
        let slot = guard.get(&tab_id)?;
        slot.proxy.force_deadman_cycle()
    }

    pub fn is_tab_live(&self, tab_id: u8) -> bool {
        self.tabs
            .lock()
            .map(|g| g.contains_key(&tab_id))
            .unwrap_or(false)
    }

    pub fn force_custody_scan_tab(&self, tab_id: u8) -> Result<usize, String> {
        let guard = self.tabs.lock().map_err(|_| "Tabs mutex poisoned")?;
        let slot = guard
            .get(&tab_id)
            .ok_or_else(|| format!("Tab {tab_id} is not running"))?;
        slot.proxy.force_custody_scan()
    }
}

impl Drop for TabFleetManager {
    fn drop(&mut self) {
        self.close_all();
    }
}

pub fn copy_to_clipboard(text: &str) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("Clipboard init: {e}"))?;
    cb.set_text(text.to_string())
        .map_err(|e| format!("Clipboard write: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::reverse_proxy::fetch_pinned_https;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn full_reverse_proxy_http_logging_shamir_magnet_heal_and_signed_rotation() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_fleet_e2e_{uniq}"));
        fs::create_dir_all(ws.join("_assets")).unwrap();
        fs::write(ws.join("_assets/tkg.css"), "body{background-color:rgb(255,255,255);}").unwrap();

        let v1 = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Bugfix DAG v1</title><link rel=\"stylesheet\" href=\"_assets/tkg.css\"></head><body><a href=\"sub.html\">Sub</a></body></html>";
        let sub = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Sub Node</title></head><body>Sub</body></html>";
        fs::write(ws.join("dag.html"), v1).unwrap();
        fs::write(ws.join("sub.html"), sub).unwrap();

        let logs = LogStreamHub::new(Some(&ws), false);
        let fleet = TabFleetManager::new(&ws, SuiteId::Suite01AgileHybridPqc, Arc::clone(&logs)).unwrap();
        let st = fleet.open_tab(1, "dag.html", 0, 1800).unwrap();

        // 1. Healthy GET over X25519MLKEM768 + ML-DSA-65 pinned TLS 1.3
        let (code, kem, head, body) =
            fetch_pinned_https(SuiteId::Suite01AgileHybridPqc, st.proxy_port, &st.spki_pin, "GET", "/dag.html", None, &[])
                .unwrap();
        assert_eq!(code, 200);
        assert_eq!(kem, "X25519MLKEM768");
        assert!(String::from_utf8_lossy(&body).contains("Bugfix DAG v1"));
        assert!(head.contains("X-Briskli-Magnet: magnet:?xt=urn:sha384:"));

        // Verify full multi-record (>50 KB) transfer over TLS 1.3 BIO pair
        let big_css = "body{background-color:rgb(255,255,255);}\n".repeat(1300);
        GlobalLockTable::set_readonly(&ws.join("_assets/tkg.css"), false).unwrap();
        fs::write(ws.join("_assets/tkg.css"), &big_css).unwrap();
        fleet.vault().sign_dev_document("_assets/tkg.css", &ws.join("_assets/tkg.css")).unwrap();
        let (c_big, _, _, body_big) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/_assets/tkg.css",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_big, 200);
        assert_eq!(body_big.len(), big_css.len());

        // Extract ETag -> verify 304 Not Modified
        let etag = head
            .lines()
            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("etag")).map(|(_, v)| v.trim().to_string()))
            .unwrap();
        let (c304, _, _, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[("If-None-Match", &etag)],
        )
        .unwrap();
        assert_eq!(c304, 304);

        // 2. Host-pin error (#400), Traversal block (#403), Method block (#405)
        let (c400, _, _, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            Some("evil.example:443"),
            &[],
        )
        .unwrap();
        assert_eq!(c400, 400);

        let (c403, _, _, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/../../secret",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c403, 403);
        let snip403 = fleet.acknowledge_error_for_tab(1).unwrap();
        assert!(snip403.contains("ERROR #403"));
        assert_eq!(fleet.list_summaries()[0].state.as_ref().unwrap().last_error, None);

        let (c405, _, _, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "POST",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c405, 405);

        // 3. Unsigned tamper -> Shamir 3-of-5 + Magnet automatically reverts disk + returns ERROR #423
        GlobalLockTable::set_readonly(&ws.join("dag.html"), false).unwrap();
        fs::write(ws.join("dag.html"), b"UNAUTHORIZED_AGENT_EDIT").unwrap();
        let (c423, _, _, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c423, 423);
        let _ = fleet.acknowledge_error_for_tab(1);
        assert_eq!(fleet.list_summaries()[0].state.as_ref().unwrap().last_error, Some(423));
        assert_eq!(fs::read_to_string(ws.join("dag.html")).unwrap(), v1);
        assert!(GlobalLockTable::is_readonly(&ws.join("dag.html")));

        // Subsequent clean GET succeeds (auto-repaired!)
        let (c_after, _, _, body_after) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_after, 200);
        assert_eq!(String::from_utf8_lossy(&body_after), v1);

        // 4. Legitimate signed dev rotation (SLH-DSA-SHA2-256s) -> hot-swaps behind SAME proxy port + pin
        let v2 = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Bugfix DAG v2</title><link rel=\"stylesheet\" href=\"_assets/tkg.css\"></head><body><a href=\"sub.html\">Updated V2</a></body></html>";
        GlobalLockTable::set_readonly(&ws.join("dag.html"), false).unwrap();
        fs::write(ws.join("dag.html"), v2).unwrap();
        fleet.vault().sign_dev_document("dag.html", &ws.join("dag.html")).unwrap();

        let (c_v2, _, _, body_v2) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_v2, 200);
        assert_eq!(String::from_utf8_lossy(&body_v2), v2);

        // Verify live HTML log view & persistent HTTP stream log file
        let (c_logs, _, _, body_logs) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/__briskli/logs",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_logs, 200);
        assert!(String::from_utf8_lossy(&body_logs).contains("Live HTTP &amp; Magnet Auto-Repair Log Stream"));

        fleet.close_all();
        assert!(!GlobalLockTable::is_readonly(&ws.join("dag.html")));
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn deadman_switch_redirects_cycles_short_code_resumes_on_yes_and_closes_on_no() {
        use crate::proxy::reverse_proxy::fetch_pinned_https_with_body;

        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_deadman_e2e_{uniq}"));
        fs::create_dir_all(ws.join("_assets")).unwrap();
        fs::write(ws.join("_assets/tkg.css"), "body{background-color:rgb(255,255,255);}").unwrap();
        let doc = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Deadman Test Node</title><link rel=\"stylesheet\" href=\"_assets/tkg.css\"></head><body>Live Content</body></html>";
        fs::write(ws.join("dag.html"), doc).unwrap();

        let logs = LogStreamHub::new(Some(&ws), false);
        let fleet = TabFleetManager::new(&ws, SuiteId::Suite01AgileHybridPqc, Arc::clone(&logs)).unwrap();
        let st = fleet.open_tab_with_cycle(1, "dag.html", 0, 1800, 15).unwrap();

        // 1. Arm Deadman Switch -> GET /dag.html returns 302 Found to /__briskli/deadman/<CODE1>?next=%2Fdag.html
        let code1 = fleet.arm_deadman_tab(1).unwrap();
        assert_eq!(code1.len(), 5);
        let (c_redir, _, h_redir, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_redir, 302);
        let loc_line = h_redir
            .lines()
            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.trim().to_string()))
            .unwrap();
        assert!(loc_line.starts_with(&format!("/__briskli/deadman/{code1}")));

        // 2. Fetch Deadman Switch page -> verify prompt & hidden verify/close forms
        let (c_dm, _, _, b_dm) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            &loc_line,
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_dm, 200);
        let html_dm = String::from_utf8_lossy(&b_dm);
        assert!(html_dm.contains("Are you still using this server?"));
        assert!(html_dm.contains(&code1));
        assert!(html_dm.contains("/__briskli/deadman/verify"));
        assert!(html_dm.contains("/__briskli/deadman/close"));

        // 3. Cycle short code -> CODE2; hitting old CODE1 redirects to CODE2
        let code2 = fleet.force_deadman_cycle_tab(1).unwrap();
        assert_ne!(code2, code1);
        let (c_stale, _, h_stale, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            &format!("/__briskli/deadman/{code1}?next=%2Fdag.html"),
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_stale, 302);
        assert!(h_stale.contains(&format!("/__briskli/deadman/{code2}")));

        // 4. Stale subdomain host redirects to 127.0.0.1 deadman; active subdomain host serves gate page!
        let (c_sub_stale, _, h_sub_stale, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            Some(&format!("{}.localhost:{}", code1.to_ascii_lowercase(), st.proxy_port)),
            &[],
        )
        .unwrap();
        assert_eq!(c_sub_stale, 302);
        assert!(h_sub_stale.contains(&format!("https://127.0.0.1:{}/__briskli/deadman", st.proxy_port)));

        let (c_sub_ok, _, h_sub_ok, _) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            Some(&format!("{}.localhost:{}", code2.to_ascii_lowercase(), st.proxy_port)),
            &[],
        )
        .unwrap();
        assert_eq!(c_sub_ok, 302);
        assert!(h_sub_ok.contains(&format!("/__briskli/deadman/{code2}")));

        // 5. Fetch active gate HTML for CODE2, extract verify_nonce, wrong attempt cycles -> CODE3
        let (c_dm2, _, _, b_dm2) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            &format!("/__briskli/deadman/{code2}?next=%2Fdag.html"),
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_dm2, 200);
        let html_dm2 = String::from_utf8_lossy(&b_dm2);
        let nonce2 = html_dm2
            .split("name=\"nonce\" value=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .unwrap()
            .to_string();

        let bad_post = format!("nonce={nonce2}&next=%2Fdag.html&confirm=WRONG%20yes");
        let (c_bad, _, h_bad, _) = fetch_pinned_https_with_body(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "POST",
            "/__briskli/deadman/verify",
            None,
            &[("Content-Type", "application/x-www-form-urlencoded")],
            bad_post.as_bytes(),
        )
        .unwrap();
        assert_eq!(c_bad, 303);
        let loc_code3 = h_bad
            .lines()
            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.trim().to_string()))
            .unwrap();
        let code3 = fleet.list_summaries()[0].state.as_ref().unwrap().deadman_code.clone().unwrap();
        assert_ne!(code3, code2);
        assert!(loc_code3.contains(&code3));

        // 6. Fetch CODE3 page, submit `<CODE3> yes` -> 303 See Other to /dag.html -> GET /dag.html 200 OK!
        let (_, _, _, b_dm3) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            &format!("/__briskli/deadman/{code3}?next=%2Fdag.html"),
            None,
            &[],
        )
        .unwrap();
        let html_dm3 = String::from_utf8_lossy(&b_dm3);
        let nonce3 = html_dm3
            .split("name=\"nonce\" value=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .unwrap()
            .to_string();
        let good_post = format!("nonce={nonce3}&next=%2Fdag.html&confirm={code3}+yes");
        let (c_ok, _, h_ok, _) = fetch_pinned_https_with_body(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "POST",
            "/__briskli/deadman/verify",
            None,
            &[("Content-Type", "application/x-www-form-urlencoded")],
            good_post.as_bytes(),
        )
        .unwrap();
        assert_eq!(c_ok, 303);
        assert!(h_ok.contains("/dag.html"));

        let (c_resumed, _, _, b_resumed) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            "/dag.html",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(c_resumed, 200);
        assert_eq!(String::from_utf8_lossy(&b_resumed), doc);

        // 7. Re-arm and click fast 1-click "No" (/__briskli/deadman/close) -> sweep_expired_tabs closes port & unlocks +R
        let code4 = fleet.arm_deadman_tab(1).unwrap();
        let (_, _, _, b_dm4) = fetch_pinned_https(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "GET",
            &format!("/__briskli/deadman/{code4}?next=%2Fdag.html"),
            None,
            &[],
        )
        .unwrap();
        let html_dm4 = String::from_utf8_lossy(&b_dm4);
        let close_nonce = html_dm4
            .split("name=\"nonce\" value=\"")
            .nth(2)
            .and_then(|s| s.split('"').next())
            .unwrap()
            .to_string();
        let (c_closed, _, _, b_closed) = fetch_pinned_https_with_body(
            SuiteId::Suite01AgileHybridPqc,
            st.proxy_port,
            &st.spki_pin,
            "POST",
            "/__briskli/deadman/close",
            None,
            &[("Content-Type", "application/x-www-form-urlencoded")],
            format!("nonce={close_nonce}").as_bytes(),
        )
        .unwrap();
        assert_eq!(c_closed, 200);
        assert!(String::from_utf8_lossy(&b_closed).contains("Localhost Server Closed Cleanly"));

        fleet.sweep_expired_tabs();
        assert!(!fleet.is_tab_live(1));
        assert!(!GlobalLockTable::is_readonly(&ws.join("dag.html")));
        let _ = fs::remove_dir_all(&ws);
    }
}
