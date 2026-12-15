/**
 * Briskli 2.0 Out-of-Tree SQLite + SHA-384 CAS Vault (zero external deps).
 * Uses Node built-in `node:sqlite` (`DatabaseSync`) stored outside the project tree
 * under `<sidecar_data>/briskli/vaults/<projectSlug>/` so workspace git status
 * and MANIFEST.sha256 custody remain untouched.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const VALID_STATUSES = new Set(['open', 'sent', 'resolved']);
const MAX_PNG_BYTES = 14 * 1024 * 1024;
const dbCache = new Map();

export function normalizeStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_STATUSES.has(s) ? s : 'open';
}

export function decodePngDataUrl(dataUrl) {
  const raw = String(dataUrl || '');
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (!match) {
    throw new Error('Expected base64 image/png data URL');
  }
  const buf = Buffer.from(match[1], 'base64');
  if (!buf.length || buf.length > MAX_PNG_BYTES) {
    throw new Error('PNG payload size out of bounds');
  }
  // Verify 8-byte PNG signature
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG header signature');
  }
  return buf;
}

export function vaultDirsForRoot(dataDir, legacyNotesDir, slug) {
  const vaultRoot = join(dataDir, 'vaults', slug);
  const blobsDir = join(vaultRoot, 'blobs');
  const exportsDir = join(vaultRoot, 'exports');
  mkdirSync(blobsDir, { recursive: true });
  mkdirSync(exportsDir, { recursive: true });
  return {
    slug,
    vaultRoot,
    dbPath: join(vaultRoot, 'vault.sqlite'),
    blobsDir,
    exportsDir,
    legacyJsonPath: legacyNotesDir ? join(legacyNotesDir, 'portal-notes.json') : ''
  };
}

function getDb(dbPath) {
  if (dbCache.has(dbPath)) {
    return dbCache.get(dbPath);
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      doc TEXT NOT NULL DEFAULT '',
      section TEXT NOT NULL DEFAULT '',
      selector TEXT NOT NULL DEFAULT '',
      text_offset INTEGER NOT NULL DEFAULT -1,
      body_text_offset INTEGER NOT NULL DEFAULT -1,
      quote TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY,
      doc TEXT NOT NULL DEFAULT '',
      section TEXT NOT NULL DEFAULT '',
      selector TEXT NOT NULL DEFAULT '',
      text_offset INTEGER NOT NULL DEFAULT -1,
      body_text_offset INTEGER NOT NULL DEFAULT -1,
      quote TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS image_revisions (
      id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'paste',
      source_rel TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      original_hash TEXT NOT NULL,
      layer1_hash TEXT NOT NULL DEFAULT '',
      edited_hash TEXT NOT NULL,
      original_path TEXT NOT NULL,
      edited_path TEXT NOT NULL,
      has_censor_blocks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notes_status ON notes(status);
    CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status);
    CREATE INDEX IF NOT EXISTS idx_revisions_status ON image_revisions(status);
  `);
  dbCache.set(dbPath, db);
  return db;
}

function getMeta(db, key, fallback = null) {
  const row = db.prepare('SELECT value_json FROM kv_meta WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return fallback;
  }
}

function setMeta(db, key, value, nowIso) {
  db.prepare(`
    INSERT INTO kv_meta(key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value ?? null), nowIso);
}

function migrateLegacyJsonIfNeeded(db, legacyJsonPath) {
  if (!legacyJsonPath || !existsSync(legacyJsonPath)) return;
  const already = getMeta(db, 'migrated_portal_notes_v1', false);
  if (already) return;

  try {
    const parsed = JSON.parse(readFileSync(legacyJsonPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return;
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      const insertNote = db.prepare(`
        INSERT OR IGNORE INTO notes(id, doc, section, selector, text_offset, body_text_offset, quote, note, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of Array.isArray(parsed.notes) ? parsed.notes : []) {
        if (!n || !n.id) continue;
        insertNote.run(
          String(n.id),
          String(n.doc || ''),
          String(n.section || ''),
          String(n.selector || ''),
          Number.isFinite(n.textOffset) ? n.textOffset : -1,
          Number.isFinite(n.bodyTextOffset) ? n.bodyTextOffset : -1,
          String(n.quote || n.originalText || ''),
          String(n.note || n.proposedText || ''),
          normalizeStatus(n.status),
          String(n.createdAt || now),
          String(n.updatedAt || n.createdAt || now)
        );
      }

      const insertQuote = db.prepare(`
        INSERT OR IGNORE INTO quotes(id, doc, section, selector, text_offset, body_text_offset, quote, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const q of Array.isArray(parsed.quotes) ? parsed.quotes : []) {
        if (!q || !q.id) continue;
        insertQuote.run(
          String(q.id),
          String(q.doc || ''),
          String(q.section || ''),
          String(q.selector || ''),
          Number.isFinite(q.textOffset) ? q.textOffset : -1,
          Number.isFinite(q.bodyTextOffset) ? q.bodyTextOffset : -1,
          String(q.quote || ''),
          normalizeStatus(q.status),
          String(q.createdAt || now)
        );
      }

      if (parsed.placeholderValues && typeof parsed.placeholderValues === 'object') {
        setMeta(db, 'placeholderValues', parsed.placeholderValues, now);
      }
      if (parsed.signOff) {
        setMeta(db, 'signOff', parsed.signOff, now);
      }
      setMeta(db, 'migrated_portal_notes_v1', true, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch {
    // non-fatal migration error; retry on next load if JSON corrupted mid-write
  }
}

function mapNoteRow(r) {
  return {
    id: r.id,
    doc: r.doc,
    section: r.section,
    selector: r.selector,
    textOffset: r.text_offset,
    bodyTextOffset: r.body_text_offset,
    quote: r.quote,
    note: r.note,
    status: normalizeStatus(r.status),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapQuoteRow(r) {
  return {
    id: r.id,
    doc: r.doc,
    section: r.section,
    selector: r.selector,
    textOffset: r.text_offset,
    bodyTextOffset: r.body_text_offset,
    quote: r.quote,
    status: normalizeStatus(r.status),
    createdAt: r.created_at
  };
}

function mapRevisionRow(r) {
  return {
    id: r.id,
    parentId: r.parent_id,
    sourceType: r.source_type,
    sourceRel: r.source_rel,
    title: r.title,
    comment: r.comment,
    width: r.width,
    height: r.height,
    originalHash: r.original_hash,
    layer1Hash: r.layer1_hash,
    editedHash: r.edited_hash,
    originalPath: r.original_path,
    editedPath: r.edited_path,
    hasCensorBlocks: Boolean(r.has_censor_blocks),
    status: normalizeStatus(r.status),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export function loadVaultState(dataDir, legacyNotesDir, slug) {
  const dirs = vaultDirsForRoot(dataDir, legacyNotesDir, slug);
  const db = getDb(dirs.dbPath);
  migrateLegacyJsonIfNeeded(db, dirs.legacyJsonPath);

  const notes = db.prepare('SELECT * FROM notes ORDER BY created_at ASC, rowid ASC').all().map(mapNoteRow);
  const quotes = db.prepare('SELECT * FROM quotes ORDER BY created_at ASC, rowid ASC').all().map(mapQuoteRow);
  const imageRevisions = db
    .prepare('SELECT * FROM image_revisions ORDER BY created_at DESC, rowid DESC')
    .all()
    .map(mapRevisionRow);

  const placeholderValues = getMeta(db, 'placeholderValues', {}) || {};
  const signOff = getMeta(db, 'signOff', null);

  return {
    dbPath: dirs.dbPath,
    vaultRoot: dirs.vaultRoot,
    notes,
    quotes,
    placeholderValues,
    signOff,
    imageRevisions,
    counts: {
      notesOpen: notes.filter((n) => n.status === 'open').length,
      quotesOpen: quotes.filter((q) => q.status === 'open').length,
      imagesOpen: imageRevisions.filter((r) => r.status === 'open').length
    }
  };
}

export function saveVaultState(dataDir, legacyNotesDir, slug, nextState) {
  const dirs = vaultDirsForRoot(dataDir, legacyNotesDir, slug);
  const db = getDb(dirs.dbPath);
  migrateLegacyJsonIfNeeded(db, dirs.legacyJsonPath);

  const now = new Date().toISOString();
  const nextNotes = Array.isArray(nextState.notes) ? nextState.notes : [];
  const nextQuotes = Array.isArray(nextState.quotes) ? nextState.quotes : [];
  const placeholderValues =
    nextState.placeholderValues && typeof nextState.placeholderValues === 'object' ? nextState.placeholderValues : {};
  const signOff = nextState.signOff || null;

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM notes');
    const insNote = db.prepare(`
      INSERT INTO notes(id, doc, section, selector, text_offset, body_text_offset, quote, note, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const n of nextNotes) {
      if (!n || !n.id) continue;
      insNote.run(
        String(n.id),
        String(n.doc || ''),
        String(n.section || ''),
        String(n.selector || ''),
        Number.isFinite(n.textOffset) ? n.textOffset : -1,
        Number.isFinite(n.bodyTextOffset) ? n.bodyTextOffset : -1,
        String(n.quote || n.originalText || ''),
        String(n.note || n.proposedText || ''),
        normalizeStatus(n.status),
        String(n.createdAt || now),
        String(n.updatedAt || now)
      );
    }

    db.exec('DELETE FROM quotes');
    const insQuote = db.prepare(`
      INSERT INTO quotes(id, doc, section, selector, text_offset, body_text_offset, quote, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const q of nextQuotes) {
      if (!q || !q.id) continue;
      insQuote.run(
        String(q.id),
        String(q.doc || ''),
        String(q.section || ''),
        String(q.selector || ''),
        Number.isFinite(q.textOffset) ? q.textOffset : -1,
        Number.isFinite(q.bodyTextOffset) ? q.bodyTextOffset : -1,
        String(q.quote || ''),
        normalizeStatus(q.status),
        String(q.createdAt || now)
      );
    }

    setMeta(db, 'placeholderValues', placeholderValues, now);
    setMeta(db, 'signOff', signOff, now);
    setMeta(db, 'migrated_portal_notes_v1', true, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return loadVaultState(dataDir, legacyNotesDir, slug);
}

function writeCasBlob(blobsDir, pngBuf) {
  const hash = createHash('sha384').update(pngBuf).digest('hex');
  const fp = join(blobsDir, `${hash}.png`);
  if (!existsSync(fp)) {
    writeFileSync(fp, pngBuf);
  }
  return hash;
}

export function readCasBlobBuffer(dataDir, slug, sha384Hex) {
  const clean = String(sha384Hex || '').trim().toLowerCase();
  if (!/^[a-f0-9]{96}$/.test(clean)) {
    throw new Error('Invalid SHA-384 blob hash');
  }
  const { blobsDir } = vaultDirsForRoot(dataDir, '', slug);
  const target = resolve(blobsDir, `${clean}.png`);
  if (!target.startsWith(resolve(blobsDir)) || !existsSync(target)) {
    throw new Error('Blob not found in CAS vault');
  }
  return readFileSync(target);
}

export function saveImageRevision(dataDir, legacyNotesDir, slug, payload) {
  const dirs = vaultDirsForRoot(dataDir, legacyNotesDir, slug);
  const db = getDb(dirs.dbPath);
  const now = new Date().toISOString();

  const origBuf = decodePngDataUrl(payload.originalDataUrl);
  const editedBuf = decodePngDataUrl(payload.editedDataUrl || payload.originalDataUrl);
  const layer1Buf = payload.layer1DataUrl ? decodePngDataUrl(payload.layer1DataUrl) : null;

  const originalHash = writeCasBlob(dirs.blobsDir, origBuf);
  const editedHash = writeCasBlob(dirs.blobsDir, editedBuf);
  const layer1Hash = layer1Buf ? writeCasBlob(dirs.blobsDir, layer1Buf) : '';

  const revId = `rev-${Date.now().toString(36)}-${createHash('sha256').update(editedHash + now).digest('hex').slice(0, 6)}`;
  const originalPath = join(dirs.exportsDir, `${revId}_original.png`);
  const editedPath = join(dirs.exportsDir, `${revId}_edited.png`);

  // Materialize compact 2-image diff bundle for AI inspection
  writeFileSync(originalPath, origBuf);
  writeFileSync(editedPath, editedBuf);

  db.prepare(`
    INSERT INTO image_revisions(
      id, parent_id, source_type, source_rel, title, comment, width, height,
      original_hash, layer1_hash, edited_hash, original_path, edited_path,
      has_censor_blocks, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    revId,
    String(payload.parentId || ''),
    String(payload.sourceType || 'paste'),
    String(payload.sourceRel || ''),
    String(payload.title || 'Untitled Image').slice(0, 160),
    String(payload.comment || ''),
    Number.parseInt(String(payload.width || 0), 10) || 0,
    Number.parseInt(String(payload.height || 0), 10) || 0,
    originalHash,
    layer1Hash,
    editedHash,
    originalPath,
    editedPath,
    payload.hasCensorBlocks ? 1 : 0,
    normalizeStatus(payload.status || 'open'),
    now,
    now
  );

  const row = db.prepare('SELECT * FROM image_revisions WHERE id = ?').get(revId);
  return mapRevisionRow(row);
}

export function listImageRevisions(dataDir, legacyNotesDir, slug, statusFilter = 'all') {
  const dirs = vaultDirsForRoot(dataDir, legacyNotesDir, slug);
  const db = getDb(dirs.dbPath);
  const rows =
    statusFilter && VALID_STATUSES.has(statusFilter)
      ? db.prepare('SELECT * FROM image_revisions WHERE status = ? ORDER BY created_at DESC, rowid DESC').all(statusFilter)
      : db.prepare('SELECT * FROM image_revisions ORDER BY created_at DESC, rowid DESC').all();
  return rows.map(mapRevisionRow);
}

export function updateVaultItemsStatus(dataDir, legacyNotesDir, slug, { noteIds = [], quoteIds = [], revisionIds = [], status = 'sent' }) {
  const cleanStatus = normalizeStatus(status);
  const dirs = vaultDirsForRoot(dataDir, legacyNotesDir, slug);
  const db = getDb(dirs.dbPath);
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    const updNote = db.prepare('UPDATE notes SET status = ?, updated_at = ? WHERE id = ?');
    for (const id of Array.isArray(noteIds) ? noteIds : []) {
      if (id) updNote.run(cleanStatus, now, String(id));
    }
    const updQuote = db.prepare('UPDATE quotes SET status = ? WHERE id = ?');
    for (const id of Array.isArray(quoteIds) ? quoteIds : []) {
      if (id) updQuote.run(cleanStatus, String(id));
    }
    const updRev = db.prepare('UPDATE image_revisions SET status = ?, updated_at = ? WHERE id = ?');
    for (const id of Array.isArray(revisionIds) ? revisionIds : []) {
      if (id) updRev.run(cleanStatus, now, String(id));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return loadVaultState(dataDir, legacyNotesDir, slug);
}
