mod crypto;
mod fleet;
mod harness;
mod proxy;
mod seed;
mod telemetry;
mod ui;
mod vault;
mod webview;

use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crypto::SuiteId;
use fleet::{copy_to_clipboard, TabFleetManager};
use proxy::reverse_proxy::{
    fetch_pinned_https, fetch_pinned_https_with_body, fetch_pinned_https_with_sigalgs,
};
use seed::magnet_cas::ProjectCustodyVault;
use telemetry::log_stream::{utc_now_iso8601, LogStreamHub};
use vault::git_vault::{safe_resolve_relative, validate_airgap_html_safety};
use vault::lock_table::GlobalLockTable;

static DIAGNOSTIC_ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

#[derive(serde::Serialize)]
struct CrashDiagnosticRecord<'a> {
    ts_utc: String,
    kind: &'a str,
    command: &'a str,
    thread: String,
    location: Option<String>,
    message: &'a str,
    workspace_root: String,
    cwd: Option<String>,
    exe: Option<String>,
    pid: u32,
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

fn normalize_rel_under_root(root: &Path, abs: &Path) -> String {
    let root_canon = strip_verbatim_prefix(
        &fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()),
    );
    let root_clean = strip_verbatim_prefix(root);
    let abs_clean = strip_verbatim_prefix(abs);
    let rel_path = abs_clean
        .strip_prefix(&root_canon)
        .or_else(|_| abs_clean.strip_prefix(&root_clean))
        .unwrap_or(&abs_clean);
    rel_path.to_string_lossy().replace('\\', "/")
}

fn set_diagnostic_workspace_root(root: &Path) {
    let mut guard = DIAGNOSTIC_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(strip_verbatim_prefix(root));
}

fn active_diagnostic_workspace_root() -> PathBuf {
    {
        let guard = DIAGNOSTIC_ROOT.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref p) = *guard {
            return p.clone();
        }
    }
    resolve_workspace_root(None)
}

fn append_jsonl_line(path: &Path, line: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut fh = OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(fh, "{line}")?;
    Ok(())
}

fn write_crash_diagnostic_to(
    workspace_root: &Path,
    fallback_path: &Path,
    kind: &str,
    command: &str,
    location: Option<String>,
    message: &str,
) -> PathBuf {
    let clean_ws = strip_verbatim_prefix(workspace_root);
    let rec = CrashDiagnosticRecord {
        ts_utc: utc_now_iso8601(),
        kind,
        command,
        thread: thread::current().name().unwrap_or("unnamed").to_string(),
        location,
        message,
        workspace_root: clean_ws.to_string_lossy().into_owned(),
        cwd: env::current_dir()
            .ok()
            .map(|p| strip_verbatim_prefix(&p).to_string_lossy().into_owned()),
        exe: env::current_exe()
            .ok()
            .map(|p| strip_verbatim_prefix(&p).to_string_lossy().into_owned()),
        pid: std::process::id(),
    };
    let json_line = serde_json::to_string(&rec).unwrap_or_else(|_| {
        format!(
            "{{\"ts_utc\":\"{}\",\"kind\":\"{}\",\"command\":\"{}\"}}",
            utc_now_iso8601(),
            kind,
            command
        )
    });

    let primary = clean_ws.join(".briskli").join("crash_diagnostics.jsonl");
    if append_jsonl_line(&primary, &json_line).is_ok() {
        return primary;
    }
    let _ = append_jsonl_line(fallback_path, &json_line);
    fallback_path.to_path_buf()
}

fn log_crash_diagnostic(
    workspace_root: &Path,
    kind: &str,
    command: &str,
    location: Option<String>,
    message: &str,
) -> PathBuf {
    let fallback = env::temp_dir().join("briskli_crash_diagnostics.jsonl");
    write_crash_diagnostic_to(workspace_root, &fallback, kind, command, location, message)
}

fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic payload".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()));
        let ws = active_diagnostic_workspace_root();
        let dest = log_crash_diagnostic(&ws, "panic", "runtime", location.clone(), &msg);
        if let Some(loc) = location {
            eprintln!("PANIC at {loc}: {msg} (logged to {})", dest.display());
        } else {
            eprintln!("PANIC: {msg} (logged to {})", dest.display());
        }
    }));
}

fn dispatch_cli_args(args: &[String]) -> (&str, &[String]) {
    if args.is_empty() {
        ("gui", &[])
    } else {
        (args[0].as_str(), &args[1..])
    }
}

fn is_workspace_root(dir: &Path) -> bool {
    dir.join("_assets").join("tkg.css").is_file()
        || dir.join("boilerplates").is_dir()
        || dir.join("README.html").is_file()
        || dir.join(".git").exists()
}

fn find_workspace_from(cwd: Option<&Path>, exe: Option<&Path>) -> PathBuf {
    let cwd_clean = cwd.map(strip_verbatim_prefix);
    let exe_clean = exe.map(strip_verbatim_prefix);

    if let Some(ref c) = cwd_clean {
        if is_workspace_root(c) {
            return c.clone();
        }
        if let Some(parent) = c.parent() {
            if is_workspace_root(parent) {
                return parent.to_path_buf();
            }
        }
    }
    if let Some(ref e) = exe_clean {
        if let Some(bin_dir) = e.parent() {
            if is_workspace_root(bin_dir) {
                return bin_dir.to_path_buf();
            }
            if let Some(parent) = bin_dir.parent() {
                if is_workspace_root(parent) {
                    return parent.to_path_buf();
                }
            }
        }
    }
    cwd_clean.unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_workspace_root(explicit: Option<String>) -> PathBuf {
    if let Some(p) = explicit {
        let raw = strip_verbatim_prefix(&PathBuf::from(p));
        return fs::canonicalize(&raw)
            .map(|c| strip_verbatim_prefix(&c))
            .unwrap_or(raw);
    }
    let cwd = env::current_dir().ok().map(|p| strip_verbatim_prefix(&p));
    let exe = env::current_exe().ok().map(|p| strip_verbatim_prefix(&p));
    let resolved = find_workspace_from(cwd.as_deref(), exe.as_deref());
    fs::canonicalize(&resolved)
        .map(|c| strip_verbatim_prefix(&c))
        .unwrap_or(resolved)
}

fn main() {
    install_panic_hook();
    let args: Vec<String> = env::args().skip(1).collect();
    let (cmd, rest) = dispatch_cli_args(&args);

    let exit_code = match cmd {
        "gui" => cmd_gui(rest),
        "serve" => cmd_serve(rest),
        "sign" => cmd_sign(rest),
        "fetch" => cmd_fetch(rest),
        "logs" => cmd_logs(rest),
        "build-dev" | "build:dev" => cmd_build_dev(rest),
        "selftest" => cmd_selftest(rest),
        "-h" | "--help" | "help" => {
            print_usage();
            0
        }
        other => {
            eprintln!("Unknown subcommand: {other}");
            print_usage();
            2
        }
    };
    if exit_code != 0 {
        std::process::exit(exit_code);
    }
}

fn print_usage() {
    println!("Briskli 2.0 (v0.1.0) -- Hybrid-PQC 127.0.0.1 ReverseProxy, Shamir 3-of-5 & Magnet Auto-Repair");
    println!("  briskli gui [--root .] [--suite 1|2]");
    println!("  briskli serve [--entry <rel_html>] [--root .] [--telemetry-root <dir>] [--static-dir] [--port 0] [--rate-limit N] [--ttl 1800] [--deadman-cycle N] [--suite 1|2] [--tab 1..7] [--log-stream] [--copy]");
    println!("  briskli sign --file <rel_html> [--root .] [--suite 1|2]");
    println!("  briskli fetch --url https://127.0.0.1:<port>/<path> --pin sha256//... [--suite 1|2] [--method GET] [--body <text>] [--host H] [--header K:V]");
    println!("  briskli logs [--root .] [--limit 50]");
    println!("  briskli build:dev [--root .]");
    println!("  briskli selftest [--log-stream]");
}

fn get_flag(args: &[String], name: &str) -> Option<String> {
    let mut i = 0usize;
    while i < args.len() {
        if args[i] == name && i + 1 < args.len() {
            return Some(args[i + 1].clone());
        }
        i += 1;
    }
    None
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn parse_flag_num<T: std::str::FromStr>(args: &[String], name: &str) -> Result<Option<T>, String> {
    let mut i = 0usize;
    while i < args.len() {
        if args[i] == name {
            if i + 1 >= args.len() {
                return Err(format!("Missing value for {name}"));
            }
            let raw = &args[i + 1];
            let parsed = raw
                .parse::<T>()
                .map_err(|_| format!("Invalid numeric value for {name}: '{raw}'"))?;
            return Ok(Some(parsed));
        }
        i += 1;
    }
    Ok(None)
}

fn parse_suite(args: &[String]) -> Result<SuiteId, String> {
    match get_flag(args, "--suite").as_deref() {
        None | Some("1") => Ok(SuiteId::Suite01AgileHybridPqc),
        Some("2") => Ok(SuiteId::Suite02Cnsa2StrictPqc),
        Some(other) => Err(format!("Invalid --suite '{other}', expected 1 or 2")),
    }
}

fn cmd_gui(args: &[String]) -> i32 {
    let explicit_root = get_flag(args, "--root");
    let root = resolve_workspace_root(explicit_root.clone());
    set_diagnostic_workspace_root(&root);
    if explicit_root.is_none() && !is_workspace_root(&root) {
        let msg = format!(
            "No Briskli workspace root detected at {} (missing _assets/tkg.css, boilerplates/, README.html, or .git). Pass --root <dir> or place binary inside <workspace>/bin/.",
            root.display()
        );
        log_crash_diagnostic(&root, "workspace_warning", "gui", None, &msg);
        eprintln!("WARNING: {msg}");
    }
    let suite = match parse_suite(args) {
        Ok(s) => s,
        Err(e) => {
            log_crash_diagnostic(&root, "startup_error", "gui", None, &e);
            eprintln!("ERROR: {e}");
            return 1;
        }
    };
    let logs = LogStreamHub::new(Some(&root), has_flag(args, "--log-stream"));
    let fleet = match TabFleetManager::new(&root, suite, logs) {
        Ok(f) => f,
        Err(e) => {
            let msg = format!("Failed initializing TabFleetManager: {e}");
            log_crash_diagnostic(&root, "startup_error", "gui", None, &msg);
            eprintln!("ERROR: {msg}");
            return 1;
        }
    };
    if let Err(e) = webview::window_mgr::run_desktop_gui(&root, fleet) {
        let msg = format!("GUI error: {e}");
        log_crash_diagnostic(&root, "startup_error", "gui", None, &msg);
        eprintln!("ERROR: {msg}");
        return 1;
    }
    0
}

fn cmd_serve(args: &[String]) -> i32 {
    if has_flag(args, "--help") || has_flag(args, "-h") {
        println!("Usage: briskli serve [--entry <rel_html>] [--root .] [--telemetry-root <dir>] [--static-dir] [--port 0] [--rate-limit N] [--ttl 1800] [--deadman-cycle N] [--suite 1|2] [--tab 1..7] [--log-stream] [--copy]");
        return 0;
    }
    let root = resolve_workspace_root(get_flag(args, "--root"));
    let telemetry_root = get_flag(args, "--telemetry-root")
        .map(|p| resolve_workspace_root(Some(p)))
        .unwrap_or_else(|| root.clone());
    set_diagnostic_workspace_root(&telemetry_root);

    let explicit_entry = get_flag(args, "--entry");
    let static_dir_mode = has_flag(args, "--static-dir") || explicit_entry.is_none();

    let suite = match parse_suite(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let port: u16 = match parse_flag_num(args, "--port") {
        Ok(v) => v.unwrap_or(0),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let tab_id: u8 = match parse_flag_num(args, "--tab") {
        Ok(Some(t)) if !(1..=7).contains(&t) => {
            eprintln!("ERROR: --tab must be in 1..=7, got {t}");
            return 2;
        }
        Ok(v) => v.unwrap_or(1),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let ttl_secs: u64 = match parse_flag_num(args, "--ttl") {
        Ok(v) => v.unwrap_or(1800),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let deadman_cycle_secs: u64 = match parse_flag_num(args, "--deadman-cycle") {
        Ok(v) => v.unwrap_or(0),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let rate_limit_max_req: usize = match parse_flag_num(args, "--rate-limit") {
        Ok(v) => v.unwrap_or(if static_dir_mode { 0 } else { 120 }),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let stream_stdout = has_flag(args, "--log-stream");
    let stop_file = get_flag(args, "--stop-file").map(PathBuf::from);
    let stop_on_stdin = has_flag(args, "--stop-on-stdin");

    let logs = LogStreamHub::new(Some(&telemetry_root), stream_stdout);
    let fleet = match TabFleetManager::new_with_vault_root(&root, &telemetry_root, suite, Arc::clone(&logs)) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("ERROR: Vault init failed: {e}");
            return 1;
        }
    };
    let st = if static_dir_mode {
        match fleet.open_static_dir_tab_with_cycle(
            tab_id,
            explicit_entry.as_deref(),
            port,
            ttl_secs,
            rate_limit_max_req,
            deadman_cycle_secs,
        ) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("ERROR: Open Static Tab failed: {e}");
                return 1;
            }
        }
    } else {
        match fleet.open_tab_with_cycle(
            tab_id,
            explicit_entry.as_deref().unwrap_or("README.html"),
            port,
            ttl_secs,
            deadman_cycle_secs,
        ) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("ERROR: Open Tab failed: {e}");
                return 1;
            }
        }
    };

    let prompt = fleet.prompt_for_tab(tab_id).unwrap_or_default();
    if has_flag(args, "--copy") {
        let _ = copy_to_clipboard(&prompt);
    }

    let entry_label = explicit_entry
        .as_deref()
        .map(|s| s.trim_start_matches("./").to_string())
        .unwrap_or_default();
    let bridge_pem = st
        .bridge_pem_path
        .as_ref()
        .or(st.primary_pem_path.as_ref())
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let pqc_pem = st
        .primary_pem_path
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let stream_log_str = logs
        .stream_file_path()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "memory".to_string());

    println!(
        "BRISKLI_PROXY_READY tab={} port={} suite={} pin={} bridge_pin={} entry=/{} stream_log={}",
        st.tab_id,
        st.proxy_port,
        st.suite.label(),
        st.spki_pin,
        st.bridge_spki_pin,
        entry_label,
        stream_log_str
    );
    let ready_json = serde_json::json!({
        "tab": st.tab_id,
        "port": st.proxy_port,
        "suite": st.suite.label(),
        "pin": st.spki_pin,
        "bridge_pin": st.bridge_spki_pin,
        "cert_pem": bridge_pem,
        "pqc_cert_pem": pqc_pem,
        "entry": format!("/{entry_label}"),
        "stream_log": stream_log_str,
        "static_dir": static_dir_mode,
        "rate_limit": rate_limit_max_req,
        "dual_leaf_attest": st.dual_leaf_attest
    });
    println!("BRISKLI_READY_JSON: {ready_json}");
    println!("PROMPT: {prompt}");
    println!("LOGS_URL: https://127.0.0.1:{}/__briskli/logs", st.proxy_port);

    let stop_signal = Arc::new(std::sync::atomic::AtomicBool::new(false));
    if stop_on_stdin {
        let sig = Arc::clone(&stop_signal);
        let _ = thread::Builder::new()
            .name("briskli-stdin-watch".to_string())
            .spawn(move || {
                use std::io::Read;
                let mut buf = [0u8; 64];
                loop {
                    match std::io::stdin().read(&mut buf) {
                        Ok(0) | Err(_) => {
                            sig.store(true, std::sync::atomic::Ordering::Release);
                            break;
                        }
                        Ok(_) => {}
                    }
                }
            });
    }

    loop {
        thread::sleep(Duration::from_millis(250));
        if stop_signal.load(std::sync::atomic::Ordering::Acquire) {
            fleet.close_all();
            break;
        }
        if let Some(ref sf) = stop_file {
            if sf.exists() {
                let _ = fs::remove_file(sf);
                fleet.close_all();
                break;
            }
        }
        fleet.sweep_expired_tabs();
        if !fleet.is_tab_live(tab_id) {
            println!(
                "BRISKLI_DEADMAN_CLOSED: tab={} port={} closed cleanly",
                tab_id, st.proxy_port
            );
            fleet.close_all();
            break;
        }
    }
    0
}

fn cmd_sign(args: &[String]) -> i32 {
    let root = resolve_workspace_root(get_flag(args, "--root"));
    set_diagnostic_workspace_root(&root);
    let file_rel = match get_flag(args, "--file") {
        Some(f) => f,
        None => {
            eprintln!("ERROR: Missing --file <rel_html>");
            return 2;
        }
    };
    let suite = match parse_suite(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let logs = LogStreamHub::new(Some(&root), has_flag(args, "--log-stream"));
    let vault = match ProjectCustodyVault::init_or_load(&root, suite, logs) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("ERROR: Vault init failed: {e}");
            return 1;
        }
    };
    let abs = match safe_resolve_relative(&root, &file_rel) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 1;
        }
    };
    let norm_rel = normalize_rel_under_root(&root, &abs);

    match vault.sign_dev_document(&norm_rel, &abs) {
        Ok(entry) => {
            println!(
                "SIGNED_OK rel={} sha384={} pub_fp16={} sig_b64_len={}",
                entry.rel_path,
                entry.new_sha384,
                entry.pub_fp16,
                entry.slhdsa_sig_b64.len()
            );
            0
        }
        Err(e) => {
            eprintln!("ERROR: Sign failed: {e}");
            1
        }
    }
}

fn parse_loopback_fetch_url(url: &str) -> Result<(u16, String, Option<String>), String> {
    let (host_label, rest) = if let Some(r) = url.strip_prefix("https://127.0.0.1:") {
        ("127.0.0.1", r)
    } else if let Some(r) = url.strip_prefix("https://localhost:") {
        ("localhost", r)
    } else {
        return Err(
            "Only https://127.0.0.1:<port>/<path> or https://localhost:<port>/<path> URLs allowed (Rule 21)"
                .to_string(),
        );
    };
    let (port_str, path) = match rest.split_once('/') {
        Some((p, r)) => (p, format!("/{r}")),
        None => (rest, "/".to_string()),
    };
    let port = port_str
        .parse::<u16>()
        .map_err(|_| "Invalid port in URL".to_string())?;
    let inferred_host = if host_label == "localhost" {
        Some(format!("localhost:{port}"))
    } else {
        None
    };
    Ok((port, path, inferred_host))
}

fn cmd_fetch(args: &[String]) -> i32 {
    let url = match get_flag(args, "--url") {
        Some(u) => u,
        None => {
            eprintln!("ERROR: Missing --url https://127.0.0.1:<port>/<path>");
            return 2;
        }
    };
    let pin = match get_flag(args, "--pin") {
        Some(p) => p,
        None => {
            eprintln!("ERROR: Missing --pin sha256//...");
            return 2;
        }
    };
    let suite = match parse_suite(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let method = get_flag(args, "--method").unwrap_or_else(|| "GET".to_string());
    let host_override = get_flag(args, "--host");
    let body_opt = get_flag(args, "--body");

    let (port, path, inferred_host) = match parse_loopback_fetch_url(&url) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let effective_host = host_override.or(inferred_host);

    let mut hdr_pairs: Vec<(String, String)> = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        if args[i] == "--header" && i + 1 < args.len() {
            if let Some((k, v)) = args[i + 1].split_once(':') {
                hdr_pairs.push((k.trim().to_string(), v.trim().to_string()));
            }
        }
        i += 1;
    }
    let hdr_refs: Vec<(&str, &str)> = hdr_pairs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    let res = if let Some(ref b) = body_opt {
        fetch_pinned_https_with_body(
            suite,
            port,
            &pin,
            &method,
            &path,
            effective_host.as_deref(),
            &hdr_refs,
            b.as_bytes(),
        )
    } else {
        fetch_pinned_https(
            suite,
            port,
            &pin,
            &method,
            &path,
            effective_host.as_deref(),
            &hdr_refs,
        )
    };

    match res {
        Ok((status, kem, head, body)) => {
            println!("STATUS={status} KEM={kem} PIN_VERIFIED=true BODY_BYTES={}", body.len());
            for line in head.lines().take(12) {
                println!("HDR: {line}");
            }
            if !body.is_empty() {
                let preview = String::from_utf8_lossy(&body[..body.len().min(600)]);
                println!("BODY_PREVIEW:\n{preview}");
            }
            0
        }
        Err(e) => {
            eprintln!("ERROR: Fetch failed: {e}");
            1
        }
    }
}

fn cmd_logs(args: &[String]) -> i32 {
    let root = resolve_workspace_root(get_flag(args, "--root"));
    set_diagnostic_workspace_root(&root);
    let limit: usize = match parse_flag_num(args, "--limit") {
        Ok(v) => v.unwrap_or(50),
        Err(e) => {
            eprintln!("ERROR: {e}");
            return 2;
        }
    };
    let stream_path = root.join(".briskli").join("http_stream.jsonl");
    if !stream_path.is_file() {
        println!("No HTTP log stream recorded yet at {}", stream_path.display());
        return 0;
    }
    match fs::read_to_string(&stream_path) {
        Ok(content) => {
            let lines: Vec<&str> = content.lines().collect();
            let start = lines.len().saturating_sub(limit);
            for line in &lines[start..] {
                println!("{line}");
            }
            0
        }
        Err(e) => {
            eprintln!("ERROR: Read log stream: {e}");
            1
        }
    }
}

fn write_dev_writable_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create dir {}: {e}", parent.display()))?;
    }
    if path.exists() && !GlobalLockTable::is_protected_policy_file(path) && GlobalLockTable::is_readonly(path) {
        let _ = GlobalLockTable::set_readonly(path, false);
    }
    fs::write(path, bytes).map_err(|e| format!("Write {}: {e}", path.display()))
}

fn rewrite_dist_dev_links(raw_html: &str) -> String {
    raw_html
        .replace("./dist-hero/hero.html", "./hero.html")
        .replace("../dist-hero/hero.html", "../hero.html")
        .replace("./dist-dev/index.html", "./index.html")
        .replace("../dist-dev/index.html", "../index.html")
}

fn render_dist_dev_index_html() -> &'static str {
    r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="Briskli 2.0 Stage 2 build:dev v0.1.0 airgapped distribution hub: Dual-Suite PQC TLS 1.3 ReverseProxy, 3-of-5 Shamir GF(2^8) Magnet auto-repair, atomic workbench UI, and Stage 3 gate.">
  <meta name="doc:id" content="BRK-DEV-001">
  <meta name="doc:classification" content="PUBLIC // MIT OPEN SOURCE -- ZERO ATTRIBUTION">
  <meta name="doc:policy-name" content="AI Risk Policy">
  <meta name="doc:risk-tier" content="TIER 2 -- EVALUATIVE BUILD">
  <meta name="doc:version" content="v0.1.0">
  <meta name="doc:status" content="STAGE 2: build:dev">
  <meta name="doc:created" content="2026-12-07">
  <meta name="doc:updated" content="2026-12-07">
  <title>Briskli 2.0 -- Stage 2 build:dev (v0.1.0) Distribution Hub</title>
  <link rel="stylesheet" href="_assets/tkg.css">
</head>
<body data-doc-id="BRK-DEV-001" data-doc-type="stage2-build-dev" data-doc-status="stage-2-build-dev">
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <p class="loopback-only-gate" role="alert">[SECURITY GATE] Serve strictly via 127.0.0.1 HTML+CSS Loopback Server or HTTPS ReverseProxy (file:// disabled).</p>

  <header>
    <div class="filing-card" role="region" aria-label="Document Filing Header">
      <div class="filing-card-title">
        <h1>Briskli 2.0 -- Stage 2 (<code>build:dev</code>, <code>v0.1.0</code>) Distribution Hub</h1>
        <p class="filing-card-subtitle">Self-contained Stage 2 Pure-Rust, HTML, and CSS distribution bundle with Dual-Leaf PQC TLS 1.3 ReverseProxy, crash-safe Shamir <code>3-of-5</code> + Magnet self-repair, progressive Rainbow Tabbed Drawers, and Stage 3 release gate.</p>
      </div>
      <dl class="filing-grid">
        <div class="filing-row"><dt>Doc-ID</dt><dd><code>BRK-DEV-001</code></dd></div>
        <div class="filing-row"><dt>Classification</dt><dd><span class="tag tag-ok">PUBLIC // MIT OPEN SOURCE</span></dd></div>
        <div class="filing-row"><dt>Policy &amp; Tier</dt><dd><a href="_assets/ai_risk_policy.html#tier-2">AI Risk Policy (TIER 2 -- EVALUATIVE BUILD)</a></dd></div>
        <div class="filing-row"><dt>Version</dt><dd><code>v0.1.0</code></dd></div>
        <div class="filing-row"><dt>Status</dt><dd><span class="ind-idle">STAGE 2: build:dev ACTIVE</span></dd></div>
        <div class="filing-row"><dt>Updated</dt><dd class="date">2026-12-07</dd></div>
        <div class="filing-row"><dt>Network Posture</dt><dd><span class="tag tag-ok">127.0.0.1 LOOPBACK ONLY</span></dd></div>
      </dl>
    </div>

    <nav class="tkg-nav" aria-label="Stage 2 Build Graph Navigation">
      <span class="nav-label">Stage 2 Distribution Graph</span>
      <ul>
        <li><a href="./README.html">Master Hub</a></li>
        <li><a href="./hero.html">Stage 1 Showcase</a></li>
        <li><a href="./stage0_brief.html">Stage 0 Brief</a></li>
        <li><a href="./architecture_plan.html">Architecture Plan</a></li>
        <li><a href="./04_audit_report.html">Cargo &amp; PQC Audit</a></li>
        <li><a href="./05_log_stream_and_magnet_proxy.html">HTTP Log Stream &amp; Magnet Proxy</a></li>
        <li><a href="./boilerplates/README.html">Starter Workflow DAGs</a></li>
        <li><a href="#stage2-matrix">1. Stage 2 Verification Matrix</a></li>
        <li><a href="#module-ledger">2. Atomic Module Ledger</a></li>
        <li><a href="#stage3-gate">3. Stage 3 Release Gate</a></li>
        <li><a href="_assets/ai_risk_policy.html">AI Risk Policy</a></li>
      </ul>
    </nav>
  </header>

  <main id="main-content">
    <section id="stage2-matrix">
      <fieldset>
        <legend><strong>1. Stage 2 (<code>build:dev</code>, <code>v0.1.0</code>) Capability &amp; Verification Matrix</strong></legend>
        <div class="callout callout-info">
          <p><strong>Stage 2 Custody &amp; Quality Boundary:</strong> Generated deterministically by <code>briskli build:dev</code> in pure Rust without external JS frameworks. All pages enforce <code>Disallow: /</code>, <code>noindex, nofollow</code>, opaque <code>rgb()</code> AAA contrast, and read-only policy custody while Stage 3 (<code>build:prod</code>, <code>v1.0.0</code>) remains gated behind explicit owner approval.</p>
        </div>
        <div class="table-wrap">
          <table>
            <caption>Implemented Stage 2 capabilities and verified runtime invariants</caption>
            <thead>
              <tr>
                <th scope="col">Subsystem</th>
                <th scope="col">Implemented Behaviour (v0.1.0)</th>
                <th scope="col">Verification Signal</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>Dual-Leaf PQC TLS 1.3</code></td>
                <td>OpenSSL 3.6+ <code>Suite 0x01</code> (<code>X25519MLKEM768</code> + <code>ML-DSA-65</code> + <code>P-384</code> bridge attested via <code>SLH-DSA-SHA2-256s</code>) physically separated from <code>Suite 0x02</code> (<code>MLKEM1024</code> + <code>ML-DSA-87</code>) across 32-worker bounded TLS accept threads.</td>
                <td><span class="ind-idle">SUITE ISOLATED (GREEN)</span></td>
              </tr>
              <tr>
                <td><code>Shamir 3-of-5 + Magnet Heal</code></td>
                <td>Constant-time <code>GF(2^8)</code> secret sharing with 16 KiB <code>HMAC-SHA-384</code> Magnet seeds (<code>.briskli/seeds/</code>), hot-swapping <code>SLH-DSA</code> updates (<code>200</code>) and reverting unsigned edits (<code>#423</code>).</td>
                <td><span class="ind-active">500MS WATCHER (G/B FLASH)</span></td>
              </tr>
              <tr>
                <td><code>Crash-Safe +R Lock Journal</code></td>
                <td><code>GlobalLockTable</code> persists active writable-restore paths to <code>.briskli/locks.jsonl</code>, checks OS PID liveness on startup, and recovers stale non-policy <code>+R</code> locks while preserving immutable policy custody.</td>
                <td><span class="ind-idle">JOURNAL RECOVERED (GREEN)</span></td>
              </tr>
              <tr>
                <td><code>Inactivity Deadman Switch</code></td>
                <td>Timeout holds <code>127.0.0.1:&lt;port&gt;</code> on a zero-JS short-code cycling gate (<code>/__briskli/deadman/&lt;5CHAR&gt;</code> &amp; <code>&lt;5char&gt;.localhost</code>): type <code>&lt;CODE&gt; yes</code> to resume or click <code>No</code> to close the port cleanly.</td>
                <td><span class="ind-warn">SHORT-CODE HOLD (YELLOW)</span></td>
              </tr>
              <tr>
                <td><code>Atomic Dark/Light Pillbar UI</code></td>
                <td>Zero-JS SSR workbench backed by four atomic CSS modules under <code>ui/styles/</code> with progressive <code>+ Tab</code> rainbow drawers, per-tab Idle TTL (<code>30m</code>/<code>60m</code>/<code>Off</code>), state-aware soft error ack, and scoped white-paper preview.</td>
                <td><span class="ind-idle">AAA DARK &amp; LIGHT (GREEN)</span></td>
              </tr>
              <tr>
                <td><code>Loopback QA &amp; Showcase</code></td>
                <td><code>briskli serve --static-dir --log-stream</code> fronts both 10-pillar CDP <code>/site-test</code> audits and hardened <code>127.0.0.1</code> local Docker <code>/site-showcase</code> previews.</td>
                <td><span class="ind-active">HTTP STREAM ARMED (G/B FLASH)</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </fieldset>
    </section>

    <section id="module-ledger">
      <fieldset>
        <legend><strong>2. Stage 2 Pure-Rust Module Ledger (Rule 15 Progressive Code Table)</strong></legend>
        <details open>
          <summary>Active Stage 2 workspace modules &amp; build outputs (Lines 001-006)</summary>
          <div class="table-wrap">
            <table class="code-table">
              <caption>MODULE // BRISKLI STAGE 2 WORKSPACE INVENTORY -- Lines 001-006</caption>
              <thead>
                <tr>
                  <th scope="col" class="num">Ln</th>
                  <th scope="col">Layer</th>
                  <th scope="col">Relative Path &amp; Responsibility</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="num">001</td>
                  <td class="op"><code>TLS</code></td>
                  <td><samp>./src/crypto/{openssl_ffi,suite_01_hybrid,suite_02_cnsa2}.rs<wbr> -- Dual-leaf TLS 1.3 contexts, X25519MLKEM768 / MLKEM1024 separation, and Shamir GF(2^8)</samp></td>
                </tr>
                <tr>
                  <td class="num">002</td>
                  <td class="op"><code>SEED</code></td>
                  <td><samp>./src/seed/magnet_cas.rs<wbr> -- 16 KiB HMAC-SHA-384 chunk seeding, SLH-DSA-SHA2-256s signatures, and Magnet self-repair</samp></td>
                </tr>
                <tr>
                  <td class="num">003</td>
                  <td class="op"><code>LOCK</code></td>
                  <td><samp>./src/vault/{git_vault,lock_table,sanitizer}.rs<wbr> -- Zero-dep DAG/static crawl, crash-safe locks.jsonl recovery, and preview allowlist sanitizer</samp></td>
                </tr>
                <tr>
                  <td class="num">004</td>
                  <td class="op"><code>PROXY</code></td>
                  <td><samp>./src/proxy/{reverse_proxy,deadman_gate}.rs<wbr> -- Bounded 32-worker 127.0.0.1 HTTPS gateway, ETag/304, soft-error ack, and short-code Deadman Switch</samp></td>
                </tr>
                <tr>
                  <td class="num">005</td>
                  <td class="op"><code>GUI</code></td>
                  <td><samp>./src/ui/ssr_render.rs + ./ui/styles/01..04.css<wbr> -- Zero-JS atomic workbench SSR with Dark/Light themes and live background refresh</samp></td>
                </tr>
                <tr>
                  <td class="num">006</td>
                  <td class="op"><code>DIST</code></td>
                  <td><samp>./src/main.rs (briskli build:dev)<wbr> -- Pure-Rust airgapped dist-dev/ generator and static HTML-TKG validation pass</samp></td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </fieldset>
    </section>

    <section id="stage3-gate">
      <fieldset>
        <legend><strong>3. Hard Rule 12 Gate -- Stage 2 (<code>build:dev</code>) to Stage 3 (<code>build:prod</code>)</strong></legend>
        <div class="callout callout-policy">
          <p><strong>Stage Gate Discipline:</strong> All Stage 2 (<code>build:dev</code>, <code>v0.1.0</code>) crates, tests, UI modules, and airgapped documentation artifacts remain non-indexable (<code>Disallow: /</code>) and require explicit owner sign-off before advancing to Stage 3 (<code>build:prod</code> / <code>v1.0.0</code>, cross-platform Cosmopolitan APE packaging, and public release).</p>
        </div>
        <div class="signoff-card" role="region" aria-label="Stage 2 Build Sign-Off">
          <p class="signoff-header">Stage 2 (build:dev v0.1.0) &rarr; Stage 3 (build:prod v1.0.0) Gate Record</p>
          <p class="signoff-line">[Stage 2 build:dev v0.1.0 Verified -- Awaiting Explicit Owner Sign-Off Before Stage 3 build:prod]</p>
          <dl class="signoff-meta">
            <div><dt>Document ID</dt><dd><code>BRK-DEV-001</code></dd></div>
            <div><dt>Current Stage</dt><dd><code>STAGE 2: build:dev (v0.1.0)</code></dd></div>
            <div><dt>Next Stage</dt><dd><code>STAGE 3: build:prod (v1.0.0)</code></dd></div>
            <div><dt>Gate State</dt><dd><span class="ind-warn">STAGE 3 LOCKED PENDING APPROVAL</span></dd></div>
          </dl>
        </div>
      </fieldset>
    </section>
  </main>

  <footer class="doc-footer">
    <dl class="footer-grid">
      <div class="footer-item"><dt>Handling Notice</dt><dd>PUBLIC OSS STAGE 2 BUILD:DEV -- ZERO ATTRIBUTION -- NOINDEX</dd></div>
      <div class="footer-item"><dt>Build Version</dt><dd><code>v0.1.0</code></dd></div>
      <div class="footer-item"><dt>Governance</dt><dd><a href="_assets/ai_risk_policy.html">AI Risk Policy</a></dd></div>
    </dl>
  </footer>
</body>
</html>
"##
}

fn cmd_build_dev(args: &[String]) -> i32 {
    let root = resolve_workspace_root(get_flag(args, "--root"));
    set_diagnostic_workspace_root(&root);
    let out_dir = root.join("dist-dev");

    if let Err(e) = fs::create_dir_all(out_dir.join("_assets"))
        .and_then(|_| fs::create_dir_all(out_dir.join("boilerplates")))
    {
        eprintln!("ERROR: Failed creating dist-dev layout: {e}");
        return 1;
    }

    // 1. Copy robots.txt and _assets (protecting policy +R custody)
    if let Ok(robots) = fs::read(root.join("robots.txt")) {
        if let Err(e) = write_dev_writable_file(&out_dir.join("robots.txt"), &robots) {
            eprintln!("ERROR: {e}");
            return 1;
        }
    }
    for asset in ["tkg.css", "ai_risk_policy.html"] {
        let src = root.join("_assets").join(asset);
        match fs::read(&src) {
            Ok(bytes) => {
                let dst = out_dir.join("_assets").join(asset);
                if let Err(e) = write_dev_writable_file(&dst, &bytes) {
                    eprintln!("ERROR: {e}");
                    return 1;
                }
            }
            Err(e) => {
                eprintln!("ERROR: Missing {}: {e}", src.display());
                return 1;
            }
        }
    }
    let pol_name = GlobalLockTable::protected_policy_filename();
    let pol_src = root.join("_assets").join(pol_name);
    let pol_dst = out_dir.join("_assets").join(pol_name);
    if let Ok(pol_bytes) = fs::read(&pol_src) {
        if pol_dst.exists() && GlobalLockTable::is_readonly(&pol_dst) {
            let _ = GlobalLockTable::set_readonly(&pol_dst, false);
        }
        if let Err(e) = fs::write(&pol_dst, &pol_bytes) {
            eprintln!("ERROR: Write dist-dev {pol_name}: {e}");
            return 1;
        }
        if let Err(e) = GlobalLockTable::set_readonly(&pol_dst, true) {
            eprintln!("ERROR: Arm +R on dist-dev {pol_name}: {e}");
            return 1;
        }
    }

    // 2. Copy HTML pages with rewritten intra-bundle paths so zero links break inside dist-dev/
    let mut html_paths: Vec<PathBuf> = Vec::new();
    let copies = [
        ("dist-hero/hero.html", "hero.html"),
        ("README.html", "README.html"),
        ("stage0_brief.html", "stage0_brief.html"),
        ("architecture_plan.html", "architecture_plan.html"),
        ("04_audit_report.html", "04_audit_report.html"),
        ("05_log_stream_and_magnet_proxy.html", "05_log_stream_and_magnet_proxy.html"),
    ];
    for (src_rel, dst_rel) in copies {
        let src_p = root.join(src_rel);
        let Ok(raw) = fs::read_to_string(&src_p) else {
            eprintln!("ERROR: Missing source page {}", src_p.display());
            return 1;
        };
        let rewritten = rewrite_dist_dev_links(&raw);
        let dst_p = out_dir.join(dst_rel);
        if let Err(e) = write_dev_writable_file(&dst_p, rewritten.as_bytes()) {
            eprintln!("ERROR: {e}");
            return 1;
        }
        html_paths.push(dst_p);
    }

    let bp_dir = root.join("boilerplates");
    if let Ok(rd) = fs::read_dir(&bp_dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_file()
                && p.extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("html"))
                    .unwrap_or(false)
            {
                if let Ok(raw) = fs::read_to_string(&p) {
                    let rewritten = rewrite_dist_dev_links(&raw);
                    let dst_p = out_dir.join("boilerplates").join(ent.file_name());
                    if let Err(e) = write_dev_writable_file(&dst_p, rewritten.as_bytes()) {
                        eprintln!("ERROR: {e}");
                        return 1;
                    }
                    html_paths.push(dst_p);
                }
            }
        }
    }

    // 3. Emit Stage 2 dist-dev/index.html & sitemap.xml
    let index_path = out_dir.join("index.html");
    if let Err(e) = write_dev_writable_file(&index_path, render_dist_dev_index_html().as_bytes()) {
        eprintln!("ERROR: {e}");
        return 1;
    }
    html_paths.push(index_path);
    html_paths.push(out_dir.join("_assets").join("ai_risk_policy.html"));

    let sitemap_routes = [
        "/index.html",
        "/README.html",
        "/hero.html",
        "/stage0_brief.html",
        "/architecture_plan.html",
        "/04_audit_report.html",
        "/05_log_stream_and_magnet_proxy.html",
        "/boilerplates/README.html",
    ];
    let mut sitemap = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
    for route in sitemap_routes {
        sitemap.push_str(&format!("  <url><loc>https://127.0.0.1{route}</loc></url>\n"));
    }
    sitemap.push_str("</urlset>\n");
    if let Err(e) = write_dev_writable_file(&out_dir.join("sitemap.xml"), sitemap.as_bytes()) {
        eprintln!("ERROR: {e}");
        return 1;
    }

    // 4. Validate every emitted HTML file in dist-dev/ against HTML-TKG airgap invariants
    for hp in &html_paths {
        let rel = hp
            .strip_prefix(&out_dir)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| hp.display().to_string());
        match fs::read(hp) {
            Ok(bytes) => {
                if let Err(e) = validate_airgap_html_safety(&rel, &bytes) {
                    eprintln!("ERROR: Airgap check failed for dist-dev/{rel}: {e}");
                    return 1;
                }
            }
            Err(e) => {
                eprintln!("ERROR: Re-read dist-dev/{rel}: {e}");
                return 1;
            }
        }
    }

    println!(
        "BUILD_DEV_READY: out_dir={} html_files={} policy_ro={}",
        out_dir.display(),
        html_paths.len(),
        GlobalLockTable::is_readonly(&pol_dst)
    );
    0
}

fn cmd_selftest(args: &[String]) -> i32 {
    let stream_stdout = has_flag(args, "--log-stream");
    let uniq = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let ws = env::temp_dir().join(format!("briskli_selftest_{uniq}"));
    if let Err(e) = fs::create_dir_all(ws.join("_assets")) {
        eprintln!("ERROR: mkdir temp ws: {e}");
        return 1;
    }
    let _ = fs::write(
        ws.join("_assets/tkg.css"),
        "body{background-color:rgb(255,255,255);color:rgb(0,0,0);}",
    );
    let v1 = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Stage2 SelfTest V1</title><link rel=\"stylesheet\" href=\"_assets/tkg.css\"></head><body><a href=\"sub.html\">Next</a></body></html>";
    let sub = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Stage2 Sub Node</title></head><body>Sub OK</body></html>";
    let _ = fs::write(ws.join("dag.html"), v1);
    let _ = fs::write(ws.join("sub.html"), sub);

    let logs = LogStreamHub::new(Some(&ws), stream_stdout);
    let res = run_selftest_inner(&ws, Arc::clone(&logs));
    let _ = fs::remove_dir_all(&ws);

    match res {
        Ok(summary) => {
            println!("{summary}");
            0
        }
        Err(e) => {
            eprintln!("SELFTEST_FAIL: {e}");
            1
        }
    }
}

fn run_selftest_inner(ws: &Path, logs: Arc<LogStreamHub>) -> Result<String, String> {
    // Test Suite 0x01 ReverseProxy + Shamir 3-of-5 + Magnet Auto-Repair + SLH-DSA Rotation
    let fleet1 = TabFleetManager::new(ws, SuiteId::Suite01AgileHybridPqc, Arc::clone(&logs))?;
    let st1 = fleet1.open_tab(1, "dag.html", 0, 1800)?;

    let (c_bridge, kem_bridge, head_bridge, _) = fetch_pinned_https_with_sigalgs(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.bridge_spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
        Some("ecdsa_secp384r1_sha384"),
    )?;
    if c_bridge != 200 || kem_bridge != "X25519MLKEM768" {
        return Err(format!(
            "Suite 0x01 dual-leaf bridge expected 200+X25519MLKEM768, got {c_bridge}+{kem_bridge}"
        ));
    }
    if !head_bridge.contains("X-Briskli-Magnet:") {
        return Err("Missing Magnet header on dual-leaf bridge response".to_string());
    }

    let (c200, kem1, head1, body1) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
    )?;
    if c200 != 200 || kem1 != "X25519MLKEM768" {
        return Err(format!("Suite 0x01 expected 200+X25519MLKEM768, got {c200}+{kem1}"));
    }

    let etag = head1
        .lines()
        .find_map(|l| {
            l.split_once(':')
                .filter(|(k, _)| k.eq_ignore_ascii_case("etag"))
                .map(|(_, v)| v.trim().to_string())
        })
        .ok_or_else(|| "Missing ETag".to_string())?;
    let (c304, _, _, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[("If-None-Match", &etag)],
    )?;
    if c304 != 304 {
        return Err(format!("Expected 304, got {c304}"));
    }

    let (c400, _, _, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        Some("bad-host.invalid:443"),
        &[],
    )?;
    let (c403, _, _, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/../secret",
        None,
        &[],
    )?;
    let (c405, _, _, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "POST",
        "/dag.html",
        None,
        &[],
    )?;
    if c400 != 400 || c403 != 403 || c405 != 405 {
        return Err(format!("Expected 400/403/405, got {c400}/{c403}/{c405}"));
    }

    // Unsigned tamper -> auto-heal via Shamir 3-of-5 + Magnet -> #423
    GlobalLockTable::set_readonly(&ws.join("dag.html"), false)?;
    fs::write(ws.join("dag.html"), b"ROGUE_TAMPER").map_err(|e| e.to_string())?;
    let (c423, _, _, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
    )?;
    if c423 != 423 || fs::read(&ws.join("dag.html")).map_err(|e| e.to_string())? != body1 {
        return Err("Magnet auto-repair failed on unsigned tamper".to_string());
    }

    // Signed SLH-DSA-SHA2-256s dev update -> zero-downtime hot swap on same proxy port
    let v2 = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Stage2 SelfTest V2</title><link rel=\"stylesheet\" href=\"_assets/tkg.css\"></head><body>Rotated V2</body></html>";
    GlobalLockTable::set_readonly(&ws.join("dag.html"), false)?;
    fs::write(ws.join("dag.html"), v2).map_err(|e| e.to_string())?;
    fleet1.vault().sign_dev_document("dag.html", &ws.join("dag.html"))?;
    let (c_rot, _, _, body_rot) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
    )?;
    if c_rot != 200 || String::from_utf8_lossy(&body_rot) != v2 {
        return Err("Signed rotation failed behind live ReverseProxy".to_string());
    }

    // Exercise 127.0.0.1 Inactivity Deadman Switch (302 hold -> <5CHAR> yes resume -> No port close)
    let dm_code = fleet1.arm_deadman_tab(1)?;
    let (c_dm_redir, _, h_dm_redir, _) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
    )?;
    if c_dm_redir != 302 || !h_dm_redir.contains(&dm_code) {
        return Err(format!("Expected 302 deadman redirect to {dm_code}, got {c_dm_redir}"));
    }
    let (c_dm_page, _, _, b_dm_page) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        &format!("/__briskli/deadman/{dm_code}?next=%2Fdag.html"),
        None,
        &[],
    )?;
    let s_dm = String::from_utf8_lossy(&b_dm_page);
    let dm_nonce = s_dm
        .split("name=\"nonce\" value=\"")
        .nth(1)
        .and_then(|s| s.split('"').next())
        .unwrap_or("")
        .to_string();
    if c_dm_page != 200 || dm_nonce.is_empty() {
        return Err("Deadman Switch challenge page missing nonce".to_string());
    }
    let (c_dm_res, _, _, _) = fetch_pinned_https_with_body(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "POST",
        "/__briskli/deadman/verify",
        None,
        &[("Content-Type", "application/x-www-form-urlencoded")],
        format!("nonce={dm_nonce}&next=%2Fdag.html&confirm={dm_code}+yes").as_bytes(),
    )?;
    if c_dm_res != 303 {
        return Err(format!("Expected 303 deadman resume, got {c_dm_res}"));
    }
    let dm_code2 = fleet1.arm_deadman_tab(1)?;
    let (_, _, _, b_dm2) = fetch_pinned_https(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "GET",
        &format!("/__briskli/deadman/{dm_code2}?next=%2Fdag.html"),
        None,
        &[],
    )?;
    let s_dm2 = String::from_utf8_lossy(&b_dm2);
    let dm_close_nonce = s_dm2
        .split("name=\"nonce\" value=\"")
        .nth(2)
        .and_then(|s| s.split('"').next())
        .unwrap_or("")
        .to_string();
    let (c_dm_no, _, _, _) = fetch_pinned_https_with_body(
        SuiteId::Suite01AgileHybridPqc,
        st1.proxy_port,
        &st1.spki_pin,
        "POST",
        "/__briskli/deadman/close",
        None,
        &[("Content-Type", "application/x-www-form-urlencoded")],
        format!("nonce={dm_close_nonce}").as_bytes(),
    )?;
    if c_dm_no != 200 {
        return Err(format!("Expected 200 deadman close, got {c_dm_no}"));
    }
    fleet1.sweep_expired_tabs();
    if fleet1.is_tab_live(1) {
        return Err("Deadman No close did not shut down tab".to_string());
    }
    fleet1.close_all();

    // Test Suite 0x02 CNSA2_STRICT_PQC in an isolated sub-workspace
    let ws2 = ws.join("cnsa2_ws");
    fs::create_dir_all(ws2.join("_assets")).map_err(|e| e.to_string())?;
    fs::write(ws2.join("_assets/tkg.css"), "body{}").map_err(|e| e.to_string())?;
    fs::write(ws2.join("dag.html"), v2).map_err(|e| e.to_string())?;
    let fleet2 = TabFleetManager::new(&ws2, SuiteId::Suite02Cnsa2StrictPqc, Arc::clone(&logs))?;
    let st2 = fleet2.open_tab(2, "dag.html", 0, 1800)?;
    let (c_l5, kem2, _, _) = fetch_pinned_https(
        SuiteId::Suite02Cnsa2StrictPqc,
        st2.proxy_port,
        &st2.spki_pin,
        "GET",
        "/dag.html",
        None,
        &[],
    )?;
    if c_l5 != 200 || kem2 != "MLKEM1024" {
        return Err(format!("Suite 0x02 expected 200+MLKEM1024, got {c_l5}+{kem2}"));
    }
    fleet2.close_all();

    Ok(format!(
        "SELFTEST_PASS: suite01_kem={} suite02_kem={} http_matrix=200/304/400/403/405/423+rotate logged_events={}",
        kem1,
        kem2,
        logs.snapshot(500).len()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_zero_arg_dispatch_and_bin_root_resolution() {
        let empty: Vec<String> = Vec::new();
        assert_eq!(dispatch_cli_args(&empty), ("gui", &[][..]));

        let explicit = vec!["serve".to_string(), "--entry".to_string()];
        assert_eq!(dispatch_cli_args(&explicit), ("serve", &explicit[1..]));

        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_cli_root_{uniq}"));
        let bin_dir = ws.join("bin");
        let sys32_like = std::env::var_os("SystemRoot")
            .map(|sr| PathBuf::from(sr).join("System32"))
            .unwrap_or_else(|| PathBuf::from("System32"));
        fs::create_dir_all(ws.join("_assets")).unwrap();
        fs::create_dir_all(&bin_dir).unwrap();
        fs::write(ws.join("_assets/tkg.css"), "body{}").unwrap();

        let resolved = find_workspace_from(Some(&bin_dir), Some(&bin_dir.join("briskli.exe")));
        assert_eq!(resolved, ws);

        // Explorer 0-arg launch simulation: cwd = System32, exe = <ws>/bin/briskli.exe
        let resolved_sys32 =
            find_workspace_from(Some(&sys32_like), Some(&bin_dir.join("briskli.exe")));
        assert_eq!(resolved_sys32, ws);

        // Verbatim \\?\ prefix on exe and cwd must be stripped cleanly
        let verbatim_exe = PathBuf::from(format!(r"\\?\{}", bin_dir.join("briskli.exe").display()));
        let verbatim_cwd = PathBuf::from(format!(r"\\?\{}", sys32_like.display()));
        let resolved_verbatim = find_workspace_from(Some(&verbatim_cwd), Some(&verbatim_exe));
        assert_eq!(resolved_verbatim, strip_verbatim_prefix(&ws));

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn verbatim_prefix_stripping_and_relative_normalization() {
        let drive_style = PathBuf::from(r"\\?\Z:\workspace\sub\doc.html");
        assert_eq!(
            strip_verbatim_prefix(&drive_style),
            PathBuf::from(r"Z:\workspace\sub\doc.html")
        );

        let unc_style = PathBuf::from(r"\\?\UNC\fileserver\share\doc.html");
        assert_eq!(
            strip_verbatim_prefix(&unc_style),
            PathBuf::from(r"\\fileserver\share\doc.html")
        );

        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_rel_norm_{uniq}"));
        let sub = ws.join("boilerplates");
        fs::create_dir_all(&sub).unwrap();
        let doc = sub.join("page.html");
        fs::write(&doc, "<!DOCTYPE html>").unwrap();

        let verbatim_ws = PathBuf::from(format!(r"\\?\{}", ws.display()));
        let canon_doc = fs::canonicalize(&doc).unwrap();
        assert_eq!(
            normalize_rel_under_root(&ws, &canon_doc),
            "boilerplates/page.html"
        );
        assert_eq!(
            normalize_rel_under_root(&verbatim_ws, &doc),
            "boilerplates/page.html"
        );

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn crash_diagnostic_jsonl_writes_and_falls_back_when_unwritable() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("briskli_diag_test_{uniq}"));
        let ws = base.join("ws");
        fs::create_dir_all(&ws).unwrap();
        let fallback = base.join("fallback_crash_diagnostics.jsonl");

        let written_primary = write_crash_diagnostic_to(
            &ws,
            &fallback,
            "startup_error",
            "gui",
            Some("src/main.rs:150:5".to_string()),
            "simulated startup failure",
        );
        let expected_primary = ws.join(".briskli").join("crash_diagnostics.jsonl");
        assert_eq!(written_primary, expected_primary);
        let primary_content = fs::read_to_string(&expected_primary).unwrap();
        let parsed: serde_json::Value =
            serde_json::from_str(primary_content.lines().next().unwrap()).unwrap();
        assert_eq!(parsed["kind"], "startup_error");
        assert_eq!(parsed["command"], "gui");
        assert_eq!(parsed["message"], "simulated startup failure");
        assert!(parsed["ts_utc"].as_str().unwrap_or("").ends_with('Z'));

        // Make workspace_root/.briskli blocked by creating a regular file named ".briskli"
        let blocked_ws = base.join("blocked_ws");
        fs::create_dir_all(&blocked_ws).unwrap();
        fs::write(blocked_ws.join(".briskli"), b"not_a_dir").unwrap();

        let written_fallback = write_crash_diagnostic_to(
            &blocked_ws,
            &fallback,
            "panic",
            "runtime",
            None,
            "simulated panic fallback",
        );
        assert_eq!(written_fallback, fallback);
        let fallback_content = fs::read_to_string(&fallback).unwrap();
        let parsed_fb: serde_json::Value =
            serde_json::from_str(fallback_content.lines().next().unwrap()).unwrap();
        assert_eq!(parsed_fb["kind"], "panic");
        assert_eq!(parsed_fb["message"], "simulated panic fallback");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn cli_numeric_validation_and_loopback_fetch_url_parsing() {
        let bad_port = vec!["--port".to_string(), "abc".to_string()];
        assert!(parse_flag_num::<u16>(&bad_port, "--port").is_err());

        let ok_port = vec!["--port".to_string(), "8443".to_string()];
        assert_eq!(parse_flag_num::<u16>(&ok_port, "--port").unwrap(), Some(8443));

        let (p1, path1, h1) = parse_loopback_fetch_url("https://127.0.0.1:49152/hero.html?a=1").unwrap();
        assert_eq!(p1, 49152);
        assert_eq!(path1, "/hero.html?a=1");
        assert_eq!(h1, None);

        let (p2, path2, h2) = parse_loopback_fetch_url("https://localhost:49152/index.html").unwrap();
        assert_eq!(p2, 49152);
        assert_eq!(path2, "/index.html");
        assert_eq!(h2.as_deref(), Some("localhost:49152"));

        assert!(parse_loopback_fetch_url("https://example.com:443/").is_err());
    }
}
