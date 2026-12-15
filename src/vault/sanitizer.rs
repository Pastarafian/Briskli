use super::git_vault::extract_html_title;

/// Allowlist HTML preview sanitizer for `.tkg-preview-scope` containers.
/// Strips executable elements (`<script>`, `<iframe>`, `<object>`, `<embed>`, `<style>`)
/// and extracts clean inner body fragments without inline styles or event handlers.
pub fn sanitize_preview_fragment(raw_html: &str, fallback_title: &str) -> (String, String) {
    let title = extract_html_title(raw_html, fallback_title);
    let lower = raw_html.to_ascii_lowercase();
    let body_slice = if let Some(b_start) = lower.find("<body") {
        if let Some(gt) = lower[b_start..].find('>') {
            let inner_start = b_start + gt + 1;
            let inner_end = lower[inner_start..]
                .find("</body>")
                .map(|r| inner_start + r)
                .unwrap_or(raw_html.len());
            &raw_html[inner_start..inner_end]
        } else {
            raw_html
        }
    } else {
        raw_html
    };

    let mut cleaned = strip_tag_blocks(body_slice, "script");
    cleaned = strip_tag_blocks(&cleaned, "style");
    cleaned = strip_tag_blocks(&cleaned, "iframe");
    cleaned = strip_tag_blocks(&cleaned, "object");
    cleaned = strip_tag_blocks(&cleaned, "embed");
    cleaned = strip_dangerous_attrs(&cleaned);
    (title, cleaned)
}

fn strip_tag_blocks(input: &str, tag: &str) -> String {
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut out = String::with_capacity(input.len());
    let mut idx = 0usize;
    let lower = input.to_ascii_lowercase();

    while idx < input.len() {
        if let Some(rel_start) = lower[idx..].find(&open_pat) {
            let abs_start = idx + rel_start;
            out.push_str(&input[idx..abs_start]);
            if let Some(rel_end) = lower[abs_start..].find(&close_pat) {
                idx = abs_start + rel_end + close_pat.len();
            } else {
                break;
            }
        } else {
            out.push_str(&input[idx..]);
            break;
        }
    }
    out
}

fn strip_dangerous_attrs(input: &str) -> String {
    let bytes = input.as_bytes();
    let lower = input.to_ascii_lowercase();
    let lbytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < bytes.len() {
        let prev_boundary = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();

        // Neutralize javascript: and vbscript: URI tokens case-insensitively
        if lbytes[i..].starts_with(b"javascript:") {
            out.push_str("data-stripped-proto:");
            i += "javascript:".len();
            continue;
        }
        if lbytes[i..].starts_with(b"vbscript:") {
            out.push_str("data-stripped-proto:");
            i += "vbscript:".len();
            continue;
        }

        // Neutralize style=, srcdoc=, and on*= attributes case-insensitively (allowing whitespace before '=')
        if prev_boundary {
            let mut matched_len: Option<usize> = None;
            for kw in [&b"style"[..], &b"srcdoc"[..]] {
                if lbytes[i..].starts_with(kw) {
                    let mut j = i + kw.len();
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b'=' {
                        matched_len = Some((j + 1) - i);
                        break;
                    }
                }
            }
            if matched_len.is_none() && lbytes[i..].starts_with(b"on") {
                let mut j = i + 2;
                while j < bytes.len() && (bytes[j].is_ascii_alphabetic() || bytes[j] == b'-') {
                    j += 1;
                }
                if j > i + 2 {
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b'=' {
                        matched_len = Some((j + 1) - i);
                    }
                }
            }
            if let Some(len) = matched_len {
                out.push_str("data-stripped=");
                i += len;
                continue;
            }
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_mixed_case_event_handlers_style_srcdoc_and_js_uris() {
        let raw = "<!DOCTYPE html><html><head><title>Test</title></head><body onLoad=\"alert(1)\"><div STYLE = \"color:red\" onClick=\"x()\" srcDoc=\"<b>hi</b>\"><a href=\"JaVaScRiPt:alert(2)\">bad</a></div></body></html>";
        let (title, cleaned) = sanitize_preview_fragment(raw, "fallback");
        assert_eq!(title, "Test");
        let low = cleaned.to_ascii_lowercase();
        assert!(!low.contains("onclick="));
        assert!(!low.contains("style"));
        assert!(!low.contains("srcdoc="));
        assert!(!low.contains("javascript:"));
        assert!(low.contains("data-stripped="));
    }
}
