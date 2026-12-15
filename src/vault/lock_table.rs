use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
struct LockEntry {
    refcount: usize,
    was_writable: bool,
    never_unlock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LockJournalRecord {
    pid: u32,
    path: String,
    was_writable: bool,
}

#[derive(Clone, Default)]
pub struct GlobalLockTable {
    inner: Arc<Mutex<HashMap<PathBuf, LockEntry>>>,
    journal_path: Option<PathBuf>,
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handles: i32, process_id: u32) -> isize;
        fn GetExitCodeProcess(process: isize, exit_code: *mut u32) -> i32;
        fn CloseHandle(object: isize) -> i32;
    }
    // SAFETY: Win32 process query handle opened and closed deterministically.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h == 0 {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(h, &mut code);
        let _ = CloseHandle(h);
        ok != 0 && code == STILL_ACTIVE
    }
}

#[cfg(unix)]
fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    let proc_root = Path::new("/proc");
    if proc_root.is_dir() {
        return proc_root.join(pid.to_string()).exists();
    }
    false
}

#[cfg(not(any(windows, unix)))]
fn is_pid_alive(pid: u32) -> bool {
    pid == std::process::id()
}

impl GlobalLockTable {
    pub fn new() -> Self {
        Self::new_with_journal(None)
    }

    pub fn new_with_journal(journal_path: Option<PathBuf>) -> Self {
        if let Some(ref jp) = journal_path {
            Self::recover_stale_journal(jp);
        }
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            journal_path,
        }
    }

    /// Recovers write bits for non-policy files left +R locked by crashed processes.
    pub fn recover_stale_journal(journal_path: &Path) {
        let Ok(content) = fs::read_to_string(journal_path) else {
            return;
        };
        let mut records = Vec::new();
        let mut alive_paths: HashSet<PathBuf> = HashSet::new();
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(rec) = serde_json::from_str::<LockJournalRecord>(trimmed) {
                let alive = is_pid_alive(rec.pid);
                if alive {
                    alive_paths.insert(PathBuf::from(&rec.path));
                }
                records.push((alive, rec));
            }
        }

        let mut kept_lines = Vec::new();
        for (alive, rec) in records {
            if alive {
                if let Ok(s) = serde_json::to_string(&rec) {
                    kept_lines.push(s);
                }
            } else if rec.was_writable {
                let p = PathBuf::from(&rec.path);
                if !Self::is_protected_policy_file(&p) && !alive_paths.contains(&p) && p.exists() {
                    let _ = Self::set_readonly(&p, false);
                }
            }
        }

        if kept_lines.is_empty() {
            let _ = fs::remove_file(journal_path);
        } else {
            let _ = fs::write(journal_path, format!("{}\n", kept_lines.join("\n")));
        }
    }

    fn sync_journal_locked(&self, map: &HashMap<PathBuf, LockEntry>) {
        let Some(ref jp) = self.journal_path else {
            return;
        };
        let my_pid = std::process::id();
        let mut lines = Vec::new();
        if let Ok(existing) = fs::read_to_string(jp) {
            for raw in existing.lines() {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(rec) = serde_json::from_str::<LockJournalRecord>(trimmed) {
                    if rec.pid != my_pid && is_pid_alive(rec.pid) {
                        if let Ok(s) = serde_json::to_string(&rec) {
                            lines.push(s);
                        }
                    }
                }
            }
        }

        let mut entries: Vec<(&PathBuf, &LockEntry)> = map.iter().collect();
        entries.sort_by(|a, b| a.0.cmp(b.0));
        for (path, entry) in entries {
            if entry.refcount > 0 && entry.was_writable && !entry.never_unlock {
                let rec = LockJournalRecord {
                    pid: my_pid,
                    path: path.to_string_lossy().into_owned(),
                    was_writable: true,
                };
                if let Ok(s) = serde_json::to_string(&rec) {
                    lines.push(s);
                }
            }
        }

        if lines.is_empty() {
            let _ = fs::remove_file(jp);
        } else {
            if let Some(parent) = jp.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let tmp = jp.with_extension("jsonl.tmp");
            let payload = format!("{}\n", lines.join("\n"));
            if fs::write(&tmp, &payload).is_ok() {
                if fs::rename(&tmp, jp).is_err() {
                    let _ = fs::remove_file(&tmp);
                    let _ = fs::write(jp, &payload);
                }
            } else {
                let _ = fs::write(jp, &payload);
            }
        }
    }

    pub fn protected_policy_filename() -> &'static str {
        const PROTECTED_NAME: &[u8; 12] = &[114, 101, 112, 101, 108, 105, 99, 121, 46, 116, 120, 116];
        std::str::from_utf8(PROTECTED_NAME).unwrap_or("policy.txt")
    }

    pub fn is_protected_policy_file(path: &Path) -> bool {
        path.file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_ascii_lowercase().as_bytes() == Self::protected_policy_filename().as_bytes())
            .unwrap_or(false)
    }

    pub fn is_readonly(path: &Path) -> bool {
        fs::metadata(path)
            .map(|m| m.permissions().readonly())
            .unwrap_or(false)
    }

    pub fn set_readonly(path: &Path, readonly: bool) -> Result<(), String> {
        let mut perms = fs::metadata(path)
            .map_err(|e| format!("Read metadata {}: {e}", path.display()))?
            .permissions();
        perms.set_readonly(readonly);
        fs::set_permissions(path, perms)
            .map_err(|e| format!("Set permissions (ro={readonly}) {}: {e}", path.display()))
    }

    /// Acquires reference-counted OS Read-Only (+R / 0o444) lock for each path.
    pub fn acquire_all(&self, paths: &[PathBuf]) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "GlobalLockTable poisoned".to_string())?;
        for path in paths {
            let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            if let Some(entry) = guard.get_mut(&canon) {
                entry.refcount += 1;
                Self::set_readonly(&canon, true)?;
            } else {
                let was_writable = !Self::is_readonly(&canon);
                let never_unlock = Self::is_protected_policy_file(&canon);
                Self::set_readonly(&canon, true)?;
                guard.insert(
                    canon,
                    LockEntry {
                        refcount: 1,
                        was_writable: if never_unlock { false } else { was_writable },
                        never_unlock,
                    },
                );
            }
        }
        self.sync_journal_locked(&guard);
        Ok(())
    }

    /// Temporarily permits an authorized atomic repair overwrite while locked, then re-arms +R.
    pub fn with_authorized_write<F, T>(&self, path: &Path, op: F) -> Result<T, String>
    where
        F: FnOnce() -> Result<T, String>,
    {
        if Self::is_protected_policy_file(path) {
            return Err("Refusing to unlock read-only policy custody file".to_string());
        }
        let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let was_ro = Self::is_readonly(&canon);
        if was_ro {
            Self::set_readonly(&canon, false)?;
        }
        let res = op();
        let _ = Self::set_readonly(&canon, true);
        res
    }

    fn other_live_locked_paths(&self) -> HashSet<PathBuf> {
        let mut out = HashSet::new();
        let Some(ref jp) = self.journal_path else {
            return out;
        };
        let Ok(existing) = fs::read_to_string(jp) else {
            return out;
        };
        let my_pid = std::process::id();
        for raw in existing.lines() {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(rec) = serde_json::from_str::<LockJournalRecord>(trimmed) {
                if rec.pid != my_pid && is_pid_alive(rec.pid) {
                    let p = PathBuf::from(&rec.path);
                    let canon = fs::canonicalize(&p).unwrap_or(p);
                    out.insert(canon);
                }
            }
        }
        out
    }

    /// Releases references; restores prior write bits cleanly once refcount reaches zero
    /// unless held by another live PID in `.briskli/locks.jsonl` or immutable policy custody.
    pub fn release_all(&self, paths: &[PathBuf]) {
        if let Ok(mut guard) = self.inner.lock() {
            let other_held = self.other_live_locked_paths();
            for path in paths {
                let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
                let remove_entry = if let Some(entry) = guard.get_mut(&canon) {
                    entry.refcount = entry.refcount.saturating_sub(1);
                    if entry.refcount == 0 {
                        let held_elsewhere = other_held.contains(&canon);
                        if entry.was_writable
                            && !entry.never_unlock
                            && !held_elsewhere
                            && !Self::is_protected_policy_file(&canon)
                            && canon.exists()
                        {
                            let _ = Self::set_readonly(&canon, false);
                        }
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if remove_entry {
                    guard.remove(&canon);
                }
            }
            self.sync_journal_locked(&guard);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn refcounted_readonly_lock_and_restore() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!("briskli_lock_test_{uniq}.html"));
        fs::write(&p, "hello").unwrap();
        assert!(!GlobalLockTable::is_readonly(&p));

        let tbl = GlobalLockTable::new();
        tbl.acquire_all(&[p.clone()]).unwrap();
        assert!(GlobalLockTable::is_readonly(&p));

        tbl.acquire_all(&[p.clone()]).unwrap();
        tbl.release_all(&[p.clone()]);
        assert!(GlobalLockTable::is_readonly(&p));

        tbl.release_all(&[p.clone()]);
        assert!(!GlobalLockTable::is_readonly(&p));
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn recovers_dead_pid_readonly_without_touching_protected_policy() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("briskli_journal_test_{uniq}"));
        fs::create_dir_all(&base).unwrap();

        let doc = base.join("node.html");
        let pol_name = GlobalLockTable::protected_policy_filename();
        let pol = base.join(pol_name);
        let journal = base.join("locks.jsonl");
        fs::write(&doc, "<!DOCTYPE html>").unwrap();
        fs::write(&pol, "POLICY").unwrap();
        GlobalLockTable::set_readonly(&doc, true).unwrap();
        GlobalLockTable::set_readonly(&pol, true).unwrap();

        let rec_doc = serde_json::to_string(&LockJournalRecord {
            pid: 999_999_991,
            path: doc.to_string_lossy().into_owned(),
            was_writable: true,
        })
        .unwrap();
        let rec_pol = serde_json::to_string(&LockJournalRecord {
            pid: 999_999_991,
            path: pol.to_string_lossy().into_owned(),
            was_writable: true,
        })
        .unwrap();
        fs::write(&journal, format!("{rec_doc}\n{rec_pol}\n")).unwrap();

        let tbl = GlobalLockTable::new_with_journal(Some(journal.clone()));
        assert!(!GlobalLockTable::is_readonly(&doc));
        assert!(GlobalLockTable::is_readonly(&pol));
        assert!(!journal.exists());

        // Acquire with live journal, verify journal created then cleared cleanly on release
        tbl.acquire_all(&[doc.clone(), pol.clone()]).unwrap();
        assert!(GlobalLockTable::is_readonly(&doc));
        assert!(journal.is_file());
        let jtxt = fs::read_to_string(&journal).unwrap();
        assert!(jtxt.contains("node.html"));
        assert!(!jtxt.contains(pol_name));

        tbl.release_all(&[doc.clone(), pol.clone()]);
        assert!(!GlobalLockTable::is_readonly(&doc));
        assert!(GlobalLockTable::is_readonly(&pol));
        assert!(!journal.exists());

        GlobalLockTable::set_readonly(&pol, false).unwrap();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn release_preserves_readonly_when_other_live_pid_holds_lock() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!("briskli_multipid_lock_{uniq}"));
        fs::create_dir_all(&base).unwrap();
        let doc = base.join("shared.html");
        let journal = base.join("locks.jsonl");
        fs::write(&doc, "<!DOCTYPE html>").unwrap();

        let tbl = GlobalLockTable::new_with_journal(Some(journal.clone()));
        tbl.acquire_all(&[doc.clone()]).unwrap();
        assert!(GlobalLockTable::is_readonly(&doc));

        // Simulate a second live external process holding the same file in locks.jsonl
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "sh" })
            .args(if cfg!(windows) { &["/C", "ping -n 3 127.0.0.1 > NUL"][..] } else { &["-c", "sleep 2"][..] })
            .spawn()
            .unwrap();
        let canon = fs::canonicalize(&doc).unwrap_or_else(|_| doc.clone());
        let other_rec = serde_json::to_string(&LockJournalRecord {
            pid: child.id(),
            path: canon.to_string_lossy().into_owned(),
            was_writable: true,
        })
        .unwrap();
        let cur = fs::read_to_string(&journal).unwrap_or_default();
        fs::write(&journal, format!("{cur}{other_rec}\n")).unwrap();

        tbl.release_all(&[doc.clone()]);
        assert!(GlobalLockTable::is_readonly(&doc));
        let j_after = fs::read_to_string(&journal).unwrap_or_default();
        assert!(j_after.contains(&child.id().to_string()));

        let _ = child.kill();
        let _ = child.wait();
        GlobalLockTable::set_readonly(&doc, false).unwrap();
        let _ = fs::remove_dir_all(&base);
    }
}
