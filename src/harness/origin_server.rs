use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

use zeroize::Zeroizing;

use crate::crypto::{ct_eq_bytes, hex_encode, sha384_bytes, SuiteId};
use crate::seed::magnet_cas::{MagnetDescriptor, ProjectCustodyVault};
use crate::telemetry::log_stream::{LogInput, LogStreamHub};
use crate::vault::git_vault::{extract_html_title, mime_type_for_rel, SealedNode};

#[derive(Debug, Clone)]
pub struct StaticServeOptions {
    pub static_dir_mode: bool,
    pub is_tkg_airgap: bool,
    pub custom_headers: Vec<(String, String)>,
    pub dual_leaf_attest: String,
}

impl Default for StaticServeOptions {
    fn default() -> Self {
        Self {
            static_dir_mode: false,
            is_tkg_airgap: true,
            custom_headers: Vec::new(),
            dual_leaf_attest: String::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SealedRouteEntry {
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub sha384: String,
    pub etag: String,
    pub title: String,
    pub index_1based: usize,
    pub total_nodes: usize,
    pub content_type: String,
    pub bytes: Arc<[u8]>,
    pub disk_len: u64,
    pub disk_mtime: Option<SystemTime>,
    pub magnet: MagnetDescriptor,
}

fn read_disk_stat(path: &Path) -> (u64, Option<SystemTime>) {
    match fs::metadata(path) {
        Ok(m) => (m.len(), m.modified().ok()),
        Err(_) => (0, None),
    }
}

pub struct OriginDagServer {
    port: u16,
    tab_id: u8,
    suite: SuiteId,
    entry_route: String,
    proxy_token_hex: Zeroizing<String>,
    routes: Arc<RwLock<BTreeMap<String, SealedRouteEntry>>>,
    vault: Arc<ProjectCustodyVault>,
    logs: Arc<LogStreamHub>,
    serve_opts: StaticServeOptions,
    shutdown: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl OriginDagServer {
    #[allow(dead_code)]
    pub fn start(
        tab_id: u8,
        suite: SuiteId,
        nodes: &[SealedNode],
        proxy_port_hint: u16,
        vault: Arc<ProjectCustodyVault>,
        logs: Arc<LogStreamHub>,
    ) -> Result<Self, String> {
        Self::start_with_options(
            tab_id,
            suite,
            nodes,
            proxy_port_hint,
            vault,
            logs,
            StaticServeOptions::default(),
        )
    }

    pub fn start_with_options(
        tab_id: u8,
        suite: SuiteId,
        nodes: &[SealedNode],
        proxy_port_hint: u16,
        vault: Arc<ProjectCustodyVault>,
        logs: Arc<LogStreamHub>,
        serve_opts: StaticServeOptions,
    ) -> Result<Self, String> {
        if nodes.is_empty() {
            return Err("Cannot start OriginDagServer with empty DAG allowlist".to_string());
        }
        let entry_route = nodes[0].route.clone();

        let mut token_raw = Zeroizing::new([0u8; 32]);
        crate::crypto::openssl_ffi::random_bytes(&mut *token_raw)?;
        let proxy_token_hex = Zeroizing::new(hex_encode(&*token_raw));

        let mut raw_nodes: Vec<(&SealedNode, Vec<u8>, u64, Option<SystemTime>)> =
            Vec::with_capacity(nodes.len());
        for node in nodes {
            let bytes = fs::read(&node.abs_path)
                .map_err(|e| format!("Origin read {}: {e}", node.rel_path))?;
            let (disk_len, disk_mtime) = read_disk_stat(&node.abs_path);
            raw_nodes.push((node, bytes, disk_len, disk_mtime));
        }

        let batch_items: Vec<(String, &Path, &[u8])> = raw_nodes
            .iter()
            .map(|(node, bytes, _, _)| (node.rel_path.clone(), node.abs_path.as_path(), bytes.as_slice()))
            .collect();
        let magnets = vault.seed_batch(&batch_items)?;

        let mut map = BTreeMap::new();
        for ((node, bytes, disk_len, disk_mtime), mut magnet) in
            raw_nodes.into_iter().zip(magnets.into_iter())
        {
            let sha384 = magnet.sha384.clone();
            let etag = format!("\"sha384:{}\"", &sha384[..16]);
            let ct = mime_type_for_rel(&node.rel_path).to_string();
            if proxy_port_hint != 0 {
                magnet.magnet_uri = ProjectCustodyVault::format_magnet_uri(
                    &node.rel_path,
                    &sha384,
                    &magnet.pub_fp16,
                    bytes.len(),
                    proxy_port_hint,
                );
            }
            map.insert(
                node.route.clone(),
                SealedRouteEntry {
                    rel_path: node.rel_path.clone(),
                    abs_path: node.abs_path.clone(),
                    sha384,
                    etag,
                    title: node.title.clone(),
                    index_1based: node.index_1based,
                    total_nodes: node.total_nodes,
                    content_type: ct,
                    bytes: Arc::from(bytes),
                    disk_len,
                    disk_mtime,
                    magnet,
                },
            );
        }

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .map_err(|e| format!("Origin bind 127.0.0.1:0: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Origin local_addr: {e}"))?
            .port();
        let _ = listener.set_nonblocking(true);

        let routes = Arc::new(RwLock::new(map));
        let shutdown = Arc::new(AtomicBool::new(false));

        let routes_bg = Arc::clone(&routes);
        let vault_bg = Arc::clone(&vault);
        let logs_bg = Arc::clone(&logs);
        let shut_bg = Arc::clone(&shutdown);
        let tok_bg = proxy_token_hex.clone();
        let entry_bg = entry_route.clone();
        let opts_bg = serve_opts.clone();

        let handle = thread::Builder::new()
            .name(format!("briskli-origin-t{tab_id}"))
            .spawn(move || {
                while !shut_bg.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = handle_origin_conn(
                                stream,
                                tab_id,
                                suite,
                                &entry_bg,
                                &tok_bg,
                                &routes_bg,
                                &vault_bg,
                                &logs_bg,
                                &opts_bg,
                            );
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
            .map_err(|e| format!("spawn origin thread: {e}"))?;

        Ok(Self {
            port,
            tab_id,
            suite,
            entry_route,
            proxy_token_hex,
            routes,
            vault,
            logs,
            serve_opts,
            shutdown,
            handle: Some(handle),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn entry_route(&self) -> &str {
        &self.entry_route
    }

    pub fn proxy_token(&self) -> &str {
        &self.proxy_token_hex
    }

    pub fn snapshot_routes(&self) -> Vec<(String, SealedRouteEntry)> {
        self.routes
            .read()
            .map(|g| g.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default()
    }

    pub fn get_route(&self, route: &str) -> Option<SealedRouteEntry> {
        self.routes.read().ok().and_then(|g| g.get(route).cloned())
    }

    pub fn refresh_disk_stat(&self, route: &str) {
        if let Ok(mut guard) = self.routes.write() {
            if let Some(entry) = guard.get_mut(route) {
                let (disk_len, disk_mtime) = read_disk_stat(&entry.abs_path);
                entry.disk_len = disk_len;
                entry.disk_mtime = disk_mtime;
            }
        }
    }

    pub fn has_route(&self, raw_uri_path: &str) -> bool {
        if raw_uri_path == "/"
            || raw_uri_path == "/__briskli/logs"
            || raw_uri_path.starts_with("/__briskli/seed/")
        {
            return true;
        }
        if self.serve_opts.static_dir_mode {
            // In static-dir mode dotfiles except /.well-known and blocked extensions (.map/.ts/.env) return 403 at proxy;
            // valid/missing public paths reach origin for clean-URL resolution or accurate 404 (e.g. /robots.txt probe).
            let lower = raw_uri_path.to_ascii_lowercase();
            let segs_ok = raw_uri_path
                .split('/')
                .filter(|s| !s.is_empty())
                .all(|s| !s.starts_with('.') || s == ".well-known");
            let blocked_ext = lower.ends_with(".map")
                || lower.ends_with(".ts")
                || lower.ends_with(".tsx");
            return segs_ok && !blocked_ext;
        }
        self.routes
            .read()
            .map(|g| g.contains_key(raw_uri_path))
            .unwrap_or(false)
    }

    pub fn resolve_route_key(&self, raw_uri_path: &str) -> Option<String> {
        if raw_uri_path == "/" {
            return Some(self.entry_route.clone());
        }
        let guard = self.routes.read().ok()?;
        if guard.contains_key(raw_uri_path) {
            return Some(raw_uri_path.to_string());
        }
        if self.serve_opts.static_dir_mode {
            let trimmed = raw_uri_path.trim_end_matches('/');
            for cand in [
                format!("{trimmed}/index.html"),
                format!("{trimmed}.html"),
                format!("{trimmed}/README.html"),
            ] {
                if guard.contains_key(&cand) {
                    return Some(cand);
                }
            }
            let last_seg = trimmed.rsplit('/').next().unwrap_or("");
            if !last_seg.contains('.') && !self.serve_opts.is_tkg_airgap && guard.contains_key(&self.entry_route) {
                return Some(self.entry_route.clone());
            }
        }
        None
    }

    #[allow(dead_code)]
    pub fn is_static_dir_mode(&self) -> bool {
        self.serve_opts.static_dir_mode
    }

    pub fn hot_swap_node(
        &self,
        route: &str,
        new_bytes: Vec<u8>,
        new_magnet: MagnetDescriptor,
    ) -> Result<(), String> {
        let mut guard = self
            .routes
            .write()
            .map_err(|_| "Origin route table poisoned".to_string())?;
        let entry = guard
            .get_mut(route)
            .ok_or_else(|| format!("Route not sealed: {route}"))?;
        let new_sha = hex_encode(&sha384_bytes(&new_bytes));
        let fallback = entry.rel_path.clone();
        if entry.content_type.starts_with("text/html") {
            let txt = String::from_utf8_lossy(&new_bytes);
            entry.title = extract_html_title(&txt, &fallback);
        }
        let (disk_len, disk_mtime) = read_disk_stat(&entry.abs_path);
        entry.etag = format!("\"sha384:{}\"", &new_sha[..16]);
        entry.sha384 = new_sha;
        entry.bytes = Arc::from(new_bytes);
        entry.disk_len = disk_len;
        entry.disk_mtime = disk_mtime;
        entry.magnet = new_magnet;
        Ok(())
    }

    pub fn update_magnet_ports(&self, proxy_port: u16) {
        if let Ok(mut guard) = self.routes.write() {
            for entry in guard.values_mut() {
                entry.magnet.magnet_uri = ProjectCustodyVault::format_magnet_uri(
                    &entry.rel_path,
                    &entry.sha384,
                    &entry.magnet.pub_fp16,
                    entry.bytes.len(),
                    proxy_port,
                );
            }
        }
    }

    pub fn stop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let _ = (self.tab_id, self.suite, &self.vault, &self.logs);
    }
}

impl Drop for OriginDagServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn handle_origin_conn(
    mut stream: TcpStream,
    tab_id: u8,
    suite: SuiteId,
    entry_route: &str,
    expected_token: &str,
    routes: &Arc<RwLock<BTreeMap<String, SealedRouteEntry>>>,
    vault: &Arc<ProjectCustodyVault>,
    logs: &Arc<LogStreamHub>,
    serve_opts: &StaticServeOptions,
) -> std::io::Result<()> {
    let t0 = Instant::now();
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf)?;
    if n == 0 {
        return Ok(());
    }
    let req_str = String::from_utf8_lossy(&buf[..n]);
    let mut lines = req_str.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let path_only = raw_target.split('?').next().unwrap_or(raw_target);

    let mut proxy_token = "";
    let mut if_none_match = "";
    for hdr in lines {
        if hdr.is_empty() {
            break;
        }
        if let Some((k, v)) = hdr.split_once(':') {
            if k.eq_ignore_ascii_case("x-briskli-proxy-token") {
                proxy_token = v.trim();
            } else if k.eq_ignore_ascii_case("if-none-match") {
                if_none_match = v.trim();
            }
        }
    }

    if !ct_eq_bytes(proxy_token.as_bytes(), expected_token.as_bytes()) {
        write_simple_resp(
            &mut stream,
            403,
            "Forbidden",
            "text/plain; charset=utf-8",
            b"Direct origin bypass rejected: valid Reverse Proxy token required.\n",
            false,
            &[],
        )?;
        logs.record(LogInput {
            tab_id,
            category: "HTTP_ORIGIN",
            suite: suite.label(),
            kem_group: suite.expected_kem(),
            method,
            uri: path_only,
            status: 403,
            bytes: 0,
            duration_us: t0.elapsed().as_micros() as u64,
            etag: "",
            page_title: "",
            magnet_xt: "",
            message: "Direct origin request without proxy token rejected",
        });
        return Ok(());
    }

    if method != "GET" && method != "HEAD" {
        write_simple_resp(
            &mut stream,
            405,
            "Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method Not Allowed\n",
            false,
            &[],
        )?;
        return Ok(());
    }

    let head_only = method == "HEAD";

    if path_only == "/__briskli/logs" {
        let html = logs.render_tkg_log_html(None, "/_assets/tkg.css");
        let body = html.as_bytes();
        write_simple_resp(
            &mut stream,
            200,
            "OK",
            "text/html; charset=utf-8",
            body,
            head_only,
            &[("X-Briskli-Title", "Live HTTP & Magnet Auto-Repair Log Stream")],
        )?;
        return Ok(());
    }

    if let Some(sha_hex) = path_only.strip_prefix("/__briskli/seed/") {
        match vault.read_raw_seed_container(sha_hex) {
            Ok(seed_blob) => {
                write_simple_resp(
                    &mut stream,
                    200,
                    "OK",
                    "application/octet-stream",
                    &seed_blob,
                    head_only,
                    &[("X-Briskli-Magnet-Seed", sha_hex)],
                )?;
                logs.record(LogInput {
                    tab_id,
                    category: "HTTP_ORIGIN",
                    suite: suite.label(),
                    kem_group: suite.expected_kem(),
                    method,
                    uri: path_only,
                    status: 200,
                    bytes: seed_blob.len(),
                    duration_us: t0.elapsed().as_micros() as u64,
                    etag: "",
                    page_title: "Magnet Seed Chunk Container",
                    magnet_xt: &format!("urn:sha384:{}", &sha_hex[..24.min(sha_hex.len())]),
                    message: "Served loopback Magnet seed container to authenticated proxy",
                });
            }
            Err(_) => {
                write_simple_resp(
                    &mut stream,
                    404,
                    "Not Found",
                    "text/plain; charset=utf-8",
                    b"Seed container not found\n",
                    head_only,
                    &[],
                )?;
            }
        }
        return Ok(());
    }

    let entry_opt = {
        let guard = routes.read().ok();
        guard.and_then(|g| {
            if path_only == "/" {
                g.get(entry_route).map(|e| (entry_route.to_string(), e.clone()))
            } else if let Some(e) = g.get(path_only) {
                Some((path_only.to_string(), e.clone()))
            } else if serve_opts.static_dir_mode {
                let trimmed = path_only.trim_end_matches('/');
                let mut found = None;
                for cand in [
                    format!("{trimmed}/index.html"),
                    format!("{trimmed}.html"),
                    format!("{trimmed}/README.html"),
                ] {
                    if let Some(e) = g.get(&cand) {
                        found = Some((cand, e.clone()));
                        break;
                    }
                }
                if found.is_none() {
                    let last_seg = trimmed.rsplit('/').next().unwrap_or("");
                    if !last_seg.contains('.') && !serve_opts.is_tkg_airgap {
                        if let Some(e) = g.get(entry_route) {
                            found = Some((entry_route.to_string(), e.clone()));
                        }
                    }
                }
                found
            } else {
                None
            }
        })
    };

    if path_only == "/favicon.ico" && entry_opt.is_none() && serve_opts.static_dir_mode {
        write_simple_resp(&mut stream, 204, "No Content", "image/x-icon", b"", true, &[])?;
        return Ok(());
    }

    let Some((lookup_route, entry)) = entry_opt else {
        write_simple_resp(
            &mut stream,
            404,
            "Not Found",
            "text/plain; charset=utf-8",
            b"Not found in sealed DAG\n",
            head_only,
            &[],
        )?;
        return Ok(());
    };

    let idx_str = entry.index_1based.to_string();
    let tot_str = entry.total_nodes.to_string();
    let mut hdrs: Vec<(&str, &str)> = vec![
        ("ETag", entry.etag.as_str()),
        ("X-Briskli-Title", entry.title.as_str()),
        ("X-Briskli-Node-Index", idx_str.as_str()),
        ("X-Briskli-Node-Total", tot_str.as_str()),
        ("X-Briskli-Magnet", entry.magnet.magnet_uri.as_str()),
    ];
    if !serve_opts.dual_leaf_attest.is_empty() {
        hdrs.push(("X-Briskli-Dual-Leaf-Attest", serve_opts.dual_leaf_attest.as_str()));
    }
    for (hk, hv) in &serve_opts.custom_headers {
        hdrs.push((hk.as_str(), hv.as_str()));
    }

    if !if_none_match.is_empty() && ct_eq_bytes(if_none_match.as_bytes(), entry.etag.as_bytes()) {
        write_simple_resp(
            &mut stream,
            304,
            "Not Modified",
            &entry.content_type,
            b"",
            true,
            &hdrs,
        )?;
        return Ok(());
    }

    write_simple_resp(
        &mut stream,
        200,
        "OK",
        &entry.content_type,
        &entry.bytes,
        head_only,
        &hdrs,
    )?;

    logs.record(LogInput {
        tab_id,
        category: "HTTP_ORIGIN",
        suite: suite.label(),
        kem_group: suite.expected_kem(),
        method,
        uri: &lookup_route,
        status: 200,
        bytes: if head_only { 0 } else { entry.bytes.len() },
        duration_us: t0.elapsed().as_micros() as u64,
        etag: &entry.etag,
        page_title: &entry.title,
        magnet_xt: &format!("urn:sha384:{}", &entry.sha384[..24]),
        message: "Origin served sealed node to ReverseProxy",
    });

    Ok(())
}

fn write_simple_resp(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    head_only: bool,
    extra_headers: &[(&str, &str)],
) -> std::io::Result<()> {
    let mut hdr = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {len}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         X-Frame-Options: DENY\r\n\
         X-Content-Type-Options: nosniff\r\n",
        len = body.len()
    );
    for (k, v) in extra_headers {
        hdr.push_str(&format!("{k}: {v}\r\n"));
    }
    hdr.push_str("\r\n");
    stream.write_all(hdr.as_bytes())?;
    if !head_only && !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}
