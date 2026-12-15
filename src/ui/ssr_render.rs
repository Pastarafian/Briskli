use crate::fleet::TabFleetManager;
use crate::telemetry::log_stream::html_escape;
use crate::vault::git_vault::VaultIndex;

pub const WORKBENCH_CSS: &str = concat!(
    include_str!("../../ui/styles/01_tokens.css"),
    "\n",
    include_str!("../../ui/styles/02_pillbar_tabs.css"),
    "\n",
    include_str!("../../ui/styles/03_drawer_tree.css"),
    "\n",
    include_str!("../../ui/styles/04_preview_stream.css")
);

#[derive(Debug, Clone, Copy)]
pub struct RenderOptions {
    pub visible_tabs: u8,
    pub idle_ttl_secs: u64,
    pub light_theme: bool,
    pub static_dir_mode: bool,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            visible_tabs: 7,
            idle_ttl_secs: 1800,
            light_theme: false,
            static_dir_mode: false,
        }
    }
}

#[allow(dead_code)]
pub fn render_pillbar_and_drawer(
    fleet: &TabFleetManager,
    vault: &VaultIndex,
    active_tab: u8,
    selected_entry: Option<&str>,
    expanded: bool,
    status_banner: &str,
) -> String {
    let no_loading = [false; 8];
    render_pillbar_and_drawer_with_loading(
        fleet,
        vault,
        active_tab,
        selected_entry,
        expanded,
        status_banner,
        &no_loading,
    )
}

#[allow(dead_code)]
pub fn render_pillbar_and_drawer_with_loading(
    fleet: &TabFleetManager,
    vault: &VaultIndex,
    active_tab: u8,
    selected_entry: Option<&str>,
    expanded: bool,
    status_banner: &str,
    loading_tabs: &[bool; 8],
) -> String {
    render_workbench_ssr(
        fleet,
        vault,
        active_tab,
        selected_entry,
        expanded,
        status_banner,
        loading_tabs,
        RenderOptions::default(),
    )
}

pub fn render_workbench_ssr(
    fleet: &TabFleetManager,
    vault: &VaultIndex,
    active_tab: u8,
    selected_entry: Option<&str>,
    expanded: bool,
    status_banner: &str,
    loading_tabs: &[bool; 8],
    opts: RenderOptions,
) -> String {
    let summaries = fleet.list_summaries();
    let mut max_visible = opts.visible_tabs.clamp(1, 7).max(active_tab.clamp(1, 7));
    for s in &summaries {
        let is_loading = loading_tabs.get(s.tab_id as usize).copied().unwrap_or(false);
        if (s.is_live || is_loading) && s.tab_id > max_visible {
            max_visible = s.tab_id;
        }
    }

    let mut tabs_html = String::new();
    for s in summaries.iter().filter(|s| s.tab_id <= max_visible) {
        let is_loading = loading_tabs.get(s.tab_id as usize).copied().unwrap_or(false);
        let act_cls = if is_loading {
            "act-flash-active"
        } else {
            match s.activity_badge {
                "ind-active" => "act-flash-active",
                "ind-error" => "act-flash-error",
                "ind-warn" => "act-yellow",
                "ind-off" => "act-red",
                _ => {
                    if s.state.as_ref().map(|st| st.total_repairs > 0).unwrap_or(false) {
                        "act-yellow"
                    } else {
                        "act-green"
                    }
                }
            }
        };
        let label = if is_loading {
            format!("{}: {} [ARMING...]", s.tab_id, s.tab_color)
        } else if let Some(ref st) = s.state {
            if let Some(err) = st.last_error {
                format!("{}: ERR #{}", s.tab_id, err)
            } else if st.deadman_active {
                let code = st.deadman_code.as_deref().unwrap_or("HOLD");
                format!("{}: HOLD [{}]", s.tab_id, code)
            } else {
                format!("{}: [{}/{}] {}", s.tab_id, st.last_node_idx, st.total_nodes, st.last_title)
            }
        } else {
            format!("{}: {} [OFF]", s.tab_id, s.tab_color)
        };
        let cur_cls = if s.tab_id == active_tab {
            " pill-tab-current"
        } else {
            ""
        };
        let aria_cur = if s.tab_id == active_tab {
            " aria-current=\"page\""
        } else {
            ""
        };
        let href = if s
            .state
            .as_ref()
            .and_then(|st| st.last_error)
            .is_some()
        {
            format!("/copy_error?tab={}", s.tab_id)
        } else {
            format!("/select?tab={}", s.tab_id)
        };
        tabs_html.push_str(&format!(
            "<a class=\"pill-tab tab-{}{}\" href=\"{}\"{}><span class=\"pill-tab-label {}\">{}</span></a>\n",
            s.tab_id,
            cur_cls,
            href,
            aria_cur,
            act_cls,
            html_escape(&label)
        ));
    }

    let add_tab_btn = if max_visible < 7 {
        "<a class=\"btn\" href=\"/add_tab\">+ Tab</a>"
    } else {
        ""
    };

    let mut drawer_html = String::new();
    if expanded {
        let active_summary = summaries.iter().find(|s| s.tab_id == active_tab);
        let active_loading = loading_tabs.get(active_tab as usize).copied().unwrap_or(false);
        let mut tree_rows = String::new();
        for ent in &vault.html_files {
            let is_sel = selected_entry == Some(ent.rel_path.as_str())
                || active_summary
                    .map(|a| a.entry_rel == ent.rel_path)
                    .unwrap_or(false);
            let row_cls = if is_sel { "tree-row tree-row-selected" } else { "tree-row" };
            let prefix = if is_sel { "&gt; " } else { "" };
            let (ind_cls, ind_sym, status_lbl, has_err) = if is_sel {
                if active_loading {
                    ("act-flash-active", "■", "ARMING...".to_string(), false)
                } else if let Some(a) = active_summary {
                    if let Some(ref st) = a.state {
                        if let Some(err) = st.last_error {
                            ("act-flash-error", "◆", format!("ERROR #{err}"), true)
                        } else if st.deadman_active {
                            let code = st.deadman_code.as_deref().unwrap_or("HOLD");
                            ("act-yellow", "●", format!("DEADMAN [{code}]"), false)
                        } else if a.activity_badge == "ind-active" {
                            ("act-flash-active", "■", format!("200 [{}/{}]", st.last_node_idx, st.total_nodes), false)
                        } else if st.total_repairs > 0 {
                            ("act-yellow", "●", format!("200 [{}/{}] REPAIRED", st.last_node_idx, st.total_nodes), false)
                        } else {
                            ("act-green", "●", format!("200 [{}/{}] IDLE", st.last_node_idx, st.total_nodes), false)
                        }
                    } else {
                        ("act-red", "▲", "OFF".to_string(), false)
                    }
                } else {
                    ("act-red", "▲", "OFF".to_string(), false)
                }
            } else {
                ("act-green", "●", "INDEXED".to_string(), false)
            };

            let ind_html = if has_err {
                format!(
                    "<a class=\"row-indicator {ind_cls}\" href=\"/copy_error?tab={active_tab}\">{status_lbl} {ind_sym}</a>"
                )
            } else {
                format!("<span class=\"row-indicator {ind_cls}\">{status_lbl} {ind_sym}</span>")
            };

            tree_rows.push_str(&format!(
                "<div class=\"{row_cls}\"><span><a class=\"act-green\" href=\"/load?tab={active_tab}&amp;entry={url_rel}\">{prefix}{rel}</a> <a class=\"btn\" href=\"/preview?entry={url_rel}\">Preview</a></span>{ind_html}</div>\n",
                url_rel = url_encode(&ent.rel_path),
                rel = html_escape(&ent.rel_path),
            ));

            if is_sel {
                if let Some(st) = active_summary.and_then(|a| a.state.as_ref()) {
                    if st.deadman_active {
                        let code = st.deadman_code.as_deref().unwrap_or("HOLD");
                        tree_rows.push_str(&format!(
                            "<div class=\"last-subrow\">+- Deadman Hold: https://127.0.0.1:{}/__briskli/deadman/{} (Type {} + yes or click No | Cycles: {})</div>\n",
                            st.proxy_port,
                            html_escape(code),
                            html_escape(code),
                            st.deadman_cycles
                        ));
                    } else {
                        tree_rows.push_str(&format!(
                            "<div class=\"last-subrow\">+- Last Accessed [{}/{}]: \"{}\" (HTTPS 127.0.0.1:{} | Repairs: {} | Rotations: {})</div>\n",
                            st.last_node_idx,
                            st.total_nodes,
                            html_escape(&st.last_title),
                            st.proxy_port,
                            st.total_repairs,
                            st.total_rotations
                        ));
                    }
                }
            }
        }

        let ttl_30 = if opts.idle_ttl_secs == 1800 { "btn btn-active" } else { "btn" };
        let ttl_60 = if opts.idle_ttl_secs == 3600 { "btn btn-active" } else { "btn" };
        let ttl_0 = if opts.idle_ttl_secs == 0 { "btn btn-active" } else { "btn" };
        let theme_lbl = if opts.light_theme { "Dark Chrome" } else { "Light Chrome" };

        let events = fleet.logs().snapshot(40);
        let mut logs_html = String::new();
        for ev in events.iter().rev() {
            let lcls = if ev.status >= 400 || ev.category == "BREACH_ALERT" {
                "act-flash-error"
            } else if ev.category == "AUTO_REPAIR" || ev.status == 200 {
                "act-green"
            } else {
                "act-flash-active"
            };
            logs_html.push_str(&format!(
                "<div class=\"{lcls}\">{}</div>\n",
                html_escape(&ev.format_stream_line())
            ));
        }

        let mut entry_options = String::new();
        let active_sel = selected_entry.or_else(|| {
            active_summary
                .filter(|a| !a.entry_rel.is_empty())
                .map(|a| a.entry_rel.as_str())
        });
        for ent in &vault.html_files {
            let sel_attr = if active_sel == Some(ent.rel_path.as_str()) {
                " selected"
            } else {
                ""
            };
            entry_options.push_str(&format!(
                "<option value=\"{}\"{}>{}</option>",
                html_escape(&ent.rel_path),
                sel_attr,
                html_escape(&ent.rel_path)
            ));
        }
        if entry_options.is_empty() {
            entry_options.push_str("<option value=\"README.html\">README.html</option>");
        }
        let static_checked = if opts.static_dir_mode { " checked" } else { "" };
        let active_logs_url = active_summary
            .and_then(|a| a.state.as_ref())
            .map(|st| format!("https://127.0.0.1:{}/__briskli/logs", st.proxy_port));
        let logs_url_badge = if let Some(ref u) = active_logs_url {
            format!(
                "<span><code>{}</code> <a class=\"btn\" href=\"/copy_logs_url?tab={active_tab}\">Copy Logs URL</a></span>",
                html_escape(u)
            )
        } else {
            format!(
                "<a class=\"btn\" href=\"/copy_logs_url?tab={active_tab}\">Copy Logs URL</a>"
            )
        };

        drawer_html = format!(
            r##"<div class="drawer-shell tab-{active_tab}">
  <div class="drawer-toolbar">
    <strong>TAB {active_tab} DRAWER</strong>
    <a class="btn" href="/copy_prompt?tab={active_tab}">Copy Prompt</a>
    <a class="btn" href="/copy_error?tab={active_tab}">Copy Error</a>
    <a class="btn" href="/deadman?tab={active_tab}">Hold Gate</a>
    <a class="btn" href="/close?tab={active_tab}">Close</a>
    <a class="btn" href="/close_all">Close All</a>
    <span class="ttl-group">Idle TTL:
      <a class="{ttl_30}" href="/ttl?secs=1800">30m</a>
      <a class="{ttl_60}" href="/ttl?secs=3600">60m</a>
      <a class="{ttl_0}" href="/ttl?secs=0">Off</a>
    </span>
    <a class="btn" href="/theme">{theme_lbl}</a>
    <a class="btn" href="/logs">Open HTML Log Stream</a>
    <a class="btn" href="/pillbar">Refresh</a>
    <a class="btn" href="/collapse">Collapse Bar</a>
  </div>
  <form class="load-form" method="GET" action="/load">
    <input type="hidden" name="tab" value="{active_tab}">
    <label for="load-entry-sel"><strong>Entry:</strong></label>
    <select id="load-entry-sel" class="load-select" name="entry">{entry_options}</select>
    <label class="load-check"><input type="checkbox" name="static_dir" value="1"{static_checked}> --static-dir</label>
    <button class="btn" type="submit">Load Tab</button>
  </form>
  <p class="banner-box">{banner}</p>
  <div class="vault-group-hdr">[-] GIT-VAULT TREE ({vault_count} HTML nodes | {sub_count} submodules)</div>
  <div>{tree_rows}</div>
  <div class="log-box"><div class="log-box-hdr"><strong>LIVE HTTP &amp; MAGNET STREAM</strong>{logs_url_badge}</div>{logs_html}</div>
</div>"##,
            banner = html_escape(status_banner),
            vault_count = vault.html_files.len(),
            sub_count = vault.submodules.len(),
            tree_rows = tree_rows,
            logs_html = logs_html,
            entry_options = entry_options,
            static_checked = static_checked,
            logs_url_badge = logs_url_badge
        );
    }

    let theme_attr = if opts.light_theme { "light" } else { "dark" };
    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <title>Briskli 2.0 -- Pillbar Workbench</title>
  <link rel="stylesheet" href="/styles/ui_workbench.css">
</head>
<body data-theme="{theme_attr}">
  <div class="pillbar">
    {tabs_html}{add_tab_btn}
    <a class="btn" href="/toggle">{toggle_lbl}</a>
    <span class="pillbar-right">
      <a class="btn btn-pastarafian" href="/pastarafian" title="Pastarafian open-source home (copies URL)">pastarafian.org</a>
      <a class="btn btn-donate" href="/donate" title="Support Pastarafian open-source development">Donate</a>
    </span>
  </div>
  {drawer_html}
</body>
</html>"##,
        toggle_lbl = if expanded { "Mini" } else { "Drawer" }
    )
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::SuiteId;
    use crate::telemetry::log_stream::LogStreamHub;
    use std::fs;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn renders_zero_js_csp_all_rainbow_tabs_and_arming_indicator() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_ssr_test_{uniq}"));
        fs::create_dir_all(ws.join("_assets")).unwrap();
        fs::write(ws.join("_assets/tkg.css"), "body{}").unwrap();
        fs::write(
            ws.join("index.html"),
            "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Index</title></head><body>Ok</body></html>",
        )
        .unwrap();

        let logs = LogStreamHub::new(Some(&ws), false);
        let fleet = TabFleetManager::new(&ws, SuiteId::Suite01AgileHybridPqc, Arc::clone(&logs)).unwrap();
        let vault = crate::vault::git_vault::scan_git_vault(&ws).unwrap();

        let mut loading = [false; 8];
        loading[2] = true;
        let html = render_pillbar_and_drawer_with_loading(
            &fleet,
            &vault,
            2,
            Some("index.html"),
            true,
            "Arming Tab 2 in background...",
            &loading,
        );

        assert!(html.contains("default-src 'none'; style-src 'self'"));
        assert!(html.contains("script-src 'none'"));
        assert!(html.contains("href=\"/styles/ui_workbench.css\""));
        for tab in 1..=7 {
            assert!(html.contains(&format!("tab-{tab}")));
        }
        assert!(html.contains("[ARMING...]"));
        assert!(html.contains("act-flash-active"));

        // Progressive + Tab view starts at 1 tab with + Tab button
        let no_loading = [false; 8];
        let compact = render_workbench_ssr(
            &fleet,
            &vault,
            1,
            Some("index.html"),
            true,
            "Compact mode",
            &no_loading,
            RenderOptions {
                visible_tabs: 1,
                idle_ttl_secs: 3600,
                light_theme: true,
                static_dir_mode: true,
            },
        );
        assert!(compact.contains("data-theme=\"light\""));
        assert!(compact.contains("+ Tab"));
        assert!(compact.contains("/ttl?secs=3600"));
        assert!(compact.contains("href=\"/pastarafian\""));
        assert!(compact.contains("href=\"/donate\""));
        assert!(compact.contains("name=\"static_dir\" value=\"1\" checked"));
        assert!(compact.contains("/copy_logs_url?tab=1"));
        assert!(!compact.contains("href=\"/select?tab=4\""));

        let consolidated = include_str!("../../ui/styles/ui_workbench.css");
        assert!(consolidated.contains(".pillbar-right"));
        assert!(consolidated.contains(".btn-pastarafian"));
        assert!(consolidated.contains(".btn-donate"));
        assert!(consolidated.contains(".load-form"));

        let _ = fs::remove_dir_all(&ws);
    }
}
