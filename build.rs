use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn has_openssl_libs(dir: &Path) -> bool {
    const NAMES: [&str; 6] = [
        "libssl.dll.a",
        "libssl.a",
        "libssl.so",
        "libssl.dylib",
        "ssl.lib",
        "libssl.lib",
    ];
    NAMES.iter().any(|name| dir.join(name).is_file())
}

fn find_openssl_lib_dir() -> Option<PathBuf> {
    if let Some(dir) = env::var_os("OPENSSL_LIB_DIR") {
        let p = PathBuf::from(dir);
        if p.is_dir() {
            return Some(p);
        }
    }

    if let Some(root) = env::var_os("OPENSSL_DIR") {
        let p = PathBuf::from(root).join("lib");
        if p.is_dir() && has_openssl_libs(&p) {
            return Some(p);
        }
    }

    let path_var = env::var_os("PATH")?;
    let exe_name = if cfg!(windows) { "openssl.exe" } else { "openssl" };
    for bin_dir in env::split_paths(&path_var) {
        if bin_dir.join(exe_name).is_file() {
            if let Some(prefix) = bin_dir.parent() {
                let candidate = prefix.join("lib");
                if candidate.is_dir() && has_openssl_libs(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn find_windows_openssl_dll(dll_name: &str, lib_dir: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = env::var_os("OPENSSL_BIN_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Some(root) = env::var_os("OPENSSL_DIR") {
        candidates.push(PathBuf::from(root).join("bin"));
    }
    if let Some(prefix) = lib_dir.parent() {
        candidates.push(prefix.join("bin"));
    }
    candidates.push(lib_dir.to_path_buf());
    if let Some(path_var) = env::var_os("PATH") {
        candidates.extend(env::split_paths(&path_var));
    }

    for dir in candidates {
        let candidate = dir.join(dll_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn stage_windows_openssl_dlls(lib_dir: &Path) {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if !lib_dir.join("libssl.dll.a").is_file() {
        return;
    }

    let profile_dir = env::var_os("OUT_DIR")
        .map(PathBuf::from)
        .and_then(|p| p.ancestors().nth(3).map(Path::to_path_buf));

    for dll_name in ["libcrypto-3-x64.dll", "libssl-3-x64.dll"] {
        match find_windows_openssl_dll(dll_name, lib_dir) {
            Some(src) => {
                if let Some(ref target_dir) = profile_dir {
                    let dst = target_dir.join(dll_name);
                    let src_len = fs::metadata(&src).map(|m| m.len()).ok();
                    let dst_len = fs::metadata(&dst).map(|m| m.len()).ok();
                    if src_len != dst_len || !dst.is_file() {
                        if let Err(e) = fs::copy(&src, &dst) {
                            println!(
                                "cargo:warning=Could not stage {dll_name} into {}: {e}",
                                target_dir.display()
                            );
                        }
                    }
                }
            }
            None => {
                println!(
                    "cargo:warning=OpenSSL dynamic import library found at {}, but {dll_name} was not discovered via OPENSSL_BIN_DIR, OPENSSL_DIR, or PATH",
                    lib_dir.display()
                );
            }
        }
    }
}

fn main() {
    println!("cargo:rerun-if-env-changed=OPENSSL_LIB_DIR");
    println!("cargo:rerun-if-env-changed=OPENSSL_DIR");
    println!("cargo:rerun-if-env-changed=OPENSSL_BIN_DIR");
    println!("cargo:rerun-if-env-changed=PATH");

    let lib_dir = find_openssl_lib_dir().expect(
        "Unable to locate OpenSSL 3.6+ native libraries via OPENSSL_LIB_DIR, OPENSSL_DIR, or PATH",
    );
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    println!("cargo:rustc-link-lib=ssl");
    println!("cargo:rustc-link-lib=crypto");
    stage_windows_openssl_dlls(&lib_dir);
}
