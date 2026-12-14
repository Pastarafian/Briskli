use std::sync::Mutex;

use zeroize::{Zeroize, Zeroizing};

use crate::crypto::openssl_ffi::random_bytes;
use crate::crypto::{ct_eq_bytes, hex_encode};
use crate::telemetry::log_stream::html_escape;

/// Unambiguous 32-character Crockford-like alphabet (no 0/O, 1/I/L).
pub const SHORT_CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

pub const DEADMAN_CSS: &str = r##"* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 24px 16px;
  background-color: rgb(10, 14, 23);
  color: rgb(241, 245, 249);
  font-family: 'Oxygen Mono', 'Fragment Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 14px;
  line-height: 1.5;
}
.dm-wrap {
  max-width: 680px;
  margin: 0 auto;
  padding: 20px;
  background-color: rgb(15, 22, 34);
  border: 2px solid rgb(250, 204, 21);
}
h1, strong, .dm-code, .dm-btn-yes, .dm-btn-no {
  font-family: 'Fragment Mono', 'Oxygen Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
h1 {
  margin: 10px 0 8px 0;
  font-size: 19px;
  color: rgb(255, 255, 255);
}
@keyframes dm-flash {
  0%, 49.99% { color: rgb(255, 255, 255); background-color: rgb(153, 20, 20); border-color: rgb(255, 156, 156); }
  50%, 100% { color: rgb(0, 0, 0); background-color: rgb(255, 230, 0); border-color: rgb(153, 20, 20); }
}
.dm-lamp {
  display: inline-block;
  padding: 3px 10px;
  font-weight: 700;
  border: 2px solid rgb(255, 156, 156);
  color: rgb(255, 255, 255);
  background-color: rgb(153, 20, 20);
  animation: dm-flash 1s steps(1, end) infinite;
}
.dm-prompt {
  margin: 14px 0;
  padding: 12px 14px;
  background-color: rgb(20, 30, 48);
  border-left: 4px solid rgb(125, 211, 252);
  color: rgb(241, 245, 249);
}
.dm-code-box {
  margin: 12px 0;
  padding: 10px 14px;
  background-color: rgb(10, 14, 23);
  border: 1px solid rgb(71, 85, 105);
}
.dm-code {
  display: inline-block;
  padding: 4px 12px;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 3px;
  background-color: rgb(255, 230, 0);
  color: rgb(0, 0, 0);
  border: 2px solid rgb(250, 204, 21);
}
.dm-notice {
  margin: 10px 0;
  padding: 8px 12px;
  background-color: rgb(153, 20, 20);
  color: rgb(255, 255, 255);
  border: 1px solid rgb(255, 156, 156);
}
.dm-label {
  display: block;
  margin-bottom: 6px;
  font-weight: 700;
  color: rgb(226, 232, 240);
}
.dm-input {
  width: 100%;
  padding: 10px 12px;
  margin-bottom: 12px;
  font-size: 16px;
  font-family: 'Oxygen Mono', 'Fragment Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  background-color: rgb(10, 14, 23);
  color: rgb(255, 255, 255);
  border: 2px solid rgb(125, 211, 252);
}
.dm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  margin-top: 8px;
}
.dm-btn-yes {
  padding: 10px 16px;
  font-size: 14px;
  font-weight: 700;
  background-color: rgb(74, 232, 138);
  color: rgb(0, 0, 0);
  border: 2px solid rgb(6, 78, 59);
  cursor: pointer;
}
.dm-btn-no {
  padding: 10px 16px;
  font-size: 14px;
  font-weight: 700;
  background-color: rgb(153, 20, 20);
  color: rgb(255, 255, 255);
  border: 2px solid rgb(255, 156, 156);
  cursor: pointer;
}
.dm-btn-yes:focus-visible, .dm-btn-no:focus-visible, .dm-input:focus-visible, a:focus-visible {
  outline: 3px solid rgb(255, 230, 0);
  outline-offset: 2px;
}
.dm-meta {
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid rgb(71, 85, 105);
  font-size: 12px;
  color: rgb(203, 213, 225);
}
.dm-link {
  color: rgb(125, 211, 252);
}
"##;

#[derive(Debug, Clone)]
pub struct DeadmanSnapshot {
    pub code: String,
    pub cycles: u64,
    pub cycle_period_secs: u64,
    pub remaining_secs: u64,
    pub verify_nonce: String,
    pub close_nonce: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopbackHostCheck {
    NotCodeHost,
    ActiveCodeHost,
    StaleCodeHost,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeadmanVerifyOutcome {
    Resumed {
        next: String,
    },
    ClosedPort,
    CycledTimeout {
        new_code: String,
        next: String,
    },
    InvalidAttempt {
        new_code: String,
        next: String,
        message: &'static str,
    },
}

struct DeadmanInner {
    active: bool,
    closed: bool,
    short_code: [u8; 5],
    verify_nonce: Zeroizing<String>,
    close_nonce: Zeroizing<String>,
    code_issued_secs: u64,
    cycle_period_secs: u64,
    cycles_count: u64,
}

impl Drop for DeadmanInner {
    fn drop(&mut self) {
        self.short_code.zeroize();
    }
}

pub struct DeadmanGateController {
    inner: Mutex<DeadmanInner>,
}

fn mint_short_code() -> Result<[u8; 5], String> {
    let mut rand = Zeroizing::new([0u8; 5]);
    random_bytes(&mut *rand)?;
    let mut code = [0u8; 5];
    for i in 0..5 {
        code[i] = SHORT_CODE_ALPHABET[(rand[i] & 0x1f) as usize];
    }
    Ok(code)
}

fn mint_nonce_hex() -> Result<Zeroizing<String>, String> {
    let mut raw = Zeroizing::new([0u8; 32]);
    random_bytes(&mut *raw)?;
    Ok(Zeroizing::new(hex_encode(&*raw)))
}

fn rotate_inner_code(g: &mut DeadmanInner, now_secs: u64) -> Result<(String, String, u64), String> {
    let prev = String::from_utf8_lossy(&g.short_code).into_owned();
    let mut next_code = mint_short_code()?;
    if g.active && next_code == g.short_code {
        // Ensure visible code transition on cycle even under astronomical 1-in-32^5 chance.
        next_code[0] = SHORT_CODE_ALPHABET[((next_code[0] as usize) + 1) & 0x1f];
    }
    let next_verify = mint_nonce_hex()?;
    g.short_code = next_code;
    g.verify_nonce = next_verify;
    g.code_issued_secs = now_secs;
    g.cycles_count = g.cycles_count.saturating_add(1);
    let next_str = String::from_utf8_lossy(&g.short_code).into_owned();
    Ok((prev, next_str, g.cycles_count))
}

impl DeadmanGateController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(DeadmanInner {
                active: false,
                closed: false,
                short_code: [b'0'; 5],
                verify_nonce: Zeroizing::new(String::new()),
                close_nonce: Zeroizing::new(String::new()),
                code_issued_secs: 0,
                cycle_period_secs: 30,
                cycles_count: 0,
            }),
        }
    }

    pub fn is_active(&self) -> bool {
        self.inner.lock().map(|g| g.active).unwrap_or(false)
    }

    pub fn is_closed(&self) -> bool {
        self.inner.lock().map(|g| g.closed).unwrap_or(false)
    }

    /// Arms the inactivity deadman switch (no-op returning current code if already armed).
    /// Returns `(active_short_code, newly_armed)`.
    pub fn arm(&self, cycle_period_secs: u64, now_secs: u64) -> Result<(String, bool), String> {
        let mut g = self
            .inner
            .lock()
            .map_err(|_| "DeadmanGateController mutex poisoned".to_string())?;
        if g.closed {
            return Err("Server already closed by deadman switch".to_string());
        }
        let period = cycle_period_secs.clamp(5, 300);
        if g.active {
            g.cycle_period_secs = period;
            let code = String::from_utf8_lossy(&g.short_code).into_owned();
            return Ok((code, false));
        }
        g.short_code = mint_short_code()?;
        g.verify_nonce = mint_nonce_hex()?;
        g.close_nonce = mint_nonce_hex()?;
        g.code_issued_secs = now_secs;
        g.cycle_period_secs = period;
        g.cycles_count = 0;
        g.active = true;
        let code = String::from_utf8_lossy(&g.short_code).into_owned();
        Ok((code, true))
    }

    /// Cycles the 5-character short code if the cycle timeout elapsed while gated.
    pub fn tick_cycle(&self, now_secs: u64) -> Option<(String, String, u64)> {
        let mut g = self.inner.lock().ok()?;
        if !g.active || g.closed {
            return None;
        }
        if now_secs.saturating_sub(g.code_issued_secs) < g.cycle_period_secs {
            return None;
        }
        rotate_inner_code(&mut g, now_secs).ok()
    }

    /// Forces an immediate short-code rotation (for selftest / manual re-roll).
    #[allow(dead_code)]
    pub fn force_cycle(&self, now_secs: u64) -> Option<(String, String, u64)> {
        let mut g = self.inner.lock().ok()?;
        if !g.active || g.closed {
            return None;
        }
        rotate_inner_code(&mut g, now_secs).ok()
    }

    pub fn snapshot(&self, now_secs: u64) -> Option<DeadmanSnapshot> {
        let g = self.inner.lock().ok()?;
        if !g.active || g.closed {
            return None;
        }
        let elapsed = now_secs.saturating_sub(g.code_issued_secs);
        let remaining = g.cycle_period_secs.saturating_sub(elapsed);
        Some(DeadmanSnapshot {
            code: String::from_utf8_lossy(&g.short_code).into_owned(),
            cycles: g.cycles_count,
            cycle_period_secs: g.cycle_period_secs,
            remaining_secs: remaining,
            verify_nonce: (*g.verify_nonce).clone(),
            close_nonce: (*g.close_nonce).clone(),
        })
    }

    /// Checks whether a Host header is `<5char>.localhost:<port>` loopback DNS routing.
    pub fn check_code_subdomain_host(&self, host_hdr: &str, proxy_port: u16) -> LoopbackHostCheck {
        let expected_suffix = format!(".localhost:{proxy_port}");
        let lower = host_hdr.trim().to_ascii_lowercase();
        let Some(sub) = lower.strip_suffix(&expected_suffix) else {
            return LoopbackHostCheck::NotCodeHost;
        };
        if sub.len() != 5 || !sub.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return LoopbackHostCheck::NotCodeHost;
        }
        let g = match self.inner.lock() {
            Ok(guard) => guard,
            Err(_) => return LoopbackHostCheck::NotCodeHost,
        };
        if !g.active || g.closed {
            return LoopbackHostCheck::StaleCodeHost;
        }
        let mut cand = [0u8; 5];
        for (idx, b) in sub.as_bytes().iter().enumerate() {
            cand[idx] = b.to_ascii_uppercase();
        }
        if ct_eq_bytes(&cand, &g.short_code) {
            LoopbackHostCheck::ActiveCodeHost
        } else {
            LoopbackHostCheck::StaleCodeHost
        }
    }

    pub fn verify_form(
        &self,
        body: &str,
        default_entry: &str,
        now_secs: u64,
    ) -> DeadmanVerifyOutcome {
        let mut confirm = String::new();
        let mut nonce = String::new();
        let mut raw_next = String::new();
        for (k, v) in parse_urlencoded_form(body) {
            match k.as_str() {
                "confirm" => confirm = v,
                "nonce" => nonce = v,
                "next" => raw_next = v,
                _ => {}
            }
        }
        let next = sanitize_return_path(&raw_next, default_entry);

        let mut g = match self.inner.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return DeadmanVerifyOutcome::InvalidAttempt {
                    new_code: String::new(),
                    next,
                    message: "Deadman lock unavailable",
                };
            }
        };

        if g.closed || !g.active {
            return DeadmanVerifyOutcome::ClosedPort;
        }

        if now_secs.saturating_sub(g.code_issued_secs) >= g.cycle_period_secs {
            if let Ok((_, new_code, _)) = rotate_inner_code(&mut g, now_secs) {
                return DeadmanVerifyOutcome::CycledTimeout { new_code, next };
            }
        }

        let trimmed_lower = confirm.trim().to_ascii_lowercase();
        let close_ok = !g.close_nonce.is_empty()
            && (ct_eq_bytes(nonce.as_bytes(), g.close_nonce.as_bytes())
                || ct_eq_bytes(nonce.as_bytes(), g.verify_nonce.as_bytes()));
        if trimmed_lower == "no" && close_ok {
            g.active = false;
            g.closed = true;
            g.short_code.zeroize();
            g.verify_nonce.zeroize();
            g.close_nonce.zeroize();
            return DeadmanVerifyOutcome::ClosedPort;
        }

        if g.verify_nonce.is_empty() || !ct_eq_bytes(nonce.as_bytes(), g.verify_nonce.as_bytes()) {
            let new_code = rotate_inner_code(&mut g, now_secs)
                .map(|x| x.1)
                .unwrap_or_else(|_| String::from_utf8_lossy(&g.short_code).into_owned());
            return DeadmanVerifyOutcome::InvalidAttempt {
                new_code,
                next,
                message: "Stale or missing session token -- rotated short code.",
            };
        }

        let mut has_yes = false;
        let mut has_code = false;
        for tok in confirm.split(|c: char| !c.is_ascii_alphanumeric()) {
            if tok.is_empty() {
                continue;
            }
            if tok.eq_ignore_ascii_case("yes") {
                has_yes = true;
            } else if tok.len() == 5 {
                let mut cand = [0u8; 5];
                for (i, b) in tok.as_bytes().iter().enumerate() {
                    cand[i] = b.to_ascii_uppercase();
                }
                if ct_eq_bytes(&cand, &g.short_code) {
                    has_code = true;
                }
            }
        }

        if has_code && has_yes {
            g.active = false;
            g.short_code.zeroize();
            g.verify_nonce.zeroize();
            g.close_nonce.zeroize();
            return DeadmanVerifyOutcome::Resumed { next };
        }

        let new_code = rotate_inner_code(&mut g, now_secs)
            .map(|x| x.1)
            .unwrap_or_else(|_| String::from_utf8_lossy(&g.short_code).into_owned());
        DeadmanVerifyOutcome::InvalidAttempt {
            new_code,
            next,
            message: "Expected <5-CHAR-CODE> yes (or click No to close the port) -- rotated short code.",
        }
    }

    pub fn verify_close_form(&self, body: &str) -> bool {
        let mut nonce = String::new();
        for (k, v) in parse_urlencoded_form(body) {
            if k == "nonce" {
                nonce = v;
                break;
            }
        }
        let mut g = match self.inner.lock() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        if g.closed {
            return true;
        }
        let valid = (!g.close_nonce.is_empty()
            && ct_eq_bytes(nonce.as_bytes(), g.close_nonce.as_bytes()))
            || (!g.verify_nonce.is_empty()
                && ct_eq_bytes(nonce.as_bytes(), g.verify_nonce.as_bytes()));
        if valid {
            g.active = false;
            g.closed = true;
            g.short_code.zeroize();
            g.verify_nonce.zeroize();
            g.close_nonce.zeroize();
            true
        } else {
            false
        }
    }
}

pub fn sanitize_return_path(raw: &str, default_entry: &str) -> String {
    let fallback = if default_entry.starts_with('/') {
        default_entry.to_string()
    } else {
        "/".to_string()
    };
    let clean = raw.trim();
    if clean.is_empty()
        || !clean.starts_with('/')
        || clean.starts_with("//")
        || clean.starts_with("/__briskli/deadman")
        || clean.contains('\\')
        || clean.contains("..")
        || clean.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        fallback
    } else {
        clean.to_string()
    }
}

pub fn url_encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

pub fn url_decode_component(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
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

pub fn parse_urlencoded_form(body: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for pair in body.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            out.push((url_decode_component(k), url_decode_component(v)));
        }
    }
    out
}

pub fn render_deadman_page(
    port: u16,
    snap: &DeadmanSnapshot,
    next_path: &str,
    notice: Option<&str>,
) -> String {
    let refresh_secs = snap.remaining_secs.max(2);
    let enc_next = url_encode_component(next_path);
    let code_esc = html_escape(&snap.code);
    let next_esc = html_escape(next_path);
    let vnonce_esc = html_escape(&snap.verify_nonce);
    let cnonce_esc = html_escape(&snap.close_nonce);
    let code_lc = snap.code.to_ascii_lowercase();
    let notice_html = if let Some(msg) = notice {
        format!("<div class=\"dm-notice\" role=\"alert\">{}</div>", html_escape(msg))
    } else {
        String::new()
    };

    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex, nofollow">
  <meta http-equiv="refresh" content="{refresh_secs};url=/__briskli/deadman?next={enc_next}">
  <title>Briskli 2.0 -- Still Using This Server? [{code_esc}]</title>
  <link rel="stylesheet" href="/__briskli/deadman.css">
</head>
<body>
  <main class="dm-wrap">
    <span class="dm-lamp">INACTIVITY DEADMAN SWITCH // PORT 127.0.0.1:{port}</span>
    <h1>Are you still using this server?</h1>
    <div class="dm-prompt">
      <strong>Type: <samp class="dm-code">{code_esc}</samp> and yes</strong> &mdash; or click <strong>No</strong> below to close the port immediately.
    </div>
    <div class="dm-code-box">
      Loopback DNS Hold Route: <code>https://127.0.0.1:{port}/__briskli/deadman/{code_esc}</code><br>
      Loopback Subdomain Alias: <code>https://{code_lc}.localhost:{port}/</code> | Next Code Cycle: <code>{refresh_secs}s</code> (Cycles: <code>{cyc}</code>)
    </div>
    {notice_html}
    <form method="POST" action="/__briskli/deadman/verify">
      <input type="hidden" name="nonce" value="{vnonce_esc}">
      <input type="hidden" name="next" value="{next_esc}">
      <label class="dm-label" for="dm-confirm">Confirmation Input (Type: {code_esc} yes)</label>
      <input class="dm-input" id="dm-confirm" name="confirm" type="text" autocomplete="off" autofocus placeholder="{code_esc} yes">
      <div class="dm-actions">
        <button class="dm-btn-yes" type="submit">Yes &mdash; Keep Server Open</button>
      </div>
    </form>
    <form method="POST" action="/__briskli/deadman/close">
      <input type="hidden" name="nonce" value="{cnonce_esc}">
      <div class="dm-actions">
        <button class="dm-btn-no" type="submit">No &mdash; Close Port Now</button>
      </div>
    </form>
    <div class="dm-meta">
      Short code cycles automatically on timeout (every {period}s). Return target after confirmation: <code>{next_esc}</code> | <a class="dm-link" href="/__briskli/deadman?next={enc_next}">Refresh Code Route</a>
    </div>
  </main>
</body>
</html>
"##,
        cyc = snap.cycles,
        period = snap.cycle_period_secs
    )
}

pub fn render_deadman_closed_page(port: u16) -> String {
    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'none';">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex, nofollow">
  <title>Briskli 2.0 -- Port Closed (127.0.0.1:{port})</title>
  <link rel="stylesheet" href="/__briskli/deadman.css">
</head>
<body>
  <main class="dm-wrap">
    <span class="dm-lamp">PORT CLOSED // 127.0.0.1:{port}</span>
    <h1>Localhost Server Closed Cleanly</h1>
    <div class="dm-prompt">
      Deadman switch confirmed <strong>No</strong>. Listener <code>127.0.0.1:{port}</code> has been shut down and non-policy write permissions have been restored.
    </div>
  </main>
</body>
</html>
"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadman_short_code_cycles_resumes_on_yes_and_closes_on_no() {
        let ctrl = DeadmanGateController::new();
        let (code1, newly) = ctrl.arm(10, 100).unwrap();
        assert!(newly);
        assert_eq!(code1.len(), 5);
        assert!(code1.bytes().all(|b| SHORT_CODE_ALPHABET.contains(&b)));
        assert!(ctrl.is_active());

        // Code subdomain DNS check: active passes, stale flagged
        let active_host = format!("{}.localhost:54321", code1.to_ascii_lowercase());
        assert_eq!(
            ctrl.check_code_subdomain_host(&active_host, 54321),
            LoopbackHostCheck::ActiveCodeHost
        );
        assert_eq!(
            ctrl.check_code_subdomain_host("ZZZZZ.localhost:54321", 54321),
            LoopbackHostCheck::StaleCodeHost
        );
        assert_eq!(
            ctrl.check_code_subdomain_host("127.0.0.1:54321", 54321),
            LoopbackHostCheck::NotCodeHost
        );

        // Before cycle period expires, tick_cycle is None; at +10s it rotates short code
        assert!(ctrl.tick_cycle(105).is_none());
        let (old, code2, cyc) = ctrl.tick_cycle(110).unwrap();
        assert_eq!(old, code1);
        assert_ne!(code2, code1);
        assert_eq!(cyc, 1);

        // Snapshot before verify
        let snap2 = ctrl.snapshot(111).unwrap();
        assert_eq!(snap2.code, code2);
        let close_nonce_kept = snap2.close_nonce.clone();

        // Wrong attempt rotates to code3
        let bad_body = format!("nonce={}&next=/hero.html&confirm=WRONG%20yes", snap2.verify_nonce);
        let res_bad = ctrl.verify_form(&bad_body, "/index.html", 112);
        let code3 = match res_bad {
            DeadmanVerifyOutcome::InvalidAttempt { new_code, next, .. } => {
                assert_eq!(next, "/hero.html");
                assert_ne!(new_code, code2);
                new_code
            }
            other => panic!("Expected InvalidAttempt, got {other:?}"),
        };

        // Valid case-insensitive `<code> yes` resumes & disarms gate
        let snap3 = ctrl.snapshot(112).unwrap();
        assert_eq!(snap3.close_nonce, close_nonce_kept);
        let good_body = format!(
            "nonce={}&next=%2Fdist-dev%2Findex.html&confirm={}+YES",
            snap3.verify_nonce,
            code3.to_ascii_lowercase()
        );
        match ctrl.verify_form(&good_body, "/index.html", 113) {
            DeadmanVerifyOutcome::Resumed { next } => assert_eq!(next, "/dist-dev/index.html"),
            other => panic!("Expected Resumed, got {other:?}"),
        }
        assert!(!ctrl.is_active());
        assert!(!ctrl.is_closed());

        // Re-arm and click No via fast 1-click close form (even after cycling code!)
        let (_code4, _) = ctrl.arm(5, 200).unwrap();
        let snap4 = ctrl.snapshot(200).unwrap();
        let _ = ctrl.tick_cycle(206).unwrap();
        let close_body = format!("nonce={}", snap4.close_nonce);
        assert!(ctrl.verify_close_form(&close_body));
        assert!(!ctrl.is_active());
        assert!(ctrl.is_closed());
    }

    #[test]
    fn sanitize_return_path_blocks_external_or_escape() {
        assert_eq!(sanitize_return_path("/hero.html?a=1", "/index.html"), "/hero.html?a=1");
        assert_eq!(sanitize_return_path("//evil.example", "/index.html"), "/index.html");
        assert_eq!(sanitize_return_path("/__briskli/deadman/ABCDE", "/index.html"), "/index.html");
        assert_eq!(sanitize_return_path("/../secret", "/index.html"), "/index.html");
    }
}
