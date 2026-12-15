use std::borrow::Cow;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::http::{Response, StatusCode};
use wry::{WebContext, WebViewBuilder};

use crate::fleet::{copy_to_clipboard, TabFleetManager};
use crate::telemetry::log_stream::{html_escape, LogInput};
use crate::ui::ssr_render::{render_workbench_ssr, RenderOptions, WORKBENCH_CSS};
use crate::vault::git_vault::{safe_resolve_relative, scan_git_vault, VaultIndex};
use crate::vault::sanitizer::sanitize_preview_fragment;

const COLLAPSED_WIDTH: f64 = 960.0;
const COLLAPSED_HEIGHT: f64 = 68.0;
const EXPANDED_WIDTH: f64 = 980.0;
const EXPANDED_HEIGHT: f64 = 600.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GuiUserEvent {
    SetExpanded(bool),
    RefreshPillbar { force: bool },
    SelfTestNav(&'static str),
    AutoExit,
}

struct GuiState {
    active_tab: u8,
    visible_tabs: u8,
    idle_ttl_secs: u64,
    light_theme: bool,
    static_dir_mode: bool,
    expanded: bool,
    selected_entry: Option<String>,
    banner: String,
    vault: VaultIndex,
    loading_tabs: [bool; 8],
}

fn compute_fleet_digest(fleet: &TabFleetManager) -> u64 {
    let mut h = DefaultHasher::new();
    for s in fleet.list_summaries() {
        s.tab_id.hash(&mut h);
        s.is_live.hash(&mut h);
        s.activity_badge.hash(&mut h);
        if let Some(st) = s.state {
            st.proxy_port.hash(&mut h);
            st.last_status.hash(&mut h);
            st.last_error.hash(&mut h);
            st.last_node_idx.hash(&mut h);
            st.total_nodes.hash(&mut h);
            st.total_repairs.hash(&mut h);
            st.total_rotations.hash(&mut h);
            st.last_title.hash(&mut h);
            st.deadman_active.hash(&mut h);
            st.deadman_code.hash(&mut h);
            st.deadman_cycles.hash(&mut h);
        }
    }
    h.finish()
}

/// Returns the platform-native custom-protocol URL for `WebView::load_url`.
/// On Windows, wry 0.54.2 `with_url` rewrites `briskli://` to `http://briskli.`,
/// whereas `WebView::load_url` passes the string straight to `ICoreWebView2::Navigate`.
fn webview_custom_url(path: &str) -> String {
    let norm = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    if cfg!(target_os = "windows") {
        format!("http://briskli.localhost{norm}")
    } else {
        format!("briskli://localhost{norm}")
    }
}

fn build_response(
    status: StatusCode,
    content_type: &str,
    body: Vec<u8>,
) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Cow::Owned(body))
        .unwrap()
}

fn record_gui_nav(fleet: &TabFleetManager, tab_id: u8, uri: &str, status: u16, bytes: usize, msg: &str) {
    fleet.logs().record(LogInput {
        tab_id: if (1..=7).contains(&tab_id) { tab_id } else { 1 },
        category: "GUI_NAV",
        suite: "GUI-LOCALHOST",
        kem_group: "LOCAL-IPC",
        method: "GET",
        uri,
        status,
        bytes,
        duration_us: 0,
        etag: "",
        page_title: "",
        magnet_xt: "",
        message: msg,
    });
}

fn fallback_ai_risk_policy_html() -> &'static str {
    r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; script-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex, nofollow">
  <title>AI Risk Assessment Policy v1.1</title>
  <link rel="stylesheet" href="/_assets/tkg.css">
</head>
<body>
  <p><a href="/logs">[&larr; Back to Log Stream]</a> | <a href="/pillbar">[Pillbar Workbench]</a></p>
  <h1>AI Risk Assessment Policy v1.1 (Fallback Custody Copy)</h1>
  <p>Global Directive: Never upload PII, participant data, proprietary IP, or unpublished research to public platforms.</p>
  <ul>
    <li id="tier-1"><strong>Tier 1 (Low Risk):</strong> Permitted assistive use (polishing, formatting, deduplication).</li>
    <li id="tier-2"><strong>Tier 2 (Medium Risk):</strong> Evaluative/code generation permitted with human oversight, disclosure, and 5-year audit trail.</li>
    <li id="tier-3"><strong>Tier 3 (High Risk):</strong> Opaque or unaccountable AI use is not permitted.</li>
    <li id="tier-4"><strong>Tier 4 (Critical Risk):</strong> Fabrication, falsification, or confidentiality breach is misconduct.</li>
  </ul>
</body>
</html>"##
}

pub fn run_desktop_gui(workspace_root: &Path, fleet: Arc<TabFleetManager>) -> Result<(), String> {
    let vault = scan_git_vault(workspace_root)?;
    let init_banner = if vault.html_files.is_empty() {
        format!(
            "No HTML nodes found under {}. Launch with --root <workspace> or select an entry.",
            workspace_root.display()
        )
    } else {
        "Click any file or Tab to arm its 127.0.0.1 Hybrid-PQC TLS 1.3 ReverseProxy.".to_string()
    };
    let gui_state = Arc::new(Mutex::new(GuiState {
        active_tab: 1,
        visible_tabs: 1,
        idle_ttl_secs: 1800,
        light_theme: false,
        static_dir_mode: false,
        expanded: false,
        selected_entry: None,
        banner: init_banner,
        vault,
        loading_tabs: [false; 8],
    }));

    let event_loop = EventLoopBuilder::<GuiUserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let (pos_x, pos_y) = if let Some(mon) = event_loop.primary_monitor() {
        let scale = mon.scale_factor().max(1.0);
        let mpos = mon.position();
        let msize = mon.size();
        let lx = (mpos.x as f64 / scale) + ((msize.width as f64 / scale - COLLAPSED_WIDTH).max(40.0) / 2.0);
        let ly = (mpos.y as f64 / scale) + 24.0;
        (lx, ly)
    } else {
        (40.0, 40.0)
    };

    let window = WindowBuilder::new()
        .with_title("Briskli 2.0 // Pillbar Workbench")
        .with_always_on_top(true)
        .with_inner_size(LogicalSize::new(COLLAPSED_WIDTH, COLLAPSED_HEIGHT))
        .with_min_inner_size(LogicalSize::new(480.0, 56.0))
        .with_position(LogicalPosition::new(pos_x, pos_y))
        .build(&event_loop)
        .map_err(|e| format!("Build tao window: {e}"))?;

    let wv_data_dir = std::env::temp_dir().join(format!("briskli_wv2_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&wv_data_dir);
    let mut web_ctx = WebContext::new(Some(wv_data_dir.clone()));

    let fleet_proto = Arc::clone(&fleet);
    let state_proto = Arc::clone(&gui_state);
    let root_proto = workspace_root.to_path_buf();
    let proxy_proto = proxy.clone();

    let webview = WebViewBuilder::new_with_web_context(&mut web_ctx)
        .with_devtools(false)
        .with_javascript_disabled()
        .with_background_color((10, 14, 23, 255))
        .with_custom_protocol("briskli".into(), move |_id, req| {
            let uri = req.uri().path();
            let full_uri = req.uri().path_and_query().map(|pq| pq.as_str()).unwrap_or(uri);

            if uri == "/favicon.ico" {
                return build_response(StatusCode::NO_CONTENT, "text/plain; charset=utf-8", Vec::new());
            }

            if uri == "/styles/ui_workbench.css" {
                let bytes = WORKBENCH_CSS.as_bytes().to_vec();
                record_gui_nav(&fleet_proto, 1, full_uri, 200, bytes.len(), "Served workbench CSS");
                return build_response(StatusCode::OK, "text/css; charset=utf-8", bytes);
            }

            if uri == "/_assets/tkg.css" {
                let css = std::fs::read(root_proto.join("_assets").join("tkg.css")).unwrap_or_default();
                record_gui_nav(&fleet_proto, 1, full_uri, 200, css.len(), "Served TKG asset CSS");
                return build_response(StatusCode::OK, "text/css; charset=utf-8", css);
            }

            if uri == "/_assets/ai_risk_policy.html" {
                let bytes = std::fs::read(root_proto.join("_assets").join("ai_risk_policy.html"))
                    .unwrap_or_else(|_| fallback_ai_risk_policy_html().as_bytes().to_vec());
                record_gui_nav(&fleet_proto, 1, full_uri, 200, bytes.len(), "Served AI Risk Policy HTML");
                return build_response(StatusCode::OK, "text/html; charset=utf-8", bytes);
            }

            if uri == "/logs" {
                let active_tab_id = state_proto.lock().map(|g| g.active_tab).unwrap_or(1);
                if let Ok(mut g) = state_proto.lock() {
                    g.expanded = true;
                }
                let _ = proxy_proto.send_event(GuiUserEvent::SetExpanded(true));
                let raw_html = fleet_proto.logs().render_tkg_log_html(None, "/_assets/tkg.css");
                let logs_url_info = fleet_proto
                    .list_summaries()
                    .into_iter()
                    .find(|s| s.tab_id == active_tab_id)
                    .and_then(|s| s.state)
                    .map(|st| format!(" | Live URL: <code>https://127.0.0.1:{}/__briskli/logs</code> <a href=\"/copy_logs_url?tab={}\">[Copy Logs URL]</a>", st.proxy_port, active_tab_id))
                    .unwrap_or_default();
                let html = raw_html.replacen(
                    "<a class=\"skip-link\" href=\"#main-content\">Skip to main content</a>",
                    &format!(
                        "<a class=\"skip-link\" href=\"#main-content\">Skip to main content</a>\n  <p><a href=\"/pillbar\">[&larr; Back to Pillbar Workbench]</a>{logs_url_info}</p>"
                    ),
                    1,
                );
                let bytes = html.into_bytes();
                record_gui_nav(&fleet_proto, 1, full_uri, 200, bytes.len(), "Served HTML log stream");
                return build_response(StatusCode::OK, "text/html; charset=utf-8", bytes);
            }

            let mut preview_err: Option<String> = None;
            if uri == "/preview" {
                let query = req.uri().query().unwrap_or("");
                if let Some(entry) = parse_query_str(query, "entry") {
                    let rel = url_decode(&entry);
                    match safe_resolve_relative(&root_proto, &rel).and_then(|abs| {
                        std::fs::read_to_string(&abs).map_err(|e| format!("Read {rel}: {e}"))
                    }) {
                        Ok(raw) => {
                            if let Ok(mut g) = state_proto.lock() {
                                g.expanded = true;
                            }
                            let _ = proxy_proto.send_event(GuiUserEvent::SetExpanded(true));
                            let (title, body_frag) = sanitize_preview_fragment(&raw, &rel);
                            let page = format!(
                                "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none';\"><meta name=\"referrer\" content=\"no-referrer\"><title>{}</title><link rel=\"stylesheet\" href=\"/styles/ui_workbench.css\"></head><body><div class=\"drawer-shell\"><a class=\"btn\" href=\"/pillbar\">Back to Drawer</a><div class=\"tkg-preview-scope\">{body_frag}</div></div></body></html>",
                                html_escape(&title)
                            );
                            let bytes = page.into_bytes();
                            record_gui_nav(&fleet_proto, 1, full_uri, 200, bytes.len(), "Served sanitized HTML preview");
                            return build_response(StatusCode::OK, "text/html; charset=utf-8", bytes);
                        }
                        Err(e) => {
                            preview_err = Some(format!("Preview blocked/failed for {rel}: {e}"));
                        }
                    }
                } else {
                    preview_err = Some("Missing entry parameter for /preview".to_string());
                }
            }

            let is_known_ssr_route = matches!(
                uri,
                "/" | "/pillbar"
                    | "/toggle"
                    | "/collapse"
                    | "/select"
                    | "/add_tab"
                    | "/ttl"
                    | "/theme"
                    | "/load"
                    | "/copy_prompt"
                    | "/copy_error"
                    | "/copy_logs_url"
                    | "/deadman"
                    | "/close"
                    | "/close_all"
                    | "/pastarafian"
                    | "/donate"
                    | "/preview"
            );
            if !is_known_ssr_route {
                let body = b"Not Found".to_vec();
                record_gui_nav(&fleet_proto, 1, full_uri, 404, body.len(), "Unknown GUI route");
                return build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", body);
            }

            let query = req.uri().query().unwrap_or("");
            if let Ok(mut g) = state_proto.lock() {
                if let Some(err_msg) = preview_err {
                    g.banner = err_msg;
                    g.expanded = true;
                } else if uri == "/toggle" {
                    g.expanded = !g.expanded;
                } else if uri == "/collapse" {
                    g.expanded = false;
                } else if uri == "/select" {
                    if let Some(t) = parse_query_u8(query, "tab") {
                        if (1..=7).contains(&t) {
                            g.active_tab = t;
                            if t > g.visible_tabs {
                                g.visible_tabs = t;
                            }
                            g.expanded = true;
                        }
                    }
                } else if uri == "/add_tab" {
                    if g.visible_tabs < 7 {
                        g.visible_tabs += 1;
                    }
                    g.active_tab = g.visible_tabs;
                    g.expanded = true;
                    g.banner = format!("Opened Tab {} group (isolated 127.0.0.1 server slot)", g.active_tab);
                } else if uri == "/ttl" {
                    if let Some(secs) = parse_query_str(query, "secs").and_then(|v| v.parse::<u64>().ok()) {
                        g.idle_ttl_secs = secs;
                        fleet_proto.set_tab_idle_ttl(g.active_tab, secs);
                        g.banner = if secs == 0 {
                            format!("Set Tab {} Idle Auto-Close TTL to Off", g.active_tab)
                        } else {
                            format!("Set Tab {} Idle Auto-Close TTL to {}m", g.active_tab, secs / 60)
                        };
                    }
                    g.expanded = true;
                } else if uri == "/theme" {
                    g.light_theme = !g.light_theme;
                    g.expanded = true;
                    g.banner = if g.light_theme {
                        "Switched workbench chrome to AAA Light mode (.tkg-preview-scope stays pure white)".to_string()
                    } else {
                        "Switched workbench chrome to AAA Dark mode (.tkg-preview-scope stays pure white)".to_string()
                    };
                } else if uri == "/load" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    if !(1..=7).contains(&t) {
                        g.banner = format!("Invalid tab {t}; expected 1..=7");
                    } else if let Some(entry) = parse_query_str(query, "entry") {
                        let decoded = url_decode(&entry);
                        let static_dir_req = parse_query_str(query, "static_dir")
                            .map(|v| v == "1" || v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("on"))
                            .unwrap_or(false);
                        g.active_tab = t;
                        g.static_dir_mode = static_dir_req;
                        if t > g.visible_tabs {
                            g.visible_tabs = t;
                        }
                        g.selected_entry = Some(decoded.clone());
                        g.expanded = true;

                        if g.loading_tabs[t as usize] {
                            g.banner = format!(
                                "Tab {t} is already arming in background; please wait..."
                            );
                        } else {
                            g.loading_tabs[t as usize] = true;
                            let mode_lbl = if static_dir_req { "static-dir" } else { "DAG" };
                            g.banner = format!(
                                "Arming Tab {t} ({decoded}, {mode_lbl}) on 127.0.0.1 in background..."
                            );
                            let fleet_bg = Arc::clone(&fleet_proto);
                            let state_bg = Arc::clone(&state_proto);
                            let proxy_bg = proxy_proto.clone();
                            let decoded_bg = decoded;
                            let idle_ttl = g.idle_ttl_secs;
                            std::thread::spawn(move || {
                                let res = if static_dir_req {
                                    fleet_bg.open_static_dir_tab(t, Some(&decoded_bg), 0, idle_ttl, 0)
                                } else {
                                    fleet_bg.open_tab(t, &decoded_bg, 0, idle_ttl)
                                };
                                if let Ok(mut guard) = state_bg.lock() {
                                    guard.loading_tabs[t as usize] = false;
                                    match res {
                                        Ok(st) => {
                                            if let Some(prompt) = fleet_bg.prompt_for_tab(t) {
                                                let _ = copy_to_clipboard(&prompt);
                                            }
                                            guard.banner = format!(
                                                "Armed Tab {} ({}) on https://127.0.0.1:{} (copied pinned prompt)",
                                                t, mode_lbl, st.proxy_port
                                            );
                                        }
                                        Err(e) => {
                                            guard.banner = format!("Load failed on Tab {t}: {e}");
                                        }
                                    }
                                }
                                let _ = proxy_bg.send_event(GuiUserEvent::RefreshPillbar { force: true });
                            });
                        }
                    }
                } else if uri == "/copy_prompt" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    if let Some(prompt) = fleet_proto.prompt_for_tab(t) {
                        let _ = copy_to_clipboard(&prompt);
                        g.banner = format!("Copied pinned HTTPS prompt for Tab {t}");
                    } else {
                        g.banner = format!("Tab {t} is not armed yet");
                    }
                } else if uri == "/copy_logs_url" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    if let Some(st) = fleet_proto
                        .list_summaries()
                        .into_iter()
                        .find(|s| s.tab_id == t)
                        .and_then(|s| s.state)
                    {
                        let url = format!("https://127.0.0.1:{}/__briskli/logs", st.proxy_port);
                        let _ = copy_to_clipboard(&url);
                        g.banner = format!("Copied Logs URL for Tab {t}: {url}");
                    } else {
                        g.banner = format!("Tab {t} is not armed yet");
                    }
                } else if uri == "/copy_error" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    if let Some(err) = fleet_proto.acknowledge_error_for_tab(t) {
                        let _ = copy_to_clipboard(&err);
                        g.banner = format!("Copied diagnostic & acknowledged soft error: {err}");
                    } else {
                        g.banner = format!("No error recorded on Tab {t}");
                    }
                } else if uri == "/deadman" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    match fleet_proto.arm_deadman_tab(t) {
                        Ok(code) => {
                            g.banner = format!("Deadman Switch armed on Tab {t}: type '{code} yes' or click No");
                        }
                        Err(e) => {
                            g.banner = format!("Hold Gate failed on Tab {t}: {e}");
                        }
                    }
                    g.expanded = true;
                } else if uri == "/close" {
                    let t = parse_query_u8(query, "tab").unwrap_or(g.active_tab);
                    fleet_proto.close_tab(t);
                    g.loading_tabs[if (1..=7).contains(&t) { t as usize } else { 0 }] = false;
                    g.banner = format!("Closed Tab {t} cleanly & restored write bits");
                } else if uri == "/close_all" {
                    fleet_proto.close_all();
                    g.loading_tabs = [false; 8];
                    g.banner = "Closed all Tabs cleanly".to_string();
                } else if uri == "/pastarafian" {
                    let _ = copy_to_clipboard("https://pastarafian.org");
                    g.expanded = true;
                    g.banner = "Pastarafian Open Source: https://pastarafian.org (copied URL to clipboard -- open in browser)".to_string();
                } else if uri == "/donate" {
                    let _ = copy_to_clipboard("https://pastarafian.org/#donate");
                    g.expanded = true;
                    g.banner = "Support Pastarafian (MIT Open Source): https://pastarafian.org/#donate | https://github.com/sponsors/pastarafian (donation URL copied to clipboard)".to_string();
                }

                let active_tab = g.active_tab;
                let expanded_now = g.expanded;
                let opts = RenderOptions {
                    visible_tabs: g.visible_tabs,
                    idle_ttl_secs: g.idle_ttl_secs,
                    light_theme: g.light_theme,
                    static_dir_mode: g.static_dir_mode,
                };
                let body = render_workbench_ssr(
                    &fleet_proto,
                    &g.vault,
                    g.active_tab,
                    g.selected_entry.as_deref(),
                    g.expanded,
                    &g.banner,
                    &g.loading_tabs,
                    opts,
                );
                drop(g);

                let _ = proxy_proto.send_event(GuiUserEvent::SetExpanded(expanded_now));
                let bytes = body.into_bytes();
                record_gui_nav(
                    &fleet_proto,
                    active_tab,
                    full_uri,
                    200,
                    bytes.len(),
                    "Served SSR Pillbar Workbench",
                );
                return build_response(StatusCode::OK, "text/html; charset=utf-8", bytes);
            }

            build_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "text/plain; charset=utf-8",
                b"State lock error".to_vec(),
            )
        })
        .with_url("briskli://localhost/pillbar")
        .build(&window)
        .map_err(|e| format!("Build wry webview: {e}"))?;

    if let Ok(ms_str) = std::env::var("BRISKLI_GUI_AUTOCLOSE_MS") {
        if let Ok(ms) = ms_str.trim().parse::<u64>() {
            if ms > 0 {
                let selftest = std::env::var("BRISKLI_GUI_SELFTEST")
                    .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                    .unwrap_or(false);
                let auto_proxy = proxy.clone();
                std::thread::spawn(move || {
                    if selftest {
                        let first_wait = (ms / 3).max(400).min(ms);
                        std::thread::sleep(std::time::Duration::from_millis(first_wait));
                        let _ = auto_proxy.send_event(GuiUserEvent::SelfTestNav("/toggle"));
                        let rem = ms.saturating_sub(first_wait);
                        if rem > 0 {
                            std::thread::sleep(std::time::Duration::from_millis(rem));
                        }
                    } else {
                        std::thread::sleep(std::time::Duration::from_millis(ms));
                    }
                    let _ = auto_proxy.send_event(GuiUserEvent::AutoExit);
                });
            }
        }
    }

    let gui_alive = Arc::new(AtomicBool::new(true));
    {
        let alive_watch = Arc::clone(&gui_alive);
        let fleet_watch = Arc::clone(&fleet);
        let proxy_watch = proxy.clone();
        let _ = std::thread::Builder::new()
            .name("briskli-gui-refresh".to_string())
            .spawn(move || {
                let mut prev = compute_fleet_digest(&fleet_watch);
                while alive_watch.load(Ordering::Acquire) {
                    std::thread::sleep(std::time::Duration::from_millis(1000));
                    if !alive_watch.load(Ordering::Acquire) {
                        break;
                    }
                    fleet_watch.sweep_expired_tabs();
                    let next = compute_fleet_digest(&fleet_watch);
                    if next != prev {
                        prev = next;
                        let _ = proxy_watch.send_event(GuiUserEvent::RefreshPillbar { force: false });
                    }
                }
            });
    }

    let mut webview_opt = Some(webview);
    let mut web_ctx_opt = Some(web_ctx);
    let mut last_expanded: Option<bool> = Some(false);

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(GuiUserEvent::SetExpanded(exp)) => {
                if last_expanded != Some(exp) {
                    last_expanded = Some(exp);
                    let sz = if exp {
                        LogicalSize::new(EXPANDED_WIDTH, EXPANDED_HEIGHT)
                    } else {
                        LogicalSize::new(COLLAPSED_WIDTH, COLLAPSED_HEIGHT)
                    };
                    window.set_inner_size(sz);
                }
            }
            Event::UserEvent(GuiUserEvent::RefreshPillbar { force }) => {
                if let Some(ref wv) = webview_opt {
                    let cur = wv.url().unwrap_or_default();
                    let drawer_active = gui_state.lock().map(|g| g.expanded).unwrap_or(false);
                    let skip_for_drawer = !force && drawer_active;
                    if !skip_for_drawer && !cur.contains("/logs") && !cur.contains("/preview") {
                        let _ = wv.load_url(&webview_custom_url("/pillbar"));
                    }
                }
            }
            Event::UserEvent(GuiUserEvent::SelfTestNav(path)) => {
                if let Some(ref wv) = webview_opt {
                    let _ = wv.load_url(&webview_custom_url(path));
                }
            }
            Event::UserEvent(GuiUserEvent::AutoExit) => {
                gui_alive.store(false, Ordering::Release);
                fleet.close_all();
                drop(webview_opt.take());
                drop(web_ctx_opt.take());
                let _ = std::fs::remove_dir_all(&wv_data_dir);
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                // wry's parent_subclass_proc updates ICoreWebView2Controller bounds on WM_SIZE
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                gui_alive.store(false, Ordering::Release);
                fleet.close_all();
                drop(webview_opt.take());
                drop(web_ctx_opt.take());
                let _ = std::fs::remove_dir_all(&wv_data_dir);
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}

fn parse_query_str(q: &str, key: &str) -> Option<String> {
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn parse_query_u8(q: &str, key: &str) -> Option<u8> {
    parse_query_str(q, key)?.parse::<u8>().ok()
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (from_hex(bytes[i + 1]), from_hex(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_protocol_url_and_response_headers_match_webview2() {
        let pill_url = webview_custom_url("/pillbar");
        if cfg!(target_os = "windows") {
            assert_eq!(pill_url, "http://briskli.localhost/pillbar");
        } else {
            assert_eq!(pill_url, "briskli://localhost/pillbar");
        }

        let resp = build_response(StatusCode::OK, "text/css; charset=utf-8", b"body{}".to_vec());
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("Cache-Control").and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert_eq!(
            resp.headers().get("Content-Type").and_then(|v| v.to_str().ok()),
            Some("text/css; charset=utf-8")
        );
        assert_eq!(
            resp.headers().get("X-Content-Type-Options").and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        assert_eq!(parse_query_u8("tab=3&entry=foo", "tab"), Some(3));
        assert_eq!(url_decode("boilerplates%2F03_bugfix%20test.html"), "boilerplates/03_bugfix test.html");
    }
}
