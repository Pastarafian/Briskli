use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const MAX_RING_EVENTS: usize = 2000;
const MAX_LOG_FILE_BYTES: u64 = 10 * 1024 * 1024;

pub fn rainbow_color_name(tab_id: u8) -> &'static str {
    match tab_id {
        1 => "Red",
        2 => "Yellow",
        3 => "Green",
        4 => "Blue",
        5 => "Indigo",
        6 => "Orange",
        7 => "Violet",
        _ => "Red",
    }
}

pub fn utc_now_iso8601() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_secs_iso8601(dur.as_secs(), dur.subsec_millis())
}

pub fn unix_secs_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn format_unix_secs_iso8601(secs: u64, millis: u32) -> String {
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Howard Hinnant civil-from-days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEvent {
    pub seq: u64,
    pub ts_utc: String,
    pub tab_id: u8,
    pub tab_color: String,
    pub category: String,
    pub suite: String,
    pub kem_group: String,
    pub method: String,
    pub uri: String,
    pub status: u16,
    pub bytes: usize,
    pub duration_us: u64,
    pub etag: String,
    pub page_title: String,
    pub magnet_xt: String,
    pub message: String,
}

impl LogEvent {
    pub fn format_stream_line(&self) -> String {
        let mut out = format!(
            "[#{:05}][{}][T{} {}][{}][HTTP {}][{}][{}] {} {} -> {}B ({}us)",
            self.seq,
            self.ts_utc,
            self.tab_id,
            self.tab_color,
            self.category,
            self.status,
            self.suite,
            if self.kem_group.is_empty() { "-" } else { &self.kem_group },
            if self.method.is_empty() { "-" } else { &self.method },
            if self.uri.is_empty() { "-" } else { &self.uri },
            self.bytes,
            self.duration_us
        );
        if !self.etag.is_empty() {
            out.push_str(&format!(" etag={}", self.etag));
        }
        if !self.magnet_xt.is_empty() {
            out.push_str(&format!(" xt={}", self.magnet_xt));
        }
        if !self.page_title.is_empty() {
            out.push_str(&format!(" title=\"{}\"", self.page_title));
        }
        if !self.message.is_empty() {
            out.push_str(&format!(" :: {}", self.message));
        }
        out
    }
}

pub struct LogInput<'a> {
    pub tab_id: u8,
    pub category: &'a str,
    pub suite: &'a str,
    pub kem_group: &'a str,
    pub method: &'a str,
    pub uri: &'a str,
    pub status: u16,
    pub bytes: usize,
    pub duration_us: u64,
    pub etag: &'a str,
    pub page_title: &'a str,
    pub magnet_xt: &'a str,
    pub message: &'a str,
}

pub struct LogStreamHub {
    seq: AtomicU64,
    stream_stdout: AtomicBool,
    stream_path: Option<PathBuf>,
    events_path: Option<PathBuf>,
    ring: Mutex<VecDeque<LogEvent>>,
    io_lock: Mutex<()>,
}

impl LogStreamHub {
    pub fn new(workspace_root: Option<&Path>, stream_stdout: bool) -> Arc<Self> {
        let (stream_path, events_path) = if let Some(root) = workspace_root {
            let dir = root.join(".briskli");
            let _ = fs::create_dir_all(&dir);
            (
                Some(dir.join("http_stream.jsonl")),
                Some(dir.join("events.jsonl")),
            )
        } else {
            (None, None)
        };

        Arc::new(Self {
            seq: AtomicU64::new(1),
            stream_stdout: AtomicBool::new(stream_stdout),
            stream_path,
            events_path,
            ring: Mutex::new(VecDeque::with_capacity(MAX_RING_EVENTS)),
            io_lock: Mutex::new(()),
        })
    }

    #[allow(dead_code)]
    pub fn set_stdout_streaming(&self, enabled: bool) {
        self.stream_stdout.store(enabled, Ordering::Relaxed);
    }

    pub fn stream_file_path(&self) -> Option<&Path> {
        self.stream_path.as_deref()
    }

    pub fn record(&self, input: LogInput<'_>) -> LogEvent {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let ev = LogEvent {
            seq,
            ts_utc: utc_now_iso8601(),
            tab_id: input.tab_id,
            tab_color: rainbow_color_name(input.tab_id).to_string(),
            category: input.category.to_string(),
            suite: input.suite.to_string(),
            kem_group: input.kem_group.to_string(),
            method: input.method.to_string(),
            uri: input.uri.to_string(),
            status: input.status,
            bytes: input.bytes,
            duration_us: input.duration_us,
            etag: input.etag.to_string(),
            page_title: input.page_title.to_string(),
            magnet_xt: input.magnet_xt.to_string(),
            message: input.message.to_string(),
        };

        if let Ok(mut guard) = self.ring.lock() {
            if guard.len() >= MAX_RING_EVENTS {
                guard.pop_front();
            }
            guard.push_back(ev.clone());
        }

        if let Ok(json_line) = serde_json::to_string(&ev) {
            let _io_guard = self.io_lock.lock();
            if self.stream_stdout.load(Ordering::Relaxed) {
                println!("{}", ev.format_stream_line());
            }
            if let Some(ref sp) = self.stream_path {
                append_jsonl_with_rotation(sp, &json_line, MAX_LOG_FILE_BYTES);
            }
            let is_alert = ev.status >= 400
                || ev.category == "BREACH_ALERT"
                || ev.category == "AUTO_REPAIR"
                || ev.category == "SHAMIR_QUORUM";
            if is_alert {
                if let Some(ref ep) = self.events_path {
                    append_jsonl_with_rotation(ep, &json_line, MAX_LOG_FILE_BYTES);
                }
            }
        }

        ev
    }

    pub fn snapshot(&self, limit: usize) -> Vec<LogEvent> {
        let guard = match self.ring.lock() {
            Ok(g) => g,
            Err(_) => return Vec::new(),
        };
        let total = guard.len();
        let skip = total.saturating_sub(limit);
        guard.iter().skip(skip).cloned().collect()
    }

    pub fn format_code_table_rows(&self, limit: usize, filter_tab: Option<u8>) -> String {
        let events = self.snapshot(limit);
        let mut rows = String::new();
        let mut ln = 1usize;
        for ev in events.iter() {
            if let Some(t) = filter_tab {
                if ev.tab_id != t {
                    continue;
                }
            }
            let esc = html_escape(&ev.format_stream_line());
            let badge_cls = if ev.status >= 400 || ev.category == "BREACH_ALERT" {
                "ind-error"
            } else if ev.category == "AUTO_REPAIR" || ev.status == 200 || ev.status == 304 {
                "ind-active"
            } else {
                "ind-idle"
            };
            rows.push_str(&format!(
                "              <tr><td class=\"num\">{ln:03}</td><td><span class=\"{badge_cls}\">HTTP #{status}</span> <samp>{line}</samp></td></tr>\n",
                status = ev.status,
                line = esc
            ));
            ln += 1;
        }
        if rows.is_empty() {
            rows.push_str("              <tr><td class=\"num\">001</td><td><span class=\"ind-off\">OFF</span> <samp>No HTTP stream events recorded yet.</samp></td></tr>\n");
        }
        rows
    }

    pub fn render_tkg_log_html(&self, filter_tab: Option<u8>, css_href: &str) -> String {
        let events = self.snapshot(300);
        let total = events.len();
        let err_cnt = events.iter().filter(|e| e.status >= 400 || e.category == "BREACH_ALERT").count();
        let repair_cnt = events.iter().filter(|e| e.category == "AUTO_REPAIR").count();
        let rows = self.format_code_table_rows(300, filter_tab);
        let now = utc_now_iso8601();

        format!(
            r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="Live zero-JS Briskli HTTP Reverse Proxy, Shamir 3-of-5 Quorum, and Magnet Auto-Repair Log Stream.">
  <meta name="doc:id" content="BRK-STREAM-LIVE">
  <meta name="doc:classification" content="PUBLIC // LOCALHOST LOG STREAM">
  <meta name="doc:policy-name" content="AI Risk Policy">
  <meta name="doc:risk-tier" content="TIER 2 -- AUDIT STREAM">
  <meta name="doc:version" content="v0.1.0">
  <meta name="doc:status" content="STAGE 2: LIVE">
  <meta name="doc:created" content="2026-12-06">
  <meta name="doc:updated" content="{date_day}">
  <title>Briskli 2.0 -- Live HTTP &amp; Magnet Auto-Repair Log Stream</title>
  <link rel="stylesheet" href="{css_href}">
</head>
<body data-doc-id="BRK-STREAM-LIVE" data-doc-type="telemetry" data-doc-status="live">
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <p class="loopback-only-gate" role="alert">[SECURITY GATE] Serve strictly via 127.0.0.1 Hybrid-PQC HTTPS Loopback Proxy (file:// disabled).</p>
  <header>
    <div class="filing-card" role="region" aria-label="Document Filing Header">
      <div class="filing-card-title">
        <h1>Briskli 2.0 -- Live HTTP &amp; Magnet Auto-Repair Log Stream</h1>
        <p class="filing-card-subtitle">Real-time HTTPS reverse proxy request ledger, Shamir 3-of-5 GF(2^8) quorum reconstructs, and content-addressed Magnet repairs (Zero JS).</p>
      </div>
      <dl class="filing-grid">
        <div class="filing-row"><dt>Doc-ID</dt><dd><code>BRK-STREAM-LIVE</code></dd></div>
        <div class="filing-row"><dt>Snapshot UTC</dt><dd><code>{now}</code></dd></div>
        <div class="filing-row"><dt>Events / Errors / Repairs</dt><dd><code>{total} / {err_cnt} / {repair_cnt}</code></dd></div>
        <div class="filing-row"><dt>Policy</dt><dd><a href="../_assets/ai_risk_policy.html#tier-2">AI Risk Policy (TIER 2)</a></dd></div>
      </dl>
    </div>
  </header>
  <main id="main-content">
    <section id="live-stream">
      <fieldset>
        <legend><strong>HTTP &amp; Cryptographic Telemetry Stream ({total} recent events)</strong></legend>
        <div class="table-wrap">
          <table class="code-table">
            <caption>All HTTP requests, TLS 1.3 PQ KEM groups, Shamir quorums, and Magnet self-healing events</caption>
            <thead>
              <tr>
                <th scope="col" class="num">Ln</th>
                <th scope="col">Live HTTP &amp; Security Log Stream</th>
              </tr>
            </thead>
            <tbody>
{rows}            </tbody>
          </table>
        </div>
      </fieldset>
    </section>
  </main>
</body>
</html>"##,
            date_day = &now[..10],
            css_href = html_escape(css_href),
            now = html_escape(&now),
            total = total,
            err_cnt = err_cnt,
            repair_cnt = repair_cnt,
            rows = rows
        )
    }
}

pub fn append_jsonl_with_rotation(path: &Path, line: &str, max_bytes: u64) {
    let incoming = line.len() as u64 + 1;
    if let Ok(meta) = fs::metadata(path) {
        if meta.len().saturating_add(incoming) > max_bytes {
            let rotated = PathBuf::from(format!("{}.1", path.display()));
            if rotated.exists() {
                let _ = fs::remove_file(&rotated);
            }
            let _ = fs::rename(path, &rotated);
        }
    }
    if let Ok(mut fh) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(fh, "{line}");
    }
}

pub fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_jsonl_file_to_dot_1_when_size_exceeds_cap() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("briskli_log_rot_{uniq}"));
        fs::create_dir_all(&base).unwrap();
        let p = base.join("http_stream.jsonl");
        let rotated = base.join("http_stream.jsonl.1");

        let line = "{\"seq\":1,\"msg\":\"0123456789abcdef\"}";
        append_jsonl_with_rotation(&p, line, 60);
        append_jsonl_with_rotation(&p, line, 60);
        assert!(rotated.is_file());
        assert!(p.is_file());
        assert_eq!(fs::read_to_string(&rotated).unwrap().lines().count(), 1);
        assert_eq!(fs::read_to_string(&p).unwrap().lines().count(), 1);

        let _ = fs::remove_dir_all(&base);
    }
}
