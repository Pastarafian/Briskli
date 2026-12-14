use std::collections::{BTreeSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct VaultEntry {
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub title: String,
    pub is_submodule: bool,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct VaultIndex {
    pub root: PathBuf,
    pub submodules: Vec<String>,
    pub stage_tags: Vec<String>,
    pub html_files: Vec<VaultEntry>,
}

#[derive(Debug, Clone)]
pub struct SealedNode {
    pub route: String,
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub title: String,
    pub index_1based: usize,
    pub total_nodes: usize,
}

#[derive(Debug, Clone)]
pub struct StaticDirAllowlist {
    pub nodes: Vec<SealedNode>,
    pub custom_headers: Vec<(String, String)>,
    pub is_tkg_airgap: bool,
}

pub fn is_reparse_or_symlink(path: &Path) -> bool {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return true,
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

pub fn safe_resolve_relative(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let clean = rel.trim().replace('\\', "/");
    let rel_ref = clean.trim_start_matches("./");
    if rel_ref.is_empty() || rel_ref.starts_with('/') || rel_ref.contains(':') {
        return Err(format!("Unsafe non-relative path rejected: {rel}"));
    }
    let p = Path::new(rel_ref);
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.starts_with('.') {
                    return Err(format!("Dot-segment rejected for opsec: {rel}"));
                }
            }
            _ => return Err(format!("Path traversal component rejected: {rel}")),
        }
    }

    let mut cur = root.to_path_buf();
    for comp in p.components() {
        if let Component::Normal(seg) = comp {
            cur.push(seg);
            if cur.exists() && is_reparse_or_symlink(&cur) {
                return Err(format!("Symlink or directory junction rejected: {}", cur.display()));
            }
        }
    }

    let canon_root = fs::canonicalize(root).map_err(|e| format!("Canonicalize root: {e}"))?;
    let canon_target = fs::canonicalize(&cur).map_err(|e| format!("Canonicalize target {rel}: {e}"))?;
    if !canon_target.starts_with(&canon_root) {
        return Err(format!("Path escaped workspace root: {rel}"));
    }
    Ok(canon_target)
}

pub fn extract_html_title(html: &str, fallback_name: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(start) = lower.find("<title>") {
        let after = start + "<title>".len();
        if let Some(end_rel) = lower[after..].find("</title>") {
            let raw = html[after..after + end_rel].trim();
            if !raw.is_empty() {
                return decode_basic_entities(raw);
            }
        }
    }
    fallback_name.to_string()
}

fn decode_basic_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

pub fn validate_airgap_html_safety(rel_path: &str, bytes: &[u8]) -> Result<(), String> {
    if !rel_path.to_ascii_lowercase().ends_with(".html") {
        return Ok(());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| format!("Non-UTF-8 HTML file rejected: {rel_path}"))?;
    let lower = text.to_ascii_lowercase();
    if lower.contains("<script")
        || lower.contains("javascript:")
        || lower.contains("<iframe")
        || lower.contains("unsafe-inline")
    {
        return Err(format!(
            "HTML-TKG airgap policy violation in {rel_path}: forbidden active tag or script token"
        ));
    }
    if !lower.contains("default-src 'none'") {
        return Err(format!(
            "HTML-TKG CSP violation in {rel_path}: missing default-src 'none'"
        ));
    }
    Ok(())
}

pub fn scan_git_vault(root: &Path) -> Result<VaultIndex, String> {
    let canon_root = fs::canonicalize(root).map_err(|e| format!("Canonicalize vault root: {e}"))?;
    let mut submodules = Vec::new();
    let gitmodules_path = canon_root.join(".gitmodules");
    if gitmodules_path.is_file() && !is_reparse_or_symlink(&gitmodules_path) {
        if let Ok(content) = fs::read_to_string(&gitmodules_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if let Some(val) = trimmed.strip_prefix("path") {
                    if let Some((_, p)) = val.split_once('=') {
                        let clean = p.trim().replace('\\', "/");
                        if !clean.is_empty() {
                            submodules.push(clean);
                        }
                    }
                }
            }
        }
    }

    let mut stage_tags = Vec::new();
    let tags_dir = canon_root.join(".git").join("refs").join("tags");
    if tags_dir.is_dir() && !is_reparse_or_symlink(&tags_dir) {
        if let Ok(entries) = fs::read_dir(&tags_dir) {
            for ent in entries.flatten() {
                if let Ok(name) = ent.file_name().into_string() {
                    stage_tags.push(name);
                }
            }
        }
    }
    stage_tags.sort();

    let mut html_files = Vec::new();
    collect_html_recursive(&canon_root, &canon_root, &submodules, &mut html_files)?;
    html_files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    Ok(VaultIndex {
        root: canon_root,
        submodules,
        stage_tags,
        html_files,
    })
}

fn collect_html_recursive(
    root: &Path,
    dir: &Path,
    submodules: &[String],
    out: &mut Vec<VaultEntry>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("Read dir {}: {e}", dir.display()))?;
    for ent in entries.flatten() {
        let path = ent.path();
        if is_reparse_or_symlink(&path) {
            continue;
        }
        let name = ent.file_name().to_string_lossy().into_owned();
        if name.starts_with('.')
            || name == "target"
            || name == "bin"
            || name == "src"
            || name == "plugin"
            || name == "docs"
            || name == "node_modules"
        {
            continue;
        }
        if path.is_dir() {
            collect_html_recursive(root, &path, submodules, out)?;
        } else if path.is_file() && name.to_ascii_lowercase().ends_with(".html") {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                let text = fs::read_to_string(&path).unwrap_or_default();
                let title = extract_html_title(&text, &name);
                let is_sub = submodules.iter().any(|s| rel_str.starts_with(s));
                out.push(VaultEntry {
                    rel_path: rel_str,
                    abs_path: path,
                    title,
                    is_submodule: is_sub,
                });
            }
        }
    }
    Ok(())
}

/// Crawls reachable relative `<a href>` and `<link href>` targets starting from `entry_rel`
/// inside `root` without escaping `root` or admitting symlinks/junctions.
pub fn crawl_dag_allowlist(root: &Path, entry_rel: &str) -> Result<Vec<SealedNode>, String> {
    let canon_root = fs::canonicalize(root).map_err(|e| format!("Canonicalize root: {e}"))?;
    let entry_abs = safe_resolve_relative(&canon_root, entry_rel)?;
    let entry_norm = entry_abs
        .strip_prefix(&canon_root)
        .map_err(|_| "Entry outside root")?
        .to_string_lossy()
        .replace('\\', "/");

    let mut queue = VecDeque::new();
    let mut visited = BTreeSet::new();
    let mut discovered: Vec<(String, PathBuf, String, bool)> = Vec::new();

    queue.push_back((entry_norm.clone(), entry_abs, true));
    visited.insert(entry_norm);

    while let Some((rel, abs, is_html)) = queue.pop_front() {
        let bytes = fs::read(&abs).map_err(|e| format!("Read DAG node {rel}: {e}"))?;
        if is_html {
            validate_airgap_html_safety(&rel, &bytes)?;
        }
        let text = String::from_utf8_lossy(&bytes);
        let fallback = Path::new(&rel)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&rel);
        let title = if is_html {
            extract_html_title(&text, fallback)
        } else {
            fallback.to_string()
        };
        let parent_dir = abs.parent().unwrap_or(&canon_root);

        if is_html {
            for href in extract_href_values(&text) {
                let target_part = href.split('#').next().unwrap_or("").trim();
                if target_part.is_empty()
                    || target_part.contains("://")
                    || target_part.starts_with('/')
                    || target_part.starts_with("data:")
                    || target_part.starts_with("mailto:")
                    || target_part.starts_with("javascript:")
                {
                    continue;
                }
                let joined = parent_dir.join(target_part);
                if !joined.exists() || is_reparse_or_symlink(&joined) {
                    continue;
                }
                let canon_child = match fs::canonicalize(&joined) {
                    Ok(c) => c,
                    Err(_) => continue,
                };
                if !canon_child.starts_with(&canon_root) || !canon_child.is_file() {
                    continue;
                }
                if let Ok(child_rel_p) = canon_child.strip_prefix(&canon_root) {
                    let child_rel = child_rel_p.to_string_lossy().replace('\\', "/");
                    let low = child_rel.to_ascii_lowercase();
                    if !(low.ends_with(".html") || low.ends_with(".css")) {
                        continue;
                    }
                    if visited.insert(child_rel.clone()) {
                        queue.push_back((child_rel, canon_child, low.ends_with(".html")));
                    }
                }
            }
        }

        discovered.push((rel, abs, title, is_html));
    }

    let html_total = discovered.iter().filter(|x| x.3).count().max(1);
    let mut html_idx = 0usize;
    let mut sealed = Vec::with_capacity(discovered.len());
    for (rel, abs, title, is_html) in discovered {
        let idx = if is_html {
            html_idx += 1;
            html_idx
        } else {
            0
        };
        sealed.push(SealedNode {
            route: format!("/{rel}"),
            rel_path: rel,
            abs_path: abs,
            title,
            index_1based: idx,
            total_nodes: html_total,
        });
    }
    Ok(sealed)
}

pub fn mime_type_for_rel(rel_path: &str) -> &'static str {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".avif") {
        "image/avif"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else if lower.ends_with(".xml") {
        "application/xml; charset=utf-8"
    } else if lower.ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else if lower.ends_with(".webmanifest") {
        "application/manifest+json; charset=utf-8"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else {
        "application/octet-stream"
    }
}

fn is_allowed_static_web_asset(lower_name: &str) -> bool {
    if lower_name.ends_with(".map")
        || lower_name.ends_with(".ts")
        || lower_name.ends_with(".tsx")
        || lower_name.starts_with(".env")
        || lower_name == "_headers"
    {
        return false;
    }
    const EXTS: [&str; 21] = [
        ".html",
        ".htm",
        ".css",
        ".js",
        ".mjs",
        ".json",
        ".svg",
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".avif",
        ".gif",
        ".ico",
        ".woff2",
        ".woff",
        ".ttf",
        ".xml",
        ".txt",
        ".webmanifest",
        ".wasm",
    ];
    EXTS.iter().any(|ext| lower_name.ends_with(ext))
}

fn parse_root_wildcard_headers(root: &Path) -> Vec<(String, String)> {
    let hdr_path = root.join("_headers");
    if !hdr_path.is_file() || is_reparse_or_symlink(&hdr_path) {
        return Vec::new();
    }
    let Ok(content) = fs::read_to_string(&hdr_path) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut in_wildcard = false;
    for raw_ln in content.lines() {
        let trimmed = raw_ln.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !raw_ln.starts_with(' ') && !raw_ln.starts_with('\t') {
            in_wildcard = trimmed == "/*";
            continue;
        }
        if in_wildcard {
            if let Some((hk, hv)) = trimmed.split_once(':') {
                let k = hk.trim();
                let v = hv.trim();
                let kl = k.to_ascii_lowercase();
                if !k.is_empty()
                    && !v.is_empty()
                    && kl != "cache-control"
                    && kl != "content-length"
                    && kl != "transfer-encoding"
                {
                    out.push((k.to_string(), v.to_string()));
                }
            }
        }
    }
    out
}

fn resolve_default_static_entry(canon_root: &Path, explicit_entry: Option<&str>) -> Result<String, String> {
    if let Some(exp) = explicit_entry {
        let trimmed = exp.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.trim_start_matches("./").to_string());
        }
    }
    for cand in ["index.html", "hero.html", "README.html"] {
        if canon_root.join(cand).is_file() {
            return Ok(cand.to_string());
        }
    }
    let idx = scan_git_vault(canon_root)?;
    if let Some(first) = idx.html_files.first() {
        return Ok(first.rel_path.clone());
    }
    Err(format!(
        "No entry HTML document (index.html / hero.html / README.html) found in {}",
        canon_root.display()
    ))
}

fn collect_static_assets_recursive(
    canon_root: &Path,
    dir: &Path,
    out: &mut Vec<(String, PathBuf, String, bool)>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("Read static dir {}: {e}", dir.display()))?;
    for ent in entries.flatten() {
        let path = ent.path();
        if is_reparse_or_symlink(&path) {
            continue;
        }
        let name = ent.file_name().to_string_lossy().into_owned();
        if (name.starts_with('.') && name != ".well-known")
            || name == "target"
            || name == "node_modules"
            || name == "test-logs"
            || name == "showcase-logs"
            || name == "bin"
        {
            continue;
        }
        if path.is_dir() {
            if dir == canon_root && name == "src" {
                continue;
            }
            collect_static_assets_recursive(canon_root, &path, out)?;
        } else if path.is_file() {
            let lower_name = name.to_ascii_lowercase();
            if !is_allowed_static_web_asset(&lower_name) {
                continue;
            }
            if let Ok(canon_file) = fs::canonicalize(&path) {
                if !canon_file.starts_with(canon_root) {
                    continue;
                }
                if let Ok(rel_p) = canon_file.strip_prefix(canon_root) {
                    let rel = rel_p.to_string_lossy().replace('\\', "/");
                    let is_html = lower_name.ends_with(".html") || lower_name.ends_with(".htm");
                    let title = if is_html {
                        let text = fs::read_to_string(&canon_file).unwrap_or_default();
                        extract_html_title(&text, &name)
                    } else {
                        name
                    };
                    out.push((rel, canon_file, title, is_html));
                }
            }
        }
    }
    Ok(())
}

/// Crawls a static web build or HTML-TKG directory cleanly for multipurpose Briskli 2.0 serving.
pub fn crawl_static_dir_allowlist(
    root: &Path,
    explicit_entry: Option<&str>,
) -> Result<StaticDirAllowlist, String> {
    let canon_root = fs::canonicalize(root).map_err(|e| format!("Canonicalize root: {e}"))?;
    let entry_rel = resolve_default_static_entry(&canon_root, explicit_entry)?;
    let entry_abs = safe_resolve_relative(&canon_root, &entry_rel)?;
    let entry_norm = entry_abs
        .strip_prefix(&canon_root)
        .map_err(|_| "Entry outside root")?
        .to_string_lossy()
        .replace('\\', "/");

    let entry_bytes = fs::read(&entry_abs).map_err(|e| format!("Read static entry {entry_norm}: {e}"))?;
    let entry_low = String::from_utf8_lossy(&entry_bytes).to_ascii_lowercase();
    let is_tkg_airgap = canon_root.join("_assets").join("tkg.css").is_file()
        || (entry_low.contains("name=\"doc:id\"") && entry_low.contains("default-src 'none'"));

    let mut raw_items: Vec<(String, PathBuf, String, bool)> = Vec::new();
    collect_static_assets_recursive(&canon_root, &canon_root, &mut raw_items)?;
    raw_items.sort_by(|a, b| a.0.cmp(&b.0));

    // Move entry_norm to index 0 so nodes[0] is always the root '/' document.
    if let Some(pos) = raw_items.iter().position(|x| x.0 == entry_norm) {
        let entry_item = raw_items.remove(pos);
        raw_items.insert(0, entry_item);
    } else {
        let title = extract_html_title(&String::from_utf8_lossy(&entry_bytes), &entry_norm);
        raw_items.insert(0, (entry_norm.clone(), entry_abs, title, true));
    }

    if is_tkg_airgap {
        for (rel, abs, _, is_html) in &raw_items {
            if *is_html {
                let bytes = fs::read(abs).map_err(|e| format!("Read HTML-TKG node {rel}: {e}"))?;
                validate_airgap_html_safety(rel, &bytes)?;
            }
        }
    }

    let html_total = raw_items.iter().filter(|x| x.3).count().max(1);
    let mut html_idx = 0usize;
    let mut nodes = Vec::with_capacity(raw_items.len());
    for (rel, abs, title, is_html) in raw_items {
        let idx = if is_html {
            html_idx += 1;
            html_idx
        } else {
            0
        };
        nodes.push(SealedNode {
            route: format!("/{rel}"),
            rel_path: rel,
            abs_path: abs,
            title,
            index_1based: idx,
            total_nodes: html_total,
        });
    }

    Ok(StaticDirAllowlist {
        nodes,
        custom_headers: parse_root_wildcard_headers(&canon_root),
        is_tkg_airgap,
    })
}

fn extract_href_values(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(pos) = lower[search_from..].find("href=\"") {
        let val_start = search_from + pos + 6;
        if let Some(end_rel) = html[val_start..].find('"') {
            out.push(html[val_start..val_start + end_rel].to_string());
            search_from = val_start + end_rel + 1;
        } else {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_traversal_and_discovers_html() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!("briskli_vault_test_{uniq}"));
        fs::create_dir_all(tmp.join("sub")).unwrap();
        let doc = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Entry DAG</title><link rel=\"stylesheet\" href=\"sub/s.css\"></head><body><a href=\"sub/node2.html\">Node2</a></body></html>";
        let node2 = "<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>Node Two</title></head><body>ok</body></html>";
        fs::write(tmp.join("entry.html"), doc).unwrap();
        fs::write(tmp.join("sub/s.css"), "body{}").unwrap();
        fs::write(tmp.join("sub/node2.html"), node2).unwrap();

        assert!(safe_resolve_relative(&tmp, "../outside.html").is_err());
        assert!(safe_resolve_relative(&tmp, ".git/config").is_err());

        let nodes = crawl_dag_allowlist(&tmp, "entry.html").expect("crawl");
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0].title, "Entry DAG");
        assert_eq!(nodes[0].total_nodes, 2);

        let _ = fs::remove_dir_all(&tmp);
    }
}
