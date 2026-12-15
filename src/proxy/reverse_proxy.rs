use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::crypto::openssl_ffi::{OsslBioPairStream, SslCtx};
use crate::crypto::{suite_01_hybrid, suite_02_cnsa2, SuiteId};
use crate::harness::origin_server::{OriginDagServer, SealedRouteEntry};
use crate::proxy::deadman_gate::{
    render_deadman_closed_page, render_deadman_page, sanitize_return_path, url_decode_component,
    url_encode_component, DeadmanGateController, DeadmanVerifyOutcome, LoopbackHostCheck,
    DEADMAN_CSS,
};
use crate::seed::magnet_cas::{HealOutcome, ProjectCustodyVault};
use crate::telemetry::log_stream::{unix_secs_now, LogInput, LogStreamHub};
use crate::vault::lock_table::GlobalLockTable;

const MAX_URI_LEN: usize = 2048;
const MAX_HDR_LEN: usize = 8192;
const MAX_DEADMAN_BODY: usize = 1024;
const RATE_LIMIT_WINDOW_SECS: u64 = 10;
const RATE_LIMIT_MAX_REQ: usize = 120;
const MAX_CONCURRENT_PROXY_WORKERS: usize = 32;

#[derive(Debug, Clone)]
pub struct ProxyGatewayOptions {
    pub rate_limit_max_req: usize,
    pub allow_localhost_host_alias: bool,
    pub idle_ttl_secs: u64,
    pub deadman_cycle_secs: u64,
}

impl Default for ProxyGatewayOptions {
    fn default() -> Self {
        Self {
            rate_limit_max_req: RATE_LIMIT_MAX_REQ,
            allow_localhost_host_alias: false,
            idle_ttl_secs: 0,
            deadman_cycle_secs: 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProxyTabState {
    pub tab_id: u8,
    pub proxy_port: u16,
    pub spki_pin: String,
    pub bridge_spki_pin: String,
    pub primary_pem_path: Option<PathBuf>,
    pub bridge_pem_path: Option<PathBuf>,
    pub dual_leaf_attest: String,
    pub suite: SuiteId,
    pub last_hit_secs: u64,
    pub last_status: u16,
    pub last_error: Option<u16>,
    pub last_title: String,
    pub last_node_idx: usize,
    pub total_nodes: usize,
    pub total_requests: u64,
    pub total_repairs: u64,
    pub total_rotations: u64,
    pub last_repair_note: String,
    pub deadman_active: bool,
    pub deadman_code: Option<String>,
    pub deadman_cycles: u64,
    pub deadman_closed: bool,
}

#[allow(dead_code)]
pub struct ReverseProxyGateway {
    tab_id: u8,
    proxy_port: u16,
    spki_pin: String,
    suite: SuiteId,
    cmvp_warning: Option<&'static str>,
    state: Arc<RwLock<ProxyTabState>>,
    origin: Arc<OriginDagServer>,
    vault: Arc<ProjectCustodyVault>,
    locks: GlobalLockTable,
    logs: Arc<LogStreamHub>,
    deadman: Arc<DeadmanGateController>,
    idle_ttl_secs: Arc<AtomicU64>,
    deadman_cycle_secs: u64,
    opened_secs: u64,
    shutdown: Arc<AtomicBool>,
    accept_handle: Option<JoinHandle<()>>,
    watcher_handle: Option<JoinHandle<()>>,
}

fn effective_deadman_cycle_secs(idle_ttl_secs: u64, explicit_cycle: u64) -> u64 {
    if explicit_cycle > 0 {
        explicit_cycle.clamp(5, 300)
    } else if idle_ttl_secs > 0 {
        idle_ttl_secs.clamp(5, 60)
    } else {
        30
    }
}

#[allow(dead_code)]
impl ReverseProxyGateway {
    pub fn start(
        tab_id: u8,
        suite: SuiteId,
        requested_port: u16,
        origin: Arc<OriginDagServer>,
        vault: Arc<ProjectCustodyVault>,
        locks: GlobalLockTable,
        logs: Arc<LogStreamHub>,
    ) -> Result<Self, String> {
        Self::start_with_options(
            tab_id,
            suite,
            requested_port,
            origin,
            vault,
            locks,
            logs,
            ProxyGatewayOptions::default(),
        )
    }

    pub fn start_with_options(
        tab_id: u8,
        suite: SuiteId,
        requested_port: u16,
        origin: Arc<OriginDagServer>,
        vault: Arc<ProjectCustodyVault>,
        locks: GlobalLockTable,
        logs: Arc<LogStreamHub>,
        options: ProxyGatewayOptions,
    ) -> Result<Self, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, requested_port))
            .map_err(|e| format!("ReverseProxy bind 127.0.0.1:{requested_port}: {e}"))?;
        let proxy_port = listener
            .local_addr()
            .map_err(|e| format!("ReverseProxy local_addr: {e}"))?
            .port();
        let _ = listener.set_nonblocking(true);
        origin.update_magnet_ports(proxy_port);

        let tls_mat = vault.build_server_tls()?;
        let ssl_ctx = tls_mat.ssl_ctx;
        let spki_pin = tls_mat.spki_pin;
        let bridge_spki_pin = tls_mat.bridge_spki_pin;
        let primary_pem_path = tls_mat.primary_pem_path;
        let bridge_pem_path = tls_mat.bridge_pem_path;
        let dual_leaf_attest = tls_mat.dual_leaf_attest;
        let cmvp_warning = tls_mat.cmvp_warning;
        if let Some(warn) = cmvp_warning {
            logs.record(LogInput {
                tab_id,
                category: "POLICY_WARN",
                suite: suite.label(),
                kem_group: suite.expected_kem(),
                method: "AUDIT",
                uri: "/__briskli/cmvp",
                status: 200,
                bytes: 0,
                duration_us: 0,
                etag: "",
                page_title: "",
                magnet_xt: "",
                message: warn,
            });
        }

        let initial_nodes = origin.snapshot_routes();
        let first = initial_nodes.first().map(|(_, e)| e);
        let opened_secs = unix_secs_now();
        let state = Arc::new(RwLock::new(ProxyTabState {
            tab_id,
            proxy_port,
            spki_pin: spki_pin.clone(),
            bridge_spki_pin: bridge_spki_pin.clone(),
            primary_pem_path: primary_pem_path.clone(),
            bridge_pem_path: bridge_pem_path.clone(),
            dual_leaf_attest: dual_leaf_attest.clone(),
            suite,
            last_hit_secs: 0,
            last_status: 200,
            last_error: None,
            last_title: first.map(|f| f.title.clone()).unwrap_or_default(),
            last_node_idx: first.map(|f| f.index_1based).unwrap_or(1),
            total_nodes: first.map(|f| f.total_nodes).unwrap_or(1),
            total_requests: 0,
            total_repairs: 0,
            total_rotations: 0,
            last_repair_note: "Nominal (Shamir 3-of-5 + Magnet armed)".to_string(),
            deadman_active: false,
            deadman_code: None,
            deadman_cycles: 0,
            deadman_closed: false,
        }));

        logs.record(LogInput {
            tab_id,
            category: "TLS_HANDSHAKE",
            suite: suite.label(),
            kem_group: suite.expected_kem(),
            method: "LISTEN",
            uri: &format!("https://127.0.0.1:{proxy_port}{}", origin.entry_route()),
            status: 200,
            bytes: 0,
            duration_us: 0,
            etag: "",
            page_title: first.map(|f| f.title.as_str()).unwrap_or(""),
            magnet_xt: first.map(|f| f.magnet.magnet_uri.as_str()).unwrap_or(""),
            message: &format!(
                "ReverseProxy armed on 127.0.0.1:{proxy_port} pin={spki_pin} bridge_pin={bridge_spki_pin}"
            ),
        });

        let shutdown = Arc::new(AtomicBool::new(false));
        let rate_window = Arc::new(Mutex::new(VecDeque::<Instant>::new()));
        let active_workers = Arc::new(AtomicUsize::new(0));
        let deadman = Arc::new(DeadmanGateController::new());
        let idle_ttl_atomic = Arc::new(AtomicU64::new(options.idle_ttl_secs));
        let cycle_secs = effective_deadman_cycle_secs(options.idle_ttl_secs, options.deadman_cycle_secs);

        let watch_shut = Arc::clone(&shutdown);
        let watch_origin = Arc::clone(&origin);
        let watch_vault = Arc::clone(&vault);
        let watch_locks = locks.clone();
        let watch_logs = Arc::clone(&logs);
        let watch_state = Arc::clone(&state);
        let watch_deadman = Arc::clone(&deadman);
        let watch_ttl = Arc::clone(&idle_ttl_atomic);

        let watcher_handle = thread::Builder::new()
            .name(format!("briskli-watcher-t{tab_id}"))
            .spawn(move || {
                let mut tick_count: u64 = 0;
                while !watch_shut.load(Ordering::Relaxed) {
                    let force_full_hash = tick_count % 20 == 0;
                    tick_count = tick_count.wrapping_add(1);
                    let _ = run_custody_pass(
                        tab_id,
                        suite,
                        proxy_port,
                        &watch_origin,
                        &watch_vault,
                        &watch_locks,
                        &watch_logs,
                        &watch_state,
                        force_full_hash,
                    );
                    sync_deadman_gate(
                        tab_id,
                        suite,
                        proxy_port,
                        opened_secs,
                        cycle_secs,
                        &watch_ttl,
                        &watch_deadman,
                        &watch_state,
                        &watch_logs,
                    );
                    for _ in 0..10 {
                        if watch_shut.load(Ordering::Relaxed) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(50));
                    }
                }
            })
            .map_err(|e| format!("spawn custody watcher: {e}"))?;

        let acc_shut = Arc::clone(&shutdown);
        let acc_ctx = Arc::clone(&ssl_ctx);
        let acc_origin = Arc::clone(&origin);
        let acc_vault = Arc::clone(&vault);
        let acc_locks = locks.clone();
        let acc_logs = Arc::clone(&logs);
        let acc_state = Arc::clone(&state);
        let acc_rate = Arc::clone(&rate_window);
        let acc_deadman = Arc::clone(&deadman);
        let acc_ttl = Arc::clone(&idle_ttl_atomic);

        let acc_workers = Arc::clone(&active_workers);
        let acc_opts = options;

        let accept_handle = thread::Builder::new()
            .name(format!("briskli-proxy-t{tab_id}"))
            .spawn(move || {
                while !acc_shut.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((tcp, _)) => {
                            while acc_workers.load(Ordering::Acquire) >= MAX_CONCURRENT_PROXY_WORKERS
                                && !acc_shut.load(Ordering::Relaxed)
                            {
                                thread::sleep(Duration::from_millis(2));
                            }
                            if acc_shut.load(Ordering::Relaxed) {
                                break;
                            }
                            let c_ctx = Arc::clone(&acc_ctx);
                            let c_origin = Arc::clone(&acc_origin);
                            let c_vault = Arc::clone(&acc_vault);
                            let c_locks = acc_locks.clone();
                            let c_logs = Arc::clone(&acc_logs);
                            let c_state = Arc::clone(&acc_state);
                            let c_rate = Arc::clone(&acc_rate);
                            let c_workers = Arc::clone(&acc_workers);
                            let c_opts = acc_opts.clone();
                            let c_deadman = Arc::clone(&acc_deadman);
                            let c_ttl = Arc::clone(&acc_ttl);
                            c_workers.fetch_add(1, Ordering::AcqRel);
                            let spawn_res = thread::Builder::new()
                                .name(format!("briskli-req-t{tab_id}"))
                                .spawn(move || {
                                    handle_proxy_client(
                                        tcp,
                                        tab_id,
                                        suite,
                                        proxy_port,
                                        opened_secs,
                                        cycle_secs,
                                        &c_ctx,
                                        &c_origin,
                                        &c_vault,
                                        &c_locks,
                                        &c_logs,
                                        &c_state,
                                        &c_rate,
                                        &c_deadman,
                                        &c_ttl,
                                        &c_opts,
                                    );
                                    c_workers.fetch_sub(1, Ordering::AcqRel);
                                });
                            if spawn_res.is_err() {
                                acc_workers.fetch_sub(1, Ordering::AcqRel);
                            }
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(12));
                        }
                        Err(_) => {
                            thread::sleep(Duration::from_millis(20));
                        }
                    }
                }
            })
            .map_err(|e| format!("spawn proxy thread: {e}"))?;

        Ok(Self {
            tab_id,
            proxy_port,
            spki_pin,
            suite,
            cmvp_warning,
            state,
            origin,
            vault,
            locks,
            logs,
            deadman,
            idle_ttl_secs: idle_ttl_atomic,
            deadman_cycle_secs: cycle_secs,
            opened_secs,
            shutdown,
            accept_handle: Some(accept_handle),
            watcher_handle: Some(watcher_handle),
        })
    }

    pub fn proxy_port(&self) -> u16 {
        self.proxy_port
    }

    pub fn origin_port(&self) -> u16 {
        self.origin.port()
    }

    pub fn spki_pin(&self) -> &str {
        &self.spki_pin
    }

    pub fn suite(&self) -> SuiteId {
        self.suite
    }

    pub fn cmvp_warning(&self) -> Option<&'static str> {
        self.cmvp_warning
    }

    pub fn state_snapshot(&self) -> ProxyTabState {
        self.state
            .read()
            .map(|g| g.clone())
            .unwrap_or(ProxyTabState {
                tab_id: 1,
                proxy_port: self.proxy_port,
                spki_pin: self.spki_pin.clone(),
                bridge_spki_pin: self.spki_pin.clone(),
                primary_pem_path: None,
                bridge_pem_path: None,
                dual_leaf_attest: String::new(),
                suite: self.suite,
                last_hit_secs: 0,
                last_status: 500,
                last_error: Some(500),
                last_title: String::new(),
                last_node_idx: 0,
                total_nodes: 0,
                total_requests: 0,
                total_repairs: 0,
                total_rotations: 0,
                last_repair_note: String::new(),
                deadman_active: false,
                deadman_code: None,
                deadman_cycles: 0,
                deadman_closed: false,
            })
    }

    pub fn set_idle_ttl_secs(&self, secs: u64) {
        self.idle_ttl_secs.store(secs, Ordering::Release);
    }

    pub fn arm_deadman_gate(&self, cycle_secs_hint: u64) -> Result<String, String> {
        let now = unix_secs_now();
        let cycle = if cycle_secs_hint > 0 {
            cycle_secs_hint
        } else {
            self.deadman_cycle_secs
        };
        let (code, newly) = self.deadman.arm(cycle, now)?;
        if let Ok(mut g) = self.state.write() {
            g.deadman_active = true;
            g.deadman_code = Some(code.clone());
            if newly {
                g.deadman_cycles = 0;
            }
            g.last_repair_note = format!("Deadman gate active (code={code})");
        }
        if newly {
            self.logs.record(LogInput {
                tab_id: self.tab_id,
                category: "DEADMAN_ARMED",
                suite: self.suite.label(),
                kem_group: self.suite.expected_kem(),
                method: "HOLD",
                uri: "/__briskli/deadman",
                status: 302,
                bytes: 0,
                duration_us: 0,
                etag: "",
                page_title: "",
                magnet_xt: "",
                message: &format!(
                    "Inactivity Deadman Switch armed (short_code={code}, cycle={}s)",
                    cycle.clamp(5, 300)
                ),
            });
        }
        Ok(code)
    }

    pub fn tick_deadman_cycle(&self) {
        let now = unix_secs_now();
        sync_deadman_gate(
            self.tab_id,
            self.suite,
            self.proxy_port,
            self.opened_secs,
            self.deadman_cycle_secs,
            &self.idle_ttl_secs,
            &self.deadman,
            &self.state,
            &self.logs,
        );
        let _ = now;
    }

    pub fn force_deadman_cycle(&self) -> Option<String> {
        let now = unix_secs_now();
        let (old_c, new_c, cyc) = self.deadman.force_cycle(now)?;
        if let Ok(mut g) = self.state.write() {
            g.deadman_code = Some(new_c.clone());
            g.deadman_cycles = cyc;
        }
        self.logs.record(LogInput {
            tab_id: self.tab_id,
            category: "DEADMAN_CYCLE",
            suite: self.suite.label(),
            kem_group: self.suite.expected_kem(),
            method: "CYCLE",
            uri: &format!("/__briskli/deadman/{new_c}"),
            status: 302,
            bytes: 0,
            duration_us: 0,
            etag: "",
            page_title: "",
            magnet_xt: "",
            message: &format!("Deadman short code cycled {old_c} -> {new_c} (cycle #{cyc})"),
        });
        Some(new_c)
    }

    pub fn is_deadman_closed(&self) -> bool {
        self.deadman.is_closed()
    }

    pub fn clear_soft_error(&self) -> Option<u16> {
        if let Ok(mut g) = self.state.write() {
            if let Some(code) = g.last_error {
                if code != 423 && code < 500 {
                    g.last_error = None;
                    g.last_status = 200;
                    return Some(code);
                }
                return Some(code);
            }
        }
        None
    }

    pub fn force_custody_scan(&self) -> Result<usize, String> {
        run_custody_pass(
            self.state_snapshot().tab_id,
            self.suite,
            self.proxy_port,
            &self.origin,
            &self.vault,
            &self.locks,
            &self.logs,
            &self.state,
            true,
        )
    }

    pub fn stop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(h) = self.watcher_handle.take() {
            let _ = h.join();
        }
        if let Some(h) = self.accept_handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for ReverseProxyGateway {
    fn drop(&mut self) {
        self.stop();
    }
}

#[allow(clippy::too_many_arguments)]
fn run_custody_pass(
    tab_id: u8,
    suite: SuiteId,
    proxy_port: u16,
    origin: &Arc<OriginDagServer>,
    vault: &Arc<ProjectCustodyVault>,
    locks: &GlobalLockTable,
    logs: &Arc<LogStreamHub>,
    state: &Arc<RwLock<ProxyTabState>>,
    force_full_hash: bool,
) -> Result<usize, String> {
    let entries: Vec<(String, SealedRouteEntry)> = origin.snapshot_routes();
    let mut repairs = 0usize;

    for (route, entry) in entries {
        if !force_full_hash {
            if let Ok(meta) = std::fs::metadata(&entry.abs_path) {
                let len_ok = meta.len() == entry.disk_len;
                let mtime_ok = meta.modified().ok() == entry.disk_mtime && entry.disk_mtime.is_some();
                let ro_ok = meta.permissions().readonly();
                if len_ok && mtime_ok && ro_ok {
                    continue;
                }
            }
        }
        match vault.inspect_and_heal(
            locks,
            &entry.rel_path,
            &entry.abs_path,
            &entry.sha384,
            proxy_port,
            tab_id,
        )? {
            HealOutcome::Intact => {}
            HealOutcome::PermissionsReLocked { rel_path } => {
                repairs += 1;
                logs.record(LogInput {
                    tab_id,
                    category: "CUSTODY_LOCK",
                    suite: suite.label(),
                    kem_group: suite.expected_kem(),
                    method: "LOCK",
                    uri: &route,
                    status: 423,
                    bytes: 0,
                    duration_us: 0,
                    etag: &entry.etag,
                    page_title: &entry.title,
                    magnet_xt: &entry.magnet.magnet_uri,
                    message: &format!("+R stripped on {rel_path}; immediately re-locked Read-Only"),
                });
            }
            HealOutcome::RotatedSignedUpdate {
                rel_path,
                old_sha384,
                new_sha384,
                new_bytes,
                new_magnet,
                quorum_shares_used,
            } => {
                repairs += 1;
                let byte_len = new_bytes.len();
                let new_xt = new_magnet.magnet_uri.clone();
                origin.hot_swap_node(&route, new_bytes, new_magnet)?;
                if let Ok(mut g) = state.write() {
                    g.last_hit_secs = unix_secs_now();
                    g.last_status = 200;
                    g.total_rotations += 1;
                    g.last_repair_note = format!(
                        "Signed SLH-DSA rotation on {rel_path} ({quorum_shares_used}/5 Shamir + Magnet hot-swap)"
                    );
                }
                logs.record(LogInput {
                    tab_id,
                    category: "AUTO_REPAIR",
                    suite: suite.label(),
                    kem_group: suite.expected_kem(),
                    method: "ROTATE",
                    uri: &route,
                    status: 200,
                    bytes: byte_len,
                    duration_us: 0,
                    etag: &format!("\"sha384:{}\"", &new_sha384[..16]),
                    page_title: &entry.title,
                    magnet_xt: &new_xt,
                    message: &format!(
                        "Verified SLH-DSA-SHA2-256s + Shamir {quorum_shares_used}-of-5 quorum: rotated {} -> {} cleanly behind live ReverseProxy",
                        &old_sha384[..12],
                        &new_sha384[..12]
                    ),
                });
            }
            HealOutcome::TamperRevertedFromMagnet {
                rel_path,
                expected_sha384,
                tampered_sha384,
                magnet_uri,
                chunks_restored,
                quorum_shares_used,
            } => {
                repairs += 1;
                origin.refresh_disk_stat(&route);
                if let Ok(mut g) = state.write() {
                    g.last_error = Some(423);
                    g.last_status = 423;
                    g.total_repairs += 1;
                    g.last_repair_note = format!(
                        "ERROR #423: Unsigned edit on {rel_path} auto-repaired from Magnet ({chunks_restored} chunks, {quorum_shares_used}/5 Shamir)"
                    );
                }
                logs.record(LogInput {
                    tab_id,
                    category: "MAGNET_REPAIR",
                    suite: suite.label(),
                    kem_group: suite.expected_kem(),
                    method: "REPAIR",
                    uri: &route,
                    status: 423,
                    bytes: entry.bytes.len(),
                    duration_us: 0,
                    etag: &entry.etag,
                    page_title: &entry.title,
                    magnet_xt: &magnet_uri,
                    message: &format!(
                        "Unsigned tamper detected ({}); Shamir {quorum_shares_used}-of-5 + Magnet restored {chunks_restored} chunk(s) to {} and re-locked +R",
                        &tampered_sha384[..12],
                        &expected_sha384[..12]
                    ),
                });
                logs.record(LogInput {
                    tab_id,
                    category: "BREACH_ALERT",
                    suite: suite.label(),
                    kem_group: suite.expected_kem(),
                    method: "REPAIR",
                    uri: &route,
                    status: 423,
                    bytes: entry.bytes.len(),
                    duration_us: 0,
                    etag: &entry.etag,
                    page_title: &entry.title,
                    magnet_xt: &magnet_uri,
                    message: &format!(
                        "ERROR #423 Locked after tamper revert ({})",
                        &expected_sha384[..12]
                    ),
                });
            }
        }
    }
    Ok(repairs)
}

fn sync_deadman_gate(
    tab_id: u8,
    suite: SuiteId,
    _proxy_port: u16,
    opened_secs: u64,
    cycle_secs: u64,
    idle_ttl_atomic: &Arc<AtomicU64>,
    deadman: &Arc<DeadmanGateController>,
    state: &Arc<RwLock<ProxyTabState>>,
    logs: &Arc<LogStreamHub>,
) {
    if deadman.is_closed() {
        return;
    }
    let now = unix_secs_now();
    let idle_ttl = idle_ttl_atomic.load(Ordering::Acquire);
    if !deadman.is_active() {
        if idle_ttl == 0 {
            return;
        }
        let last = state
            .read()
            .map(|g| g.last_hit_secs.max(opened_secs))
            .unwrap_or(opened_secs);
        if now.saturating_sub(last) >= idle_ttl {
            if let Ok((code, newly)) = deadman.arm(cycle_secs, now) {
                if let Ok(mut g) = state.write() {
                    g.deadman_active = true;
                    g.deadman_code = Some(code.clone());
                    if newly {
                        g.deadman_cycles = 0;
                    }
                    g.last_repair_note = format!("Deadman gate active (code={code})");
                }
                if newly {
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_ARMED",
                        suite: suite.label(),
                        kem_group: suite.expected_kem(),
                        method: "HOLD",
                        uri: "/__briskli/deadman",
                        status: 302,
                        bytes: 0,
                        duration_us: 0,
                        etag: "",
                        page_title: "",
                        magnet_xt: "",
                        message: &format!(
                            "Idle timer ({idle_ttl}s) tripped Deadman Switch (short_code={code})"
                        ),
                    });
                }
            }
        }
    } else if let Some((old_c, new_c, cyc)) = deadman.tick_cycle(now) {
        if let Ok(mut g) = state.write() {
            g.deadman_code = Some(new_c.clone());
            g.deadman_cycles = cyc;
            g.last_repair_note = format!("Deadman short code cycled to {new_c}");
        }
        logs.record(LogInput {
            tab_id,
            category: "DEADMAN_CYCLE",
            suite: suite.label(),
            kem_group: suite.expected_kem(),
            method: "CYCLE",
            uri: &format!("/__briskli/deadman/{new_c}"),
            status: 302,
            bytes: 0,
            duration_us: 0,
            etag: "",
            page_title: "",
            magnet_xt: "",
            message: &format!("Deadman short code timeout cycle {old_c} -> {new_c} (#{cyc})"),
        });
    }
}

fn parse_query_param(raw_target: &str, wanted: &str) -> Option<String> {
    let (_, q) = raw_target.split_once('?')?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == wanted {
                return Some(url_decode_component(v));
            }
        }
    }
    None
}

fn send_proxy_html(
    tls: &mut OsslBioPairStream,
    status_line: &str,
    content_type: &str,
    csp: &str,
    body: &str,
    head_only: bool,
) {
    let resp = format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {len}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         X-Frame-Options: DENY\r\n\
         Referrer-Policy: no-referrer\r\n\
         X-Robots-Tag: noindex, nofollow, noarchive, nosnippet\r\n\
         Content-Security-Policy: {csp}\r\n\r\n",
        len = body.len()
    );
    let _ = tls.write_all(resp.as_bytes());
    if !head_only {
        let _ = tls.write_all(body.as_bytes());
    }
    let _ = tls.flush();
}

fn send_proxy_redirect(tls: &mut OsslBioPairStream, status_line: &str, location: &str) {
    let resp = format!(
        "HTTP/1.1 {status_line}\r\n\
         Location: {location}\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         X-Robots-Tag: noindex, nofollow, noarchive, nosnippet\r\n\r\n"
    );
    let _ = tls.write_all(resp.as_bytes());
    let _ = tls.flush();
}

#[allow(clippy::too_many_arguments)]
fn handle_proxy_client(
    tcp: TcpStream,
    tab_id: u8,
    suite: SuiteId,
    proxy_port: u16,
    opened_secs: u64,
    cycle_secs: u64,
    ssl_ctx: &Arc<SslCtx>,
    origin: &Arc<OriginDagServer>,
    vault: &Arc<ProjectCustodyVault>,
    locks: &GlobalLockTable,
    logs: &Arc<LogStreamHub>,
    state: &Arc<RwLock<ProxyTabState>>,
    rate_window: &Arc<Mutex<VecDeque<Instant>>>,
    deadman: &Arc<DeadmanGateController>,
    idle_ttl_atomic: &Arc<AtomicU64>,
    options: &ProxyGatewayOptions,
) {
    let t0 = Instant::now();
    let mut tls = match OsslBioPairStream::accept(ssl_ctx, tcp) {
        Ok(s) => s,
        Err(e) => {
            logs.record(LogInput {
                tab_id,
                category: "TLS_HANDSHAKE",
                suite: suite.label(),
                kem_group: suite.expected_kem(),
                method: "TLS",
                uri: "/",
                status: 400,
                bytes: 0,
                duration_us: t0.elapsed().as_micros() as u64,
                etag: "",
                page_title: "",
                magnet_xt: "",
                message: &format!("TLS handshake error: {e}"),
            });
            return;
        }
    };
    let kem = tls.negotiated_group().to_string();

    let mut req_buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let mut hdr_end: Option<usize> = None;
    loop {
        match tls.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                req_buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = req_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    hdr_end = Some(pos + 4);
                    break;
                }
                if req_buf.len() > MAX_HDR_LEN {
                    let _ = send_proxy_error(
                        &mut tls,
                        tab_id,
                        suite,
                        &kem,
                        "UNKNOWN",
                        "/",
                        431,
                        "Request Header Fields Too Large",
                        "Header block exceeded 8192B cap",
                        t0,
                        logs,
                        state,
                    );
                    tls.shutdown_clean();
                    return;
                }
            }
            Err(_) => {
                let _ = send_proxy_error(
                    &mut tls,
                    tab_id,
                    suite,
                    &kem,
                    "UNKNOWN",
                    "/",
                    408,
                    "Request Timeout",
                    "Client stalled before finishing request headers",
                    t0,
                    logs,
                    state,
                );
                tls.shutdown_clean();
                return;
            }
        }
    }

    if req_buf.is_empty() {
        tls.shutdown_clean();
        return;
    }

    // Configurable rate limiter (0 disables cap for headless/benchmark load runs)
    if options.rate_limit_max_req > 0 {
        if let Ok(mut w) = rate_window.lock() {
            let now = Instant::now();
            while let Some(&front) = w.front() {
                if now.duration_since(front).as_secs() >= RATE_LIMIT_WINDOW_SECS {
                    w.pop_front();
                } else {
                    break;
                }
            }
            if w.len() >= options.rate_limit_max_req {
                let _ = send_proxy_error(
                    &mut tls,
                    tab_id,
                    suite,
                    &kem,
                    "GET",
                    "/",
                    429,
                    "Too Many Requests",
                    &format!("Runaway agent rate limit (>{} req/10s)", options.rate_limit_max_req),
                    t0,
                    logs,
                    state,
                );
                tls.shutdown_clean();
                return;
            }
            w.push_back(now);
        }
    }

    let hdr_slice = match hdr_end {
        Some(end) => &req_buf[..end],
        None => &req_buf[..],
    };
    let req_str = String::from_utf8_lossy(hdr_slice);
    let mut lines = req_str.split("\r\n");
    let req_line = lines.next().unwrap_or("").trim();
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let version = parts.next().unwrap_or("");

    if method.is_empty() || raw_target.is_empty() || !version.starts_with("HTTP/1.") {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            raw_target,
            400,
            "Bad Request",
            "Malformed HTTP/1.1 request line",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    if raw_target.len() > MAX_URI_LEN {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            &raw_target[..64],
            414,
            "URI Too Long",
            "Request URI exceeded 2048 bytes",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    let mut host_hdr: Option<&str> = None;
    let mut if_none_match = "";
    let mut content_len: usize = 0;
    let mut sec_fetch_site = "";
    for hdr in lines {
        if hdr.is_empty() {
            break;
        }
        if let Some((k, v)) = hdr.split_once(':') {
            if k.eq_ignore_ascii_case("host") {
                host_hdr = Some(v.trim());
            } else if k.eq_ignore_ascii_case("if-none-match") {
                if_none_match = v.trim();
            } else if k.eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            } else if k.eq_ignore_ascii_case("sec-fetch-site") {
                sec_fetch_site = v.trim();
            }
        }
    }

    // Synchronous deadman state & cycle sync right before host / route checks
    sync_deadman_gate(
        tab_id,
        suite,
        proxy_port,
        opened_secs,
        cycle_secs,
        idle_ttl_atomic,
        deadman,
        state,
        logs,
    );

    let expected_host = format!("127.0.0.1:{proxy_port}");
    let alias_host = format!("localhost:{proxy_port}");
    let code_host_status = host_hdr
        .map(|h| deadman.check_code_subdomain_host(h, proxy_port))
        .unwrap_or(LoopbackHostCheck::NotCodeHost);
    let host_ok = host_hdr == Some(expected_host.as_str())
        || (options.allow_localhost_host_alias && host_hdr == Some(alias_host.as_str()))
        || code_host_status != LoopbackHostCheck::NotCodeHost;
    if !host_ok {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            raw_target,
            400,
            "Bad Request",
            &format!(
                "Host-pin mismatch: expected {}, got {}",
                expected_host,
                host_hdr.unwrap_or("<missing>")
            ),
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    if code_host_status == LoopbackHostCheck::StaleCodeHost && deadman.is_active() {
        let enc_next = url_encode_component(&sanitize_return_path(raw_target, origin.entry_route()));
        send_proxy_redirect(
            &mut tls,
            "302 Found",
            &format!("https://127.0.0.1:{proxy_port}/__briskli/deadman?next={enc_next}&notice=cycled"),
        );
        tls.shutdown_clean();
        return;
    }

    let path_only = raw_target.split('?').next().unwrap_or(raw_target);
    if deadman.is_closed() {
        if path_only == "/__briskli/deadman.css" {
            send_proxy_html(
                &mut tls,
                "200 OK",
                "text/css; charset=utf-8",
                "default-src 'none'",
                DEADMAN_CSS,
                method == "HEAD",
            );
        } else {
            let closed_html = render_deadman_closed_page(proxy_port);
            send_proxy_html(
                &mut tls,
                "503 Service Unavailable",
                "text/html; charset=utf-8",
                "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none'",
                &closed_html,
                method == "HEAD",
            );
        }
        tls.shutdown_clean();
        return;
    }

    if path_only == "/__briskli/deadman.css" && (method == "GET" || method == "HEAD") {
        send_proxy_html(
            &mut tls,
            "200 OK",
            "text/css; charset=utf-8",
            "default-src 'none'",
            DEADMAN_CSS,
            method == "HEAD",
        );
        tls.shutdown_clean();
        return;
    }

    if path_only == "/favicon.ico" && (method == "GET" || method == "HEAD") {
        let resp = "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = tls.write_all(resp.as_bytes());
        let _ = tls.flush();
        tls.shutdown_clean();
        return;
    }

    if deadman.is_active() || path_only.starts_with("/__briskli/deadman") {
        if (path_only == "/__briskli/deadman/verify" || path_only == "/__briskli/deadman/close")
            && method == "POST"
        {
            if sec_fetch_site.eq_ignore_ascii_case("cross-site") {
                let _ = send_proxy_error(
                    &mut tls,
                    tab_id,
                    suite,
                    &kem,
                    method,
                    path_only,
                    403,
                    "Forbidden",
                    "Cross-site POST to deadman switch rejected",
                    t0,
                    logs,
                    state,
                );
                tls.shutdown_clean();
                return;
            }
            if content_len > MAX_DEADMAN_BODY {
                let _ = send_proxy_error(
                    &mut tls,
                    tab_id,
                    suite,
                    &kem,
                    method,
                    path_only,
                    413,
                    "Payload Too Large",
                    "Deadman POST form exceeded 1024B cap",
                    t0,
                    logs,
                    state,
                );
                tls.shutdown_clean();
                return;
            }
            let body_start = hdr_end.unwrap_or(req_buf.len());
            let mut body_bytes = req_buf[body_start..].to_vec();
            while body_bytes.len() < content_len {
                let need = (content_len - body_bytes.len()).min(chunk.len());
                match tls.read(&mut chunk[..need]) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => body_bytes.extend_from_slice(&chunk[..n]),
                }
            }
            let body_str = String::from_utf8_lossy(&body_bytes);
            let now = unix_secs_now();

            if path_only == "/__briskli/deadman/close" {
                if deadman.verify_close_form(&body_str) {
                    if let Ok(mut g) = state.write() {
                        g.deadman_active = false;
                        g.deadman_code = None;
                        g.deadman_closed = true;
                        g.last_status = 200;
                        g.last_repair_note = "Closed by Deadman Switch (No)".to_string();
                    }
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_CLOSED",
                        suite: suite.label(),
                        kem_group: &kem,
                        method: "POST",
                        uri: path_only,
                        status: 200,
                        bytes: 0,
                        duration_us: t0.elapsed().as_micros() as u64,
                        etag: "",
                        page_title: "",
                        magnet_xt: "",
                        message: "Deadman Switch confirmed No -- closing 127.0.0.1 port cleanly",
                    });
                    let closed_html = render_deadman_closed_page(proxy_port);
                    send_proxy_html(
                        &mut tls,
                        "200 OK",
                        "text/html; charset=utf-8",
                        "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none'",
                        &closed_html,
                        false,
                    );
                } else {
                    send_proxy_redirect(&mut tls, "303 See Other", "/__briskli/deadman?notice=invalid");
                }
                tls.shutdown_clean();
                return;
            }

            match deadman.verify_form(&body_str, origin.entry_route(), now) {
                DeadmanVerifyOutcome::Resumed { next } => {
                    if let Ok(mut g) = state.write() {
                        g.deadman_active = false;
                        g.deadman_code = None;
                        g.last_hit_secs = now;
                        g.last_status = 200;
                        g.last_error = None;
                        g.last_repair_note = "Resumed from Deadman Switch (yes)".to_string();
                    }
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_RESUMED",
                        suite: suite.label(),
                        kem_group: &kem,
                        method: "POST",
                        uri: &next,
                        status: 303,
                        bytes: 0,
                        duration_us: t0.elapsed().as_micros() as u64,
                        etag: "",
                        page_title: "",
                        magnet_xt: "",
                        message: &format!("Deadman Switch verified 5-char code + yes -> resumed {next}"),
                    });
                    send_proxy_redirect(&mut tls, "303 See Other", &next);
                }
                DeadmanVerifyOutcome::ClosedPort => {
                    if let Ok(mut g) = state.write() {
                        g.deadman_active = false;
                        g.deadman_code = None;
                        g.deadman_closed = true;
                        g.last_status = 200;
                        g.last_repair_note = "Closed by Deadman Switch (no)".to_string();
                    }
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_CLOSED",
                        suite: suite.label(),
                        kem_group: &kem,
                        method: "POST",
                        uri: path_only,
                        status: 200,
                        bytes: 0,
                        duration_us: t0.elapsed().as_micros() as u64,
                        etag: "",
                        page_title: "",
                        magnet_xt: "",
                        message: "Deadman Switch confirmed no -- closing 127.0.0.1 port cleanly",
                    });
                    let closed_html = render_deadman_closed_page(proxy_port);
                    send_proxy_html(
                        &mut tls,
                        "200 OK",
                        "text/html; charset=utf-8",
                        "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none'",
                        &closed_html,
                        false,
                    );
                }
                DeadmanVerifyOutcome::CycledTimeout { new_code, next }
                | DeadmanVerifyOutcome::InvalidAttempt { new_code, next, .. } => {
                    if let Ok(mut g) = state.write() {
                        g.deadman_code = Some(new_code.clone());
                        g.deadman_cycles += 1;
                    }
                    let enc_next = url_encode_component(&next);
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_CYCLE",
                        suite: suite.label(),
                        kem_group: &kem,
                        method: "POST",
                        uri: &format!("/__briskli/deadman/{new_code}"),
                        status: 303,
                        bytes: 0,
                        duration_us: t0.elapsed().as_micros() as u64,
                        etag: "",
                        page_title: "",
                        magnet_xt: "",
                        message: &format!("Deadman check rotated short code to {new_code}"),
                    });
                    send_proxy_redirect(
                        &mut tls,
                        "303 See Other",
                        &format!("/__briskli/deadman/{new_code}?next={enc_next}&notice=invalid"),
                    );
                }
            }
            tls.shutdown_clean();
            return;
        }

        if method != "GET" && method != "HEAD" {
            let _ = send_proxy_error(
                &mut tls,
                tab_id,
                suite,
                &kem,
                method,
                raw_target,
                405,
                "Method Not Allowed",
                "Only GET/HEAD or deadman POST routes allowed while gated",
                t0,
                logs,
                state,
            );
            tls.shutdown_clean();
            return;
        }

        if !deadman.is_active() {
            let raw_next = parse_query_param(raw_target, "next").unwrap_or_default();
            let clean_next = sanitize_return_path(&raw_next, origin.entry_route());
            send_proxy_redirect(&mut tls, "302 Found", &clean_next);
            tls.shutdown_clean();
            return;
        }

        let now = unix_secs_now();
        if let Some(snap) = deadman.snapshot(now) {
            let raw_next = parse_query_param(raw_target, "next");
            let next_path = if path_only.starts_with("/__briskli/deadman") {
                sanitize_return_path(raw_next.as_deref().unwrap_or(""), origin.entry_route())
            } else {
                sanitize_return_path(raw_target, origin.entry_route())
            };
            let enc_next = url_encode_component(&next_path);

            if let Some(seg) = path_only.strip_prefix("/__briskli/deadman/") {
                if seg.eq_ignore_ascii_case(&snap.code) {
                    let notice_txt = match parse_query_param(raw_target, "notice").as_deref() {
                        Some("cycled") => Some("Inactivity short code cycled -- enter the current 5-character code below."),
                        Some("invalid") => Some("Invalid code or confirmation -- a fresh 5-character code has been issued."),
                        _ => None,
                    };
                    let page_html = render_deadman_page(proxy_port, &snap, &next_path, notice_txt);
                    logs.record(LogInput {
                        tab_id,
                        category: "DEADMAN_PAGE",
                        suite: suite.label(),
                        kem_group: &kem,
                        method,
                        uri: path_only,
                        status: 200,
                        bytes: page_html.len(),
                        duration_us: t0.elapsed().as_micros() as u64,
                        etag: "",
                        page_title: "Inactivity Deadman Switch",
                        magnet_xt: "",
                        message: &format!("Served Deadman Switch challenge ({})", snap.code),
                    });
                    send_proxy_html(
                        &mut tls,
                        "200 OK",
                        "text/html; charset=utf-8",
                        "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none'",
                        &page_html,
                        method == "HEAD",
                    );
                    tls.shutdown_clean();
                    return;
                }
                let loc = format!("/__briskli/deadman/{}?next={enc_next}&notice=cycled", snap.code);
                logs.record(LogInput {
                    tab_id,
                    category: "DEADMAN_REDIRECT",
                    suite: suite.label(),
                    kem_group: &kem,
                    method,
                    uri: path_only,
                    status: 302,
                    bytes: 0,
                    duration_us: t0.elapsed().as_micros() as u64,
                    etag: "",
                    page_title: "",
                    magnet_xt: "",
                    message: &format!("Stale deadman route {seg} redirected to {}", snap.code),
                });
                send_proxy_redirect(&mut tls, "302 Found", &loc);
                tls.shutdown_clean();
                return;
            }

            let notice_q = match parse_query_param(raw_target, "notice").as_deref() {
                Some("cycled") => "&notice=cycled",
                Some("invalid") => "&notice=invalid",
                _ => "",
            };
            let loc = format!("/__briskli/deadman/{}?next={enc_next}{notice_q}", snap.code);
            logs.record(LogInput {
                tab_id,
                category: "DEADMAN_REDIRECT",
                suite: suite.label(),
                kem_group: &kem,
                method,
                uri: path_only,
                status: 302,
                bytes: 0,
                duration_us: t0.elapsed().as_micros() as u64,
                etag: "",
                page_title: "",
                magnet_xt: "",
                message: &format!("Inactivity gate redirected request to {}", snap.code),
            });
            send_proxy_redirect(&mut tls, "302 Found", &loc);
            tls.shutdown_clean();
            return;
        }
    }

    if method != "GET" && method != "HEAD" {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            raw_target,
            405,
            "Method Not Allowed",
            "Only GET and HEAD are allowed on sealed workflow proxy",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    let low_path = path_only.to_ascii_lowercase();
    if path_only.contains("..") || low_path.contains("%2e") || path_only.contains('\\') {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            path_only,
            403,
            "Forbidden",
            "Traversal escape sequence blocked at ReverseProxy",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    if !origin.has_route(path_only) {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            path_only,
            403,
            "Forbidden",
            "Requested path is outside the sealed DAG allowlist",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    // Pre-serve synchronous Shamir + Magnet self-healing check
    if let Some(check_route) = origin.resolve_route_key(path_only) {
        if let Some(sealed) = origin.get_route(&check_route) {
            if let Ok(outcome) = vault.inspect_and_heal(
                locks,
                &sealed.rel_path,
                &sealed.abs_path,
                &sealed.sha384,
                proxy_port,
                tab_id,
            ) {
                match outcome {
                    HealOutcome::RotatedSignedUpdate {
                        rel_path,
                        new_sha384,
                        new_bytes,
                        new_magnet,
                        quorum_shares_used,
                        ..
                    } => {
                        let _ = origin.hot_swap_node(&check_route, new_bytes, new_magnet.clone());
                        if let Ok(mut g) = state.write() {
                            g.total_rotations += 1;
                            g.last_repair_note = format!(
                                "Pre-GET SLH-DSA rotation applied on {rel_path} ({quorum_shares_used}/5 Shamir)"
                            );
                        }
                        logs.record(LogInput {
                            tab_id,
                            category: "AUTO_REPAIR",
                            suite: suite.label(),
                            kem_group: &kem,
                            method,
                            uri: &check_route,
                            status: 200,
                            bytes: 0,
                            duration_us: t0.elapsed().as_micros() as u64,
                            etag: &format!("\"sha384:{}\"", &new_sha384[..16]),
                            page_title: &sealed.title,
                            magnet_xt: &new_magnet.magnet_uri,
                            message: "Zero-downtime signed rotation swapped into origin",
                        });
                    }
                    HealOutcome::TamperRevertedFromMagnet {
                        rel_path,
                        tampered_sha384,
                        expected_sha384,
                        magnet_uri,
                        chunks_restored,
                        quorum_shares_used,
                    } => {
                        origin.refresh_disk_stat(&check_route);
                        let _ = send_proxy_error(
                            &mut tls,
                            tab_id,
                            suite,
                            &kem,
                            method,
                            path_only,
                            423,
                            "Locked",
                            &format!(
                                "ERROR #423: Tamper detected on {rel_path} ({}); Shamir {quorum_shares_used}-of-5 + Magnet restored {chunks_restored} chunks ({} -> {}) [{}]",
                                &tampered_sha384[..12],
                                &expected_sha384[..12],
                                &expected_sha384[..12],
                                magnet_uri
                            ),
                            t0,
                            logs,
                            state,
                        );
                        if let Ok(mut g) = state.write() {
                            g.total_repairs += 1;
                        }
                        tls.shutdown_clean();
                        return;
                    }
                    HealOutcome::Intact | HealOutcome::PermissionsReLocked { .. } => {}
                }
            }
        }
    }

    // Forward authenticated HTTP request to upstream OriginDagServer
    let Ok(mut upstream) = TcpStream::connect((Ipv4Addr::LOCALHOST, origin.port())) else {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            path_only,
            502,
            "Bad Gateway",
            "Upstream 127.0.0.1 origin unreachable",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    };
    let _ = upstream.set_read_timeout(Some(Duration::from_secs(4)));
    let mut fwd = format!(
        "{method} {raw_target} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Briskli-Proxy-Token: {}\r\n",
        origin.port(),
        origin.proxy_token()
    );
    if !if_none_match.is_empty() {
        fwd.push_str(&format!("If-None-Match: {if_none_match}\r\n"));
    }
    fwd.push_str("Connection: close\r\n\r\n");

    if upstream.write_all(fwd.as_bytes()).is_err() {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            path_only,
            502,
            "Bad Gateway",
            "Failed writing to upstream origin",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    let mut resp_bytes = Vec::with_capacity(16384);
    if upstream.read_to_end(&mut resp_bytes).is_err() || resp_bytes.is_empty() {
        let _ = send_proxy_error(
            &mut tls,
            tab_id,
            suite,
            &kem,
            method,
            path_only,
            502,
            "Bad Gateway",
            "Empty response from upstream origin",
            t0,
            logs,
            state,
        );
        tls.shutdown_clean();
        return;
    }

    let _ = tls.write_all(&resp_bytes);
    let _ = tls.flush();
    tls.shutdown_clean();

    let (status, etag, title, idx_opt, tot_opt, magnet_xt, body_len) =
        parse_origin_response_meta(&resp_bytes);

    if let Ok(mut g) = state.write() {
        g.total_requests += 1;
        g.last_status = status;
        if status == 200 || status == 304 {
            g.last_hit_secs = unix_secs_now();
            g.last_error = None;
            if !title.is_empty() {
                g.last_title = title.clone();
            }
            if let Some(i) = idx_opt {
                g.last_node_idx = i;
            }
            if let Some(t) = tot_opt {
                g.total_nodes = t;
            }
        } else {
            g.last_error = Some(status);
        }
    }

    logs.record(LogInput {
        tab_id,
        category: "HTTP_PROXY",
        suite: suite.label(),
        kem_group: &kem,
        method,
        uri: path_only,
        status,
        bytes: body_len,
        duration_us: t0.elapsed().as_micros() as u64,
        etag: &etag,
        page_title: &title,
        magnet_xt: &magnet_xt,
        message: "Proxied over pinned PQC TLS 1.3 loopback",
    });
}

fn parse_origin_response_meta(raw: &[u8]) -> (u16, String, String, Option<usize>, Option<usize>, String, usize) {
    let split_pos = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| p + 4)
        .unwrap_or(raw.len());
    let head = String::from_utf8_lossy(&raw[..split_pos]);
    let body_len = raw.len().saturating_sub(split_pos);
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(500);
    let mut etag = String::new();
    let mut title = String::new();
    let mut idx = None;
    let mut tot = None;
    let mut magnet = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let val = v.trim();
            if k.eq_ignore_ascii_case("etag") {
                etag = val.to_string();
            } else if k.eq_ignore_ascii_case("x-briskli-title") {
                title = val.to_string();
            } else if k.eq_ignore_ascii_case("x-briskli-node-index") {
                idx = val.parse().ok();
            } else if k.eq_ignore_ascii_case("x-briskli-node-total") {
                tot = val.parse().ok();
            } else if k.eq_ignore_ascii_case("x-briskli-magnet") {
                magnet = val.to_string();
            }
        }
    }
    (status, etag, title, idx, tot, magnet, body_len)
}

fn send_proxy_error(
    tls: &mut OsslBioPairStream,
    tab_id: u8,
    suite: SuiteId,
    kem: &str,
    method: &str,
    uri: &str,
    status: u16,
    reason: &str,
    detail: &str,
    t0: Instant,
    logs: &Arc<LogStreamHub>,
    state: &Arc<RwLock<ProxyTabState>>,
) -> std::io::Result<()> {
    let body = format!("ERROR #{status} ({reason}): {detail}\n");
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {len}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         X-Briskli-Error: #{status}\r\n\r\n{body}",
        len = body.len()
    );
    let _ = tls.write_all(resp.as_bytes());
    let _ = tls.flush();

    if let Ok(mut g) = state.write() {
        g.total_requests += 1;
        g.last_status = status;
        g.last_error = Some(status);
    }

    logs.record(LogInput {
        tab_id,
        category: "HTTP_PROXY",
        suite: suite.label(),
        kem_group: kem,
        method,
        uri,
        status,
        bytes: body.len(),
        duration_us: t0.elapsed().as_micros() as u64,
        etag: "",
        page_title: "",
        magnet_xt: "",
        message: detail,
    });

    Ok(())
}

/// Pinned TLS 1.3 PQC client (`suite_01_hybrid` or `suite_02_cnsa2`) for CLI fetch and self-tests.
pub fn fetch_pinned_https(
    suite: SuiteId,
    port: u16,
    expected_pin: &str,
    method: &str,
    path: &str,
    host_override: Option<&str>,
    extra_headers: &[(&str, &str)],
) -> Result<(u16, String, String, Vec<u8>), String> {
    fetch_pinned_https_with_sigalgs(
        suite,
        port,
        expected_pin,
        method,
        path,
        host_override,
        extra_headers,
        None,
    )
}

pub fn fetch_pinned_https_with_sigalgs(
    suite: SuiteId,
    port: u16,
    expected_pin: &str,
    method: &str,
    path: &str,
    host_override: Option<&str>,
    extra_headers: &[(&str, &str)],
    sigalgs_override: Option<&str>,
) -> Result<(u16, String, String, Vec<u8>), String> {
    fetch_pinned_https_full(
        suite,
        port,
        expected_pin,
        method,
        path,
        host_override,
        extra_headers,
        sigalgs_override,
        b"",
    )
}

pub fn fetch_pinned_https_with_body(
    suite: SuiteId,
    port: u16,
    expected_pin: &str,
    method: &str,
    path: &str,
    host_override: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) -> Result<(u16, String, String, Vec<u8>), String> {
    fetch_pinned_https_full(
        suite,
        port,
        expected_pin,
        method,
        path,
        host_override,
        extra_headers,
        None,
        body,
    )
}

#[allow(clippy::too_many_arguments)]
fn fetch_pinned_https_full(
    suite: SuiteId,
    port: u16,
    expected_pin: &str,
    method: &str,
    path: &str,
    host_override: Option<&str>,
    extra_headers: &[(&str, &str)],
    sigalgs_override: Option<&str>,
    req_body: &[u8],
) -> Result<(u16, String, String, Vec<u8>), String> {
    let tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .map_err(|e| format!("Connect 127.0.0.1:{port}: {e}"))?;
    let mut tls = match suite {
        SuiteId::Suite01AgileHybridPqc => match sigalgs_override {
            Some(sigs) => suite_01_hybrid::connect_loopback_pinned_with_sigalgs(tcp, expected_pin, sigs)?,
            None => suite_01_hybrid::connect_loopback_pinned(tcp, expected_pin)?,
        },
        SuiteId::Suite02Cnsa2StrictPqc => {
            suite_02_cnsa2::connect_loopback_pinned(tcp, expected_pin)?
        }
    };
    let kem = tls.negotiated_group().to_string();
    let default_host = format!("127.0.0.1:{port}");
    let host_val = host_override.unwrap_or(&default_host);

    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {host_val}\r\n");
    for (k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if !req_body.is_empty() {
        req.push_str(&format!("Content-Length: {}\r\n", req_body.len()));
    }
    req.push_str("Connection: close\r\n\r\n");
    tls.write_all(req.as_bytes())
        .map_err(|e| format!("TLS write request: {e}"))?;
    if !req_body.is_empty() {
        tls.write_all(req_body)
            .map_err(|e| format!("TLS write request body: {e}"))?;
    }
    tls.flush().map_err(|e| format!("TLS flush: {e}"))?;

    let mut raw = Vec::new();
    tls.read_to_end(&mut raw)
        .map_err(|e| format!("TLS read response: {e}"))?;
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| p + 4)
        .unwrap_or(raw.len());
    let head = String::from_utf8_lossy(&raw[..split]).into_owned();
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Invalid HTTP response status: {head}"))?;
    let body = raw[split..].to_vec();
    Ok((status, kem, head, body))
}
