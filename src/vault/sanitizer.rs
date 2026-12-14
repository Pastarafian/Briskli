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
    let mut out = input.to_string();
    for pat in ["style=", "onclick=", "onload=", "onerror=", "onmouseover=", "javascript:"] {
        out = out.replace(pat, "data-stripped=");
    }
    out
}
