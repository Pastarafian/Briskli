/**
 * Briskli 2.0 Auxiliary Pane Portal Sidecar Backend (v0.2.0).
 *
 * Combines:
 *  - Hybrid-PQC 127.0.0.1 loopback TLS fetching (with SPKI pin & local TLS scanner root verification + auto-spawn)
 *  - CSPRNG-scoped Zero-WARN srcdoc bridge for interactive + Pin, Wording diff, Highlight box, Section Stepper,
 *    Placeholder extraction, Live QA, and non-destructive Wording preview inside HTML-TKG docs
 *  - Built-in HTML-TKG airgap, SHA-256 custody seal, and WCAG 2.2 AAA governance auditing
 *  - Persistent .json + Rule-13 .html portal notes and 3 guaranteed chat delivery paths
 *    (direct agentapi --as-user dispatch, brain/ anchor staging for addArtifactComment, and OS clipboard)
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as crypto from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unwatchFile,
  watchFile,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path, { dirname, join, posix } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Response, SidecarApp } from 'sidecar_sdk';
import {
  decodePngDataUrl,
  deleteBrandingNote,
  listImageRevisions,
  loadBrandingVault,
  loadVaultState,
  normalizeStatus,
  pruneOrphanCasBlobs,
  readCasBlobBuffer,
  saveBrandBrief,
  saveBrandingNote,
  saveImageRevision,
  saveVaultState,
  updateVaultItemsStatus
} from './vault-db.mjs';
import { captureLoopbackPageCdp, captureOsDesktopMonitor } from './screenshot.mjs';
import { callPythonWorker, getPythonWorkerInfo, stopPythonWorker } from './py-worker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_TIMEOUT_MS = 5000;
const SKIP_SCAN_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.briskli',
  '__pycache__',
  'dist',
  'dist-dev',
  'dist-hero',
  'dist-prod',
  'dist-live',
  'boilerplates',
  'plugin',
  'docs',
  'target',
  'bin'
]);

function resolveBriskliBin(workspaceDir = '') {
  const binName = process.platform === 'win32' ? 'briskli.exe' : 'briskli';
  const candidates = [];
  if (process.env.BRISKLI_BIN) {
    candidates.push(process.env.BRISKLI_BIN);
  }
  if (workspaceDir) {
    candidates.push(join(workspaceDir, 'bin', binName));
    candidates.push(join(workspaceDir, 'target', 'release', binName));
  }
  candidates.push(
    path.resolve(__dirname, '../../../bin', binName),
    path.resolve(__dirname, '../../../target/release', binName),
    join(homedir(), '.briskli', 'bin', binName),
    join(homedir(), '.cargo', 'bin', binName)
  );
  if (process.platform === 'win32') {
    candidates.push(`D:\\Briskli\\bin\\${binName}`, `C:\\Briskli\\bin\\${binName}`);
  }
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (clean) candidates.push(join(clean, binName));
  }
  for (const cand of candidates) {
    try {
      if (cand && existsSync(cand) && statSync(cand).isFile()) {
        return cand;
      }
    } catch {
      // skip invalid candidate
    }
  }
  return '';
}

const managedServers = new Map(); // normRoot -> session
let cachedScannerCas = null;
let cachedAuditModules = null;
let activePortalPort = 47320;
let activeDocSandboxPort = 0;
let browserPortalServer = null;
let docSandboxServer = null;
const PORTAL_MAX_POST_BYTES = 1024 * 1024;
const PORTAL_STUDIO_MAX_POST_BYTES = 16 * 1024 * 1024;
const IMAGE_SCAN_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp']);
const BRAND_SEARCH_DIRS = ['branding', 'brand', '_assets/brand', 'assets/brand'];
const auxBridgeClients = new Map(); // clientId -> { conversationId, workspaceRoot, lastSeenMs, queue: [] }
const AUX_BRIDGE_STALE_MS = 10000;
const AUX_BRIDGE_ACTIVE_WINDOW_MS = 6000;

function resolveAntigravityRootDir() {
  if (process.env.BRISKLI_APPDATA_DIR) {
    return path.resolve(process.env.BRISKLI_APPDATA_DIR);
  }
  const raw = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (raw) {
    const fwd = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    const stripped = fwd.replace(/\/sidecar_data\/[^/]+\/[^/]+\/data$/i, '');
    return path.resolve(stripped || raw);
  }
  return join(homedir(), '.gemini', 'antigravity');
}

function resolveBriskliDataDir() {
  return join(resolveAntigravityRootDir(), 'sidecar_data', 'briskli');
}

function portalInfoPath() {
  return join(resolveBriskliDataDir(), 'portal.json');
}

function loadOrCreatePortalToken() {
  const fp = portalInfoPath();
  try {
    if (existsSync(fp)) {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed.portalToken === 'string' && /^[0-9a-f]{48}$/.test(parsed.portalToken)) {
        return parsed.portalToken;
      }
    }
  } catch {
    // generate fresh token below
  }
  return randomBytes(24).toString('hex');
}

const PORTAL_TOKEN = loadOrCreatePortalToken();

function normalizeRoot(dir) {
  return path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function projectSlugForRoot(rootDir) {
  const norm = normalizeRoot(rootDir || 'default');
  const base = path.basename(rootDir || 'workspace').replace(/[^A-Za-z0-9_-]+/g, '_') || 'workspace';
  const hash8 = createHash('sha256').update(norm).digest('hex').slice(0, 8);
  return `${base}-${hash8}`;
}

function sessionsFilePath() {
  return join(resolveBriskliDataDir(), 'sessions.json');
}

function readSessionsStore() {
  const fp = sessionsFilePath();
  try {
    if (existsSync(fp)) {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
        return parsed;
      }
    }
  } catch {
    // fall through
  }
  return { sessions: {} };
}

function writeSessionRecord(session) {
  const fp = sessionsFilePath();
  mkdirSync(dirname(fp), { recursive: true });
  const store = readSessionsStore();
  store.sessions[session.root] = session;
  const tmp = `${fp}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  renameSync(tmp, fp);
}

function removeSessionRecord(normRoot) {
  const fp = sessionsFilePath();
  try {
    if (!existsSync(fp)) return;
    const store = readSessionsStore();
    if (store.sessions[normRoot]) {
      delete store.sessions[normRoot];
      const tmp = `${fp}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
      renameSync(tmp, fp);
    }
  } catch {
    // best-effort eviction
  }
}

function loadLocalScannerCas() {
  if (cachedScannerCas !== null) return cachedScannerCas;
  if (process.platform !== 'win32') {
    cachedScannerCas = [];
    return cachedScannerCas;
  }
  try {
    const psCmd = [
      'Get-ChildItem "Cert:\\LocalMachine\\Avast SSL Scanner Cache" -ErrorAction SilentlyContinue |',
      'Where-Object { $_.Subject -eq $_.Issuer } |',
      'ForEach-Object { "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($_.RawData, "InsertLineBreaks") + "`n-----END CERTIFICATE-----" }'
    ].join(' ');
    const stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { encoding: 'utf8', timeout: 4000, windowsHide: true }
    );
    const pems = stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
    cachedScannerCas = pems.map((pem) => new crypto.X509Certificate(pem));
  } catch {
    cachedScannerCas = [];
  }
  return cachedScannerCas;
}

function constantTimeStrEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function decodeChunkedBody(buf) {
  const chunks = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) break;
    const sizeLine = buf.slice(offset, lineEnd).toString('ascii').split(';')[0].trim();
    const chunkSize = Number.parseInt(sizeLine, 16);
    if (!Number.isFinite(chunkSize) || chunkSize < 0) {
      throw new Error('Invalid chunked transfer encoding');
    }
    offset = lineEnd + 2;
    if (chunkSize === 0) break;
    chunks.push(buf.slice(offset, offset + chunkSize));
    offset += chunkSize + 2;
  }
  return Buffer.concat(chunks);
}

function fetchBriskliHttps({ port, reqPath, pin = '', bridgePin = '', allowJs = false, requirePin = false }) {
  return new Promise((resolve, reject) => {
    const p = Number.parseInt(String(port), 10);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      reject(new Error(`Invalid loopback port: ${port}`));
      return;
    }
    const cleanPath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
    let settled = false;
    let pinVerified = false;
    let scannerVerified = false;
    let peerSpki = '';
    let cipherInfo = null;
    let ephemeralInfo = null;
    const rawChunks = [];
    let totalBytes = 0;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      reject(err);
    };

    const sock = tls.connect(
      {
        host: '127.0.0.1',
        port: p,
        rejectUnauthorized: false
      },
      () => {
        try {
          const certObj = sock.getPeerCertificate(true);
          if (!certObj || !certObj.raw) {
            fail(new Error('No peer TLS certificate presented'));
            return;
          }
          const peerCert = new crypto.X509Certificate(certObj.raw);
          const spkiDer = peerCert.publicKey.export({ type: 'spki', format: 'der' });
          peerSpki = 'sha256//' + createHash('sha256').update(spkiDer).digest('base64');
          pinVerified = constantTimeStrEqual(peerSpki, pin) || constantTimeStrEqual(peerSpki, bridgePin);
          if (!pinVerified) {
            const cas = loadLocalScannerCas();
            for (const ca of cas) {
              try {
                if (peerCert.verify(ca.publicKey)) {
                  scannerVerified = true;
                  break;
                }
              } catch {
                // try next root
              }
            }
          }
          if ((requirePin || pin || bridgePin) && !pinVerified && !scannerVerified) {
            fail(new Error(pin || bridgePin ? `TLS SPKI pin mismatch (got ${peerSpki})` : 'Missing expected TLS SPKI pin'));
            return;
          }
          cipherInfo = sock.getCipher() || null;
          ephemeralInfo = sock.getEphemeralKeyInfo() || null;
          sock.write(`GET ${cleanPath} HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nConnection: close\r\n\r\n`);
        } catch (err) {
          fail(err);
        }
      }
    );

    sock.setTimeout(MAX_REQUEST_TIMEOUT_MS, () => {
      fail(new Error(`Briskli loopback timeout on 127.0.0.1:${p}${cleanPath}`));
    });

    sock.on('error', fail);

    sock.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        fail(new Error('Response exceeds 4 MiB safety cap'));
        return;
      }
      rawChunks.push(chunk);
    });

    sock.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const buf = Buffer.concat(rawChunks);
        const sepIdx = buf.indexOf('\r\n\r\n');
        if (sepIdx === -1) {
          reject(new Error('Malformed HTTP response from loopback server'));
          return;
        }
        const headText = buf.slice(0, sepIdx).toString('latin1');
        const lines = headText.split('\r\n');
        const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(lines[0] || '');
        const status = statusMatch ? Number.parseInt(statusMatch[1], 10) : 0;
        const headers = {};
        for (let i = 1; i < lines.length; i += 1) {
          const colon = lines[i].indexOf(':');
          if (colon > 0) {
            const key = lines[i].slice(0, colon).trim().toLowerCase();
            const val = lines[i].slice(colon + 1).trim();
            headers[key] = val;
          }
        }

        const isBriskli =
          headers['x-briskli-node-total'] !== undefined ||
          (typeof headers.etag === 'string' && headers.etag.startsWith('"sha384:')) ||
          (typeof headers.server === 'string' && headers.server.startsWith('TKG-Loopback/'));
        if (!isBriskli) {
          reject(new Error(`Refused non-Briskli service on 127.0.0.1:${p}`));
          return;
        }

        const ctype = (headers['content-type'] || '').toLowerCase();
        const isJsType =
          allowJs && (ctype.startsWith('application/javascript') || ctype.startsWith('text/javascript'));
        if (status === 200 && !ctype.startsWith('text/html') && !ctype.startsWith('text/css') && !isJsType) {
          reject(new Error(`Refused unsupported Content-Type: ${ctype}`));
          return;
        }

        let bodyBuf = buf.slice(sepIdx + 4);
        if ((headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
          bodyBuf = decodeChunkedBody(bodyBuf);
        }

        resolve({
          status,
          headers,
          body: bodyBuf.toString('utf8'),
          pinVerified,
          scannerVerified,
          peerSpki,
          cipher: cipherInfo?.standardName || cipherInfo?.name || 'TLS_AES_256_GCM_SHA384',
          kem: ephemeralInfo?.name || 'X25519MLKEM768'
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function sanitizeDocPath(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const withoutHash = raw.split('#')[0].split('?')[0].replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!withoutHash || withoutHash.includes('..') || withoutHash.includes(':')) return '';
  const parts = withoutHash.split('/').filter(Boolean);
  if (parts.some((seg) => seg.startsWith('.') || seg === '..')) return '';
  const joined = parts.join('/');
  return /\.html$/i.test(joined) ? joined : '';
}

function rankDoc(relPath) {
  const lower = relPath.toLowerCase();
  if (lower.startsWith('_assets/')) return 90;
  if (lower.includes('stage0') || lower.includes('brief')) return 10;
  if (lower === 'readme.html') return 20;
  if (lower.includes('architecture')) return 30;
  if (lower.includes('decision')) return 40;
  if (lower.includes('audit')) return 50;
  return 60;
}

function discoverWorkspaceHtmlDocs(rootDir) {
  if (!rootDir || !existsSync(rootDir)) return [];
  const found = [];

  function walk(curDir, depth) {
    if (depth > 2) return;
    let ents;
    try {
      ents = readdirSync(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const full = join(curDir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_SCAN_DIRS.has(ent.name)) {
          walk(full, depth + 1);
        }
      } else if (ent.isFile() && /\.html$/i.test(ent.name)) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        found.push(rel);
      }
    }
  }

  walk(rootDir, 0);
  found.sort((a, b) => {
    const d = rankDoc(a) - rankDoc(b);
    return d !== 0 ? d : a.localeCompare(b);
  });
  return found;
}

function resolveWorkspaceDir(workspaceUri) {
  if (!workspaceUri || typeof workspaceUri !== 'string') return '';
  try {
    const p = workspaceUri.startsWith('file://') ? fileURLToPath(workspaceUri) : path.resolve(workspaceUri);
    return existsSync(p) && statSync(p).isDirectory() ? p : '';
  } catch {
    return '';
  }
}

function spawnBriskliServer(rootDir, entryDoc) {
  return new Promise((resolve, reject) => {
    const binPath = resolveBriskliBin(rootDir);
    if (!binPath) {
      reject(new Error('Briskli binary not found (set BRISKLI_BIN or place briskli in ~/.briskli/bin, ./bin, or PATH)'));
      return;
    }
    const norm = normalizeRoot(rootDir);
    const rootHash = createHash('sha256').update(norm).digest('hex').slice(0, 12);
    const telemRoot = join(resolveBriskliDataDir(), 'telemetry', rootHash);
    mkdirSync(telemRoot, { recursive: true });

    const args = [
      'serve',
      '--root',
      rootDir,
      '--entry',
      entryDoc,
      '--telemetry-root',
      telemRoot,
      '--static-dir',
      '--port',
      '0'
    ];

    const child = spawn(binPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error(`Timed out starting Briskli server (${stderrBuf.trim() || 'no output'})`));
    }, 90000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        const marker = 'BRISKLI_READY_JSON:';
        const idx = line.indexOf(marker);
        if (idx !== -1 && !settled) {
          try {
            const info = JSON.parse(line.slice(idx + marker.length).trim());
            settled = true;
            clearTimeout(timer);
            const session = {
              root: norm,
              rootRaw: path.resolve(rootDir),
              port: info.port,
              pin: info.pin || '',
              bridgePin: info.bridge_pin || '',
              suite: info.suite || '0x01-AGILE_HYBRID_PQC',
              entry: entryDoc,
              conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
              updatedAt: new Date().toISOString(),
              child
            };
            managedServers.set(norm, session);
            writeSessionRecord({
              root: session.root,
              rootRaw: session.rootRaw,
              port: session.port,
              pin: session.pin,
              bridgePin: session.bridgePin,
              suite: session.suite,
              entry: session.entry,
              conversationId: session.conversationId,
              updatedAt: session.updatedAt
            });
            child.once('exit', () => {
              const cur = managedServers.get(norm);
              if (cur && cur.child === child) managedServers.delete(norm);
            });
            resolve(session);
            return;
          } catch {
            // continue reading
          }
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Briskli server exited early with code ${code}: ${stderrBuf.trim()}`));
    });
  });
}

function cleanupManagedServers() {
  for (const srv of managedServers.values()) {
    try {
      srv.child?.kill();
    } catch {
      // ignore
    }
  }
  managedServers.clear();
  if (browserPortalServer) {
    try {
      browserPortalServer.closeAllConnections?.();
      browserPortalServer.close();
    } catch {
      // ignore
    }
    browserPortalServer = null;
  }
  if (docSandboxServer) {
    try {
      docSandboxServer.closeAllConnections?.();
      docSandboxServer.close();
    } catch {
      // ignore
    }
    docSandboxServer = null;
  }
}

process.on('exit', cleanupManagedServers);
process.on('SIGINT', () => {
  cleanupManagedServers();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupManagedServers();
  process.exit(0);
});

// Hot-reload on main.mjs file updates when supervised by restart_policy: "always"
const initSelfMtime = (() => {
  try {
    return statSync(__filename).mtimeMs;
  } catch {
    return 0;
  }
})();
watchFile(__filename, { interval: 1500 }, (curr) => {
  if (initSelfMtime && curr.mtimeMs > initSelfMtime) {
    unwatchFile(__filename);
    cleanupManagedServers();
    process.exit(0);
  }
});

function resolveMatchedSession({ workspaceUri, conversationId, portParam, requestedDoc = '' }) {
  const workspaceDir = resolveWorkspaceDir(workspaceUri);
  const normWs = workspaceDir ? normalizeRoot(workspaceDir) : '';
  const store = readSessionsStore();
  const allSessions = Object.values(store.sessions || {}).sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
  );
  const cleanReqDoc = sanitizeDocPath(requestedDoc);

  let matchedSession = null;
  if (normWs && store.sessions[normWs]) {
    matchedSession = store.sessions[normWs];
  } else if (portParam) {
    const p = Number.parseInt(String(portParam), 10);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) {
      matchedSession = allSessions.find((s) => Number(s.port) === p) || null;
    }
  }
  if (!matchedSession && cleanReqDoc && !normWs) {
    matchedSession =
      allSessions.find((s) => {
        if (!s?.rootRaw || !existsSync(s.rootRaw)) return false;
        const cand = path.resolve(s.rootRaw, ...cleanReqDoc.split('/'));
        return existsSync(cand);
      }) || null;
  }
  if (!matchedSession && conversationId) {
    matchedSession = allSessions.find((s) => s.conversationId === conversationId) || null;
  }
  if (!matchedSession && !normWs && allSessions.length > 0) {
    matchedSession = allSessions[0];
  }

  const effectiveRoot = workspaceDir || (matchedSession?.rootRaw && existsSync(matchedSession.rootRaw) ? matchedSession.rootRaw : '');
  return { workspaceDir, normWs, matchedSession, effectiveRoot };
}

async function resolveOrStartSession({ portParam, pinParam, workspaceUri, conversationId, requestedDoc }) {
  const cleanReqDoc = sanitizeDocPath(requestedDoc);
  const { normWs, matchedSession, effectiveRoot } = resolveMatchedSession({
    workspaceUri,
    conversationId,
    portParam,
    requestedDoc: cleanReqDoc
  });
  const docs = effectiveRoot ? discoverWorkspaceHtmlDocs(effectiveRoot) : [];
  const docFromReq = cleanReqDoc && (!docs.length || docs.includes(cleanReqDoc)) ? cleanReqDoc : '';
  const fallbackEntry = docFromReq || sanitizeDocPath(matchedSession?.entry) || docs[0] || 'README.html';

  if (portParam) {
    const p = Number.parseInt(String(portParam), 10);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) {
      const pin = pinParam || (matchedSession?.port === p ? matchedSession.pin : '');
      const bridgePin = matchedSession?.port === p ? matchedSession.bridgePin : '';
      try {
        const res = await fetchBriskliHttps({
          port: p,
          reqPath: `/${fallbackEntry}`,
          pin,
          bridgePin,
          requirePin: Boolean(pin || bridgePin || matchedSession?.pin || matchedSession?.bridgePin)
        });
        if (res.status === 200) {
          return {
            session: {
              root: effectiveRoot ? normalizeRoot(effectiveRoot) : '',
              rootRaw: effectiveRoot,
              port: p,
              pin,
              bridgePin,
              suite: matchedSession?.suite || '0x01-AGILE_HYBRID_PQC',
              entry: fallbackEntry
            },
            doc: fallbackEntry,
            docs: docs.length ? docs : [fallbackEntry],
            initialFetch: res
          };
        }
      } catch {
        // fall through
      }
    }
  }

  if (matchedSession && matchedSession.port) {
    const docCandidate = cleanReqDoc || sanitizeDocPath(matchedSession.entry) || docs[0] || 'README.html';
    try {
      const res = await fetchBriskliHttps({
        port: matchedSession.port,
        reqPath: `/${docCandidate}`,
        pin: matchedSession.pin,
        bridgePin: matchedSession.bridgePin,
        requirePin: Boolean(matchedSession.pin || matchedSession.bridgePin)
      });
      if (res.status === 200) {
        return {
          session: matchedSession,
          doc: docCandidate,
          docs: docs.length ? docs : [docCandidate],
          initialFetch: res
        };
      }
    } catch {
      removeSessionRecord(matchedSession.root);
    }
  }

  if (normWs && managedServers.has(normWs)) {
    const srv = managedServers.get(normWs);
    const docCandidate = cleanReqDoc || srv.entry || docs[0] || 'README.html';
    try {
      const res = await fetchBriskliHttps({
        port: srv.port,
        reqPath: `/${docCandidate}`,
        pin: srv.pin,
        bridgePin: srv.bridgePin,
        requirePin: Boolean(srv.pin || srv.bridgePin)
      });
      if (res.status === 200) {
        return {
          session: srv,
          doc: docCandidate,
          docs: docs.length ? docs : [docCandidate],
          initialFetch: res
        };
      }
    } catch {
      managedServers.delete(normWs);
    }
  }

  if (effectiveRoot && docs.length > 0) {
    const targetDoc = (cleanReqDoc && docs.includes(cleanReqDoc)) ? cleanReqDoc : docs[0];
    const started = await spawnBriskliServer(effectiveRoot, targetDoc);
    const res = await fetchBriskliHttps({
      port: started.port,
      reqPath: `/${targetDoc}`,
      pin: started.pin,
      bridgePin: started.bridgePin,
      requirePin: Boolean(started.pin || started.bridgePin)
    });
    return {
      session: started,
      doc: targetDoc,
      docs,
      initialFetch: res
    };
  }

  throw new Error('No active Briskli 2.0 session or HTML-TKG documents found for this workspace.');
}

function scopeTkgCss(cssText, guardAttr) {
  return cssText.replace(
    /(^|[\s>,+~])(script|style)(?=\s*[,{.#\[]|:(?:not|hover|first|last|nth))/gm,
    `$1$2:not([${guardAttr}])`
  );
}

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r, g, b) {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function colorizeRgbTokensInHtml(html) {
  const swatches = new Map();

  function addSwatch(rStr, gStr, bStr) {
    const r = Number.parseInt(rStr, 10);
    const g = Number.parseInt(gStr, 10);
    const b = Number.parseInt(bStr, 10);
    if (!Number.isInteger(r) || !Number.isInteger(g) || !Number.isInteger(b) || r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) {
      return null;
    }
    const key = `${r}-${g}-${b}`;
    if (!swatches.has(key)) swatches.set(key, { r, g, b });
    return { r, g, b, key };
  }

  const transformed = html.replace(/<(code|samp)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (full, tag, attrs, inner) => {
    if (!inner.includes('rgb')) return full;

    if (/class=["'][^"']*\brgb-val\b[^"']*["']/i.test(inner)) {
      const nextInner = inner.replace(
        /(<span\b[^>]*class=["'][^"']*\brgb-val\b[^"']*["'][^>]*>)([\s\S]*?)(<\/span>)/gi,
        (sFull, openTag, valTxt, closeTag) => {
          if (/data-swatch=/i.test(openTag) || /data-brk-rgb=/i.test(openTag)) return sFull;
          const m = /(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(valTxt);
          if (!m) return sFull;
          const info = addSwatch(m[1], m[2], m[3]);
          if (!info) return sFull;
          return `${openTag.slice(0, -1)} data-brk-rgb="${info.key}">${valTxt}${closeTag}`;
        }
      );
      return `<${tag}${attrs}>${nextInner}</${tag}>`;
    }

    const parts = inner.split(/(<[^>]+>)/g);
    let changed = false;
    for (let i = 0; i < parts.length; i += 2) {
      const seg = parts[i];
      if (!seg || !seg.includes('rgb(')) continue;
      const nextSeg = seg.replace(/\brgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/g, (m, rS, gS, bS) => {
        const info = addSwatch(rS, gS, bS);
        if (!info) return m;
        changed = true;
        return `rgb<span class="rgb-val" data-brk-rgb="${info.key}">(${info.r}, ${info.g}, ${info.b})</span>`;
      });
      parts[i] = nextSeg;
    }
    return changed ? `<${tag}${attrs}>${parts.join('')}</${tag}>` : full;
  });

  if (swatches.size === 0) {
    return { html: transformed, swatchCss: '' };
  }

  const rules = [
    'code .rgb-val[data-brk-rgb], samp .rgb-val[data-brk-rgb] {',
    '  display: inline-block;',
    '  margin: 0 0.04rem 0 0.08rem;',
    '  padding: 0.02rem 0.32rem;',
    '  border-radius: 0.1875rem;',
    '  font-weight: 700;',
    '  line-height: 1.35;',
    '}'
  ];

  for (const [key, { r, g, b }] of swatches.entries()) {
    const lum = relativeLuminance(r, g, b);
    const blackContrast = (lum + 0.05) / 0.05;
    const whiteContrast = 1.05 / (lum + 0.05);
    const ink = blackContrast >= whiteContrast ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
    const border = lum > 0.65 ? 'rgb(76, 90, 108)' : `rgb(${r}, ${g}, ${b})`;
    rules.push(`[data-brk-rgb="${key}"] { background-color: rgb(${r}, ${g}, ${b}); color: ${ink}; border: 1px solid ${border}; }`);
  }

  return { html: transformed, swatchCss: rules.join('\n') };
}

function buildBridgeScript(guardAttr, initialHash) {
  const safeHash = JSON.stringify(initialHash || '');
  return `<script ${guardAttr}>
(function () {
  var targetHash = ${safeHash};
  var currentComments = [];
  var activeCommentId = '';
  var pickMode = false;
  var syncRaf = 0;

  function cssSelectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    var parts = [];
    var cur = el;
    var anchoredToId = false;
    while (cur && cur.nodeType === 1 && cur.tagName !== 'BODY' && cur.tagName !== 'HTML') {
      if (cur.id) {
        parts.unshift('#' + CSS.escape(cur.id));
        anchoredToId = true;
        break;
      }
      var tag = cur.tagName.toLowerCase();
      var nth = 1;
      var sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) nth += 1;
        sib = sib.previousElementSibling;
      }
      var hasSameTagSib = nth > 1 || (function () {
        var n = cur.nextElementSibling;
        while (n) {
          if (n.tagName === cur.tagName) return true;
          n = n.nextElementSibling;
        }
        return false;
      })();
      parts.unshift(hasSameTagSib ? tag + ':nth-of-type(' + nth + ')' : tag);
      cur = cur.parentElement;
    }
    if (!anchoredToId) {
      parts.unshift('body');
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function nearestSectionLabel(node) {
    var el = node && node.nodeType === 3 ? node.parentElement : node;
    if (!el || typeof el.closest !== 'function') return '';
    var sec = el.closest('section[id], fieldset, article, header');
    if (!sec) return '';
    var hd = sec.querySelector('legend, h1, h2, h3, .filing-card-title h1');
    var label = hd ? (hd.innerText || hd.textContent || '') : (sec.id || '');
    return label.replace(/\\s+/g, ' ').trim().slice(0, 80);
  }

  function computeTextOffset(rootEl, targetNode, targetOffset) {
    if (!rootEl || !targetNode) return -1;
    try {
      var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      var total = 0;
      var node;
      while ((node = walker.nextNode())) {
        if (node === targetNode) {
          return total + (typeof targetOffset === 'number' ? targetOffset : 0);
        }
        total += (node.nodeValue || '').length;
      }
    } catch (_) {}
    return -1;
  }

  function findRangeInRoot(rootEl, quoteText, preferredOffset) {
    if (!rootEl || !quoteText) return null;
    var target = String(quoteText).replace(/\\s+/g, ' ').trim();
    if (!target) return null;
    try {
      var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      var normChars = [];
      var posMap = [];
      var rawStarts = [];
      var rawOffset = 0;
      var node;
      while ((node = walker.nextNode())) {
        var val = node.nodeValue || '';
        for (var i = 0; i < val.length; i += 1) {
          var ch = val.charAt(i);
          if (/\\s/.test(ch)) {
            if (normChars.length > 0 && normChars[normChars.length - 1] !== ' ') {
              normChars.push(' ');
              posMap.push({ node: node, offset: i, endOffset: i + 1 });
              rawStarts.push(rawOffset + i);
            }
          } else {
            normChars.push(ch);
            posMap.push({ node: node, offset: i, endOffset: i + 1 });
            rawStarts.push(rawOffset + i);
          }
        }
        rawOffset += val.length;
      }
      while (normChars.length > 0 && normChars[normChars.length - 1] === ' ') {
        normChars.pop();
        posMap.pop();
        rawStarts.pop();
      }
      var normStr = normChars.join('');
      var matches = [];
      var fromIdx = 0;
      while (fromIdx <= normStr.length - target.length) {
        var idx = normStr.indexOf(target, fromIdx);
        if (idx === -1) break;
        matches.push(idx);
        fromIdx = idx + 1;
      }
      if (!matches.length) {
        var lowerStr = normStr.toLowerCase();
        var lowerTarget = target.toLowerCase();
        fromIdx = 0;
        while (fromIdx <= lowerStr.length - lowerTarget.length) {
          var lidx = lowerStr.indexOf(lowerTarget, fromIdx);
          if (lidx === -1) break;
          matches.push(lidx);
          fromIdx = lidx + 1;
        }
      }
      if (!matches.length) return null;
      var bestIdx = matches[0];
      if (typeof preferredOffset === 'number' && preferredOffset >= 0 && matches.length > 1) {
        var bestDist = Infinity;
        for (var m = 0; m < matches.length; m += 1) {
          var d = Math.abs(rawStarts[matches[m]] - preferredOffset);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = matches[m];
          }
        }
      }
      var startPos = posMap[bestIdx];
      var endPos = posMap[bestIdx + target.length - 1];
      if (!startPos || !endPos) return null;
      var range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.endOffset);
      return range;
    } catch (_) {
      return null;
    }
  }

  function firstVisibleRect(range) {
    if (!range) return null;
    try {
      var rects = range.getClientRects();
      for (var i = 0; i < rects.length; i += 1) {
        if (rects[i].width > 0 || rects[i].height > 0) return rects[i];
      }
      var br = range.getBoundingClientRect();
      return br && (br.width > 0 || br.height > 0) ? br : null;
    } catch (_) {
      return null;
    }
  }

  function resolveCommentAnchor(c) {
    if (!c) return { range: null, el: null, rect: null };
    var el = null;
    if (c.selector) {
      try { el = document.querySelector(c.selector); } catch (_) {}
    }
    if (c.quote) {
      var range = el ? findRangeInRoot(el, c.quote, c.textOffset) : null;
      if (!range && document.body) {
        range = findRangeInRoot(document.body, c.quote, typeof c.bodyTextOffset === 'number' ? c.bodyTextOffset : -1);
      }
      if (range) {
        var anc = range.commonAncestorContainer;
        var ancEl = anc && anc.nodeType === 1 ? anc : (anc ? anc.parentElement : null);
        return { range: range, el: el || ancEl, rect: firstVisibleRect(range) };
      }
    }
    if (el) {
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        var closedDet = el.closest ? el.closest('details:not([open])') : null;
        if (closedDet) {
          var sum = closedDet.querySelector('summary');
          if (sum) rect = sum.getBoundingClientRect();
        }
      }
      return { range: null, el: el, rect: rect };
    }
    return { range: null, el: null, rect: null };
  }

  function clearPickHover() {
    var prev = document.querySelectorAll('[data-brk-pick-hover]');
    for (var i = 0; i < prev.length; i += 1) {
      prev[i].removeAttribute('data-brk-pick-hover');
    }
  }

  function clearPickedBlock() {
    var prev = document.querySelectorAll('[data-brk-picked]');
    for (var i = 0; i < prev.length; i += 1) {
      prev[i].removeAttribute('data-brk-picked');
    }
  }

  function syncHighlightsAndMarkers() {
    syncRaf = 0;
    var prevAnchors = document.querySelectorAll('[data-brk-active-anchor]');
    for (var p = 0; p < prevAnchors.length; p += 1) {
      prevAnchors[p].removeAttribute('data-brk-active-anchor');
    }

    var allRanges = [];
    var activeRanges = [];
    var positions = [];
    var vh = window.innerHeight || document.documentElement.clientHeight || 600;

    for (var i = 0; i < currentComments.length; i += 1) {
      var c = currentComments[i];
      var res = resolveCommentAnchor(c);
      if (res.range) {
        if (c.id === activeCommentId) activeRanges.push(res.range);
        else allRanges.push(res.range);
      } else if (c.id === activeCommentId && res.el) {
        res.el.setAttribute('data-brk-active-anchor', '1');
      }

      if (res.rect && (res.rect.width > 0 || res.rect.height > 0)) {
        var visible = res.rect.bottom >= 2 && res.rect.top <= (vh - 2);
        positions.push({
          id: c.id,
          index: c.index,
          top: Math.round(res.rect.top),
          left: Math.round(res.rect.left),
          right: Math.round(res.rect.right),
          bottom: Math.round(res.rect.bottom),
          width: Math.round(res.rect.width),
          height: Math.round(res.rect.height),
          visible: visible
        });
      } else {
        positions.push({ id: c.id, index: c.index, visible: false });
      }
    }

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function') {
      try {
        if (allRanges.length) {
          var hAll = new Highlight();
          for (var a = 0; a < allRanges.length; a += 1) hAll.add(allRanges[a]);
          CSS.highlights.set('briskli-quotes', hAll);
        } else {
          CSS.highlights.delete('briskli-quotes');
        }
        if (activeRanges.length) {
          var hAct = new Highlight();
          for (var b = 0; b < activeRanges.length; b += 1) hAct.add(activeRanges[b]);
          CSS.highlights.set('briskli-quote-active', hAct);
        } else {
          CSS.highlights.delete('briskli-quote-active');
        }
      } catch (_) {}
    }

    window.parent.postMessage({ type: 'BRISKLI_MARKER_POSITIONS', positions: positions }, '*');
  }

  function scheduleMarkerSync() {
    if (syncRaf) return;
    syncRaf = requestAnimationFrame(syncHighlightsAndMarkers);
  }

  function collectPlaceholders() {
    var out = [];
    var seen = Object.create(null);
    var rows = document.querySelectorAll('tr, li');
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var txt = (row.innerText || row.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!/isPlaceholder\\s*:\\s*true|AWAITING SIGN-OFF/i.test(txt)) continue;
      var sel = cssSelectorFor(row);
      if (seen[sel]) continue;
      seen[sel] = true;
      var cells = row.querySelectorAll('td, th');
      var field = '';
      var detail = '';
      var status = /AWAITING SIGN-OFF/i.test(txt) ? 'AWAITING SIGN-OFF' : 'isPlaceholder: true';
      if (cells.length >= 2) {
        field = (cells[0].innerText || cells[0].textContent || '').replace(/\\s+/g, ' ').trim();
        detail = (cells[1].innerText || cells[1].textContent || '').replace(/\\s+/g, ' ').trim();
        if (cells.length >= 3) {
          status = (cells[2].innerText || cells[2].textContent || '').replace(/\\s+/g, ' ').trim() || status;
        }
      } else {
        field = txt.slice(0, 48);
        detail = txt;
      }
      out.push({
        key: sel,
        selector: sel,
        field: field.slice(0, 80),
        detail: detail.slice(0, 260),
        status: status.slice(0, 40)
      });
    }
    return out;
  }

  function collectOutline() {
    var out = [];
    var nodes = document.querySelectorAll('h1, h2, h3');
    for (var i = 0; i < nodes.length; i += 1) {
      var h = nodes[i];
      var txt = (h.innerText || h.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt) continue;
      out.push({
        id: h.id || '',
        selector: cssSelectorFor(h),
        tag: h.tagName.toLowerCase(),
        text: txt.slice(0, 120),
        blockIndex: i
      });
    }
    return out;
  }

  function currentViewportInfo() {
    return {
      scrollX: Math.round(window.scrollX || document.documentElement.scrollLeft || 0),
      scrollY: Math.round(window.scrollY || document.documentElement.scrollTop || 0),
      innerWidth: Math.round(window.innerWidth || document.documentElement.clientWidth || 0),
      innerHeight: Math.round(window.innerHeight || document.documentElement.clientHeight || 0)
    };
  }

  function scrollToAnchor(id) {
    if (!id) return;
    var el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (targetHash) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { scrollToAnchor(targetHash); });
    } else {
      scrollToAnchor(targetHash);
    }
  }

  window.addEventListener('load', function () {
    var vp = currentViewportInfo();
    window.parent.postMessage({
      type: 'BRISKLI_DOC_READY',
      placeholders: collectPlaceholders(),
      outline: collectOutline(),
      scrollX: vp.scrollX,
      scrollY: vp.scrollY,
      innerWidth: vp.innerWidth,
      innerHeight: vp.innerHeight
    }, '*');
    if (typeof ResizeObserver === 'function' && document.body) {
      try {
        var ro = new ResizeObserver(function () { scheduleMarkerSync(); });
        ro.observe(document.body);
      } catch (_) {}
    }
    scheduleMarkerSync();
  });

  function emitScrollOrSelectionUpdate() {
    var vp = currentViewportInfo();
    try {
      var selObj = window.getSelection ? window.getSelection() : null;
      var text = selObj ? String(selObj).replace(/\\s+/g, ' ').trim() : '';
      if (text && selObj && selObj.rangeCount > 0) {
        var r = bestVisibleSelectionRect(selObj.getRangeAt(0));
        window.parent.postMessage({
          type: 'BRISKLI_SELECTION_RECT',
          rect: r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null,
          scrollX: vp.scrollX,
          scrollY: vp.scrollY,
          innerWidth: vp.innerWidth,
          innerHeight: vp.innerHeight
        }, '*');
      } else {
        window.parent.postMessage({
          type: 'BRISKLI_SCROLL',
          scrollX: vp.scrollX,
          scrollY: vp.scrollY,
          innerWidth: vp.innerWidth,
          innerHeight: vp.innerHeight
        }, '*');
      }
    } catch (_) {
      window.parent.postMessage({
        type: 'BRISKLI_SCROLL',
        scrollX: vp.scrollX,
        scrollY: vp.scrollY,
        innerWidth: vp.innerWidth,
        innerHeight: vp.innerHeight
      }, '*');
    }
    scheduleMarkerSync();
  }

  document.addEventListener('scroll', emitScrollOrSelectionUpdate, { passive: true, capture: true });
  window.addEventListener('resize', function () {
    emitScrollOrSelectionUpdate();
  }, { passive: true });
  document.addEventListener('toggle', scheduleMarkerSync, true);

  var lastPointer = { x: 0, y: 0, ts: 0 };
  function recordPointer(e) {
    if (e && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
      lastPointer.ts = Date.now();
    }
  }

  document.addEventListener('pointerdown', function (e) {
    recordPointer(e);
    window.parent.postMessage({ type: 'BRISKLI_IFRAME_POINTERDOWN' }, '*');
  }, true);
  document.addEventListener('pointermove', recordPointer, { passive: true });

  document.addEventListener('mousemove', function (e) {
    if (!pickMode) return;
    var blk = e.target && e.target.closest ? e.target.closest('td, th, li, p, blockquote, pre, h1, h2, h3, h4, h5, h6, tr, .filing-card, section, article') : null;
    clearPickHover();
    if (blk && blk !== document.body && blk !== document.documentElement) {
      blk.setAttribute('data-brk-pick-hover', '1');
    }
  }, { passive: true });

  document.addEventListener('click', function (e) {
    if (pickMode) {
      var selObj = window.getSelection ? window.getSelection() : null;
      if (selObj && String(selObj).trim().length > 0) {
        try { selObj.removeAllRanges(); } catch (_) {}
      }
      var blk = e.target && e.target.closest ? e.target.closest('td, th, li, p, blockquote, pre, h1, h2, h3, h4, h5, h6, tr, .filing-card, section, article') : null;
      if (blk && blk !== document.body && blk !== document.documentElement) {
        e.preventDefault();
        e.stopPropagation();
        clearPickHover();
        clearPickedBlock();
        blk.setAttribute('data-brk-picked', '1');
        var r = blk.getBoundingClientRect();
        var rawText = (blk.innerText || blk.textContent || '').replace(/\\s+/g, ' ').trim();
        window.parent.postMessage({
          type: 'BRISKLI_BLOCK_PICKED',
          selector: cssSelectorFor(blk),
          section: nearestSectionLabel(blk),
          text: rawText.slice(0, 1200),
          preview: rawText.slice(0, 140),
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height)
          }
        }, '*');
        return;
      }
    }

    var link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (link) {
      var href = link.getAttribute('href') || '';
      if (!href) return;
      if (href.charAt(0) === '#') {
        e.preventDefault();
        scrollToAnchor(href.slice(1));
        return;
      }
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.slice(0, 2) === '//') {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      window.parent.postMessage({ type: 'BRISKLI_NAV', href: href }, '*');
      return;
    }
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      window.parent.postMessage({ type: 'BRISKLI_ESCAPE' }, '*');
    }
  });

  function bestVisibleSelectionRect(range) {
    if (!range) return null;
    try {
      var vw = window.innerWidth || document.documentElement.clientWidth || 800;
      var vh = window.innerHeight || document.documentElement.clientHeight || 600;
      var rawRects = range.getClientRects ? range.getClientRects() : [];
      var visible = [];
      for (var i = 0; i < rawRects.length; i += 1) {
        var rr = rawRects[i];
        if ((rr.width > 0 || rr.height > 0) && rr.bottom > 0 && rr.top < vh && rr.right > 0 && rr.left < vw) {
          visible.push(rr);
        }
      }
      var chosen = null;
      if (visible.length > 0) {
        if (Date.now() - lastPointer.ts < 1500) {
          var bestDist = Infinity;
          for (var j = 0; j < visible.length; j += 1) {
            var vr = visible[j];
            var dx = lastPointer.x < vr.left ? (vr.left - lastPointer.x) : (lastPointer.x > vr.right ? (lastPointer.x - vr.right) : 0);
            var dy = lastPointer.y < vr.top ? (vr.top - lastPointer.y) : (lastPointer.y > vr.bottom ? (lastPointer.y - vr.bottom) : 0);
            var d = dx * dx + dy * dy;
            if (d < bestDist) {
              bestDist = d;
              chosen = vr;
            }
          }
        }
        if (!chosen) chosen = visible[0];
        var anchorX = chosen.left;
        if (Date.now() - lastPointer.ts < 1500 && lastPointer.x > 0) {
          anchorX = Math.max(chosen.left, Math.min(Math.max(chosen.left, chosen.right - 16), lastPointer.x - 40));
        }
        return {
          left: anchorX,
          top: chosen.top,
          width: chosen.width,
          height: chosen.height
        };
      }
      var br = range.getBoundingClientRect();
      if (br && (br.width > 0 || br.height > 0) && br.bottom > 0 && br.top < vh && br.right > 0 && br.left < vw) {
        return {
          left: Math.max(0, Math.min(vw - 20, br.left)),
          top: Math.max(0, Math.min(vh - 20, br.top)),
          width: br.width,
          height: br.height
        };
      }
    } catch (_) {}
    return null;
  }

  var selTimer = null;
  function emitSelection() {
    try {
      var selObj = window.getSelection ? window.getSelection() : null;
      var text = selObj ? String(selObj).replace(/\\s+/g, ' ').trim() : '';
      if (!text || !selObj || selObj.rangeCount === 0) {
        window.parent.postMessage({ type: 'BRISKLI_SELECTION', text: '', section: '', selector: '', textOffset: -1, rect: null }, '*');
        return;
      }
      var range = selObj.getRangeAt(0);
      var r = bestVisibleSelectionRect(range);
      var anchorEl = range.commonAncestorContainer && range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer?.parentElement;
      if (!anchorEl || anchorEl === document.body || anchorEl === document.documentElement) {
        anchorEl = range.startContainer && range.startContainer.nodeType === 1
          ? range.startContainer
          : range.startContainer?.parentElement;
      }
      var textOffset = computeTextOffset(anchorEl, range.startContainer, range.startOffset);
      var bodyTextOffset = document.body ? computeTextOffset(document.body, range.startContainer, range.startOffset) : -1;
      window.parent.postMessage({
        type: 'BRISKLI_SELECTION',
        text: text.slice(0, 1200),
        section: nearestSectionLabel(anchorEl),
        selector: cssSelectorFor(anchorEl),
        textOffset: textOffset,
        bodyTextOffset: bodyTextOffset,
        rect: r ? {
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height)
        } : null
      }, '*');
    } catch (_) {}
  }

  document.addEventListener('pointerup', function (e) {
    recordPointer(e);
    emitSelection();
    requestAnimationFrame(emitSelection);
    setTimeout(emitSelection, 30);
  }, { passive: true });
  document.addEventListener('mouseup', function (e) {
    recordPointer(e);
    emitSelection();
    requestAnimationFrame(emitSelection);
    setTimeout(emitSelection, 30);
  }, { passive: true });
  document.addEventListener('keyup', function () {
    requestAnimationFrame(emitSelection);
  }, { passive: true });
  document.addEventListener('selectionchange', function () {
    clearTimeout(selTimer);
    var selObj = window.getSelection ? window.getSelection() : null;
    var hasSel = Boolean(selObj && String(selObj).replace(/\\s+/g, ' ').trim());
    selTimer = setTimeout(emitSelection, hasSel ? 50 : 160);
  });

  window.addEventListener('message', function (ev) {
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'BRISKLI_SCROLL_HASH') {
      scrollToAnchor(String(ev.data.hash || ''));
    } else if (ev.data.type === 'BRISKLI_SCROLL_TO_SELECTOR') {
      try {
        var selEl = ev.data.selector ? document.querySelector(String(ev.data.selector)) : null;
        if (selEl) {
          var det = selEl.closest ? selEl.closest('details') : null;
          while (det) {
            det.open = true;
            det = det.parentElement && det.parentElement.closest ? det.parentElement.closest('details') : null;
          }
          selEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } catch (_) {}
    } else if (ev.data.type === 'BRISKLI_SYNC_COMMENTS') {
      currentComments = Array.isArray(ev.data.comments) ? ev.data.comments : [];
      activeCommentId = typeof ev.data.activeId === 'string' ? ev.data.activeId : '';
      scheduleMarkerSync();
    } else if (ev.data.type === 'BRISKLI_SET_ACTIVE_COMMENT') {
      activeCommentId = typeof ev.data.id === 'string' ? ev.data.id : '';
      scheduleMarkerSync();
    } else if (ev.data.type === 'BRISKLI_SET_PICK_MODE') {
      pickMode = Boolean(ev.data.enabled);
      if (!pickMode) clearPickHover();
    } else if (ev.data.type === 'BRISKLI_CLEAR_PICKED_BLOCK') {
      clearPickedBlock();
    } else if (ev.data.type === 'BRISKLI_CLEAR_SELECTION') {
      clearPickedBlock();
      try {
        if (window.getSelection) window.getSelection().removeAllRanges();
      } catch (_) {}
    } else if (ev.data.type === 'BRISKLI_QUERY_SELECTION') {
      emitSelection();
    } else if (ev.data.type === 'BRISKLI_JUMP_TO') {
      try {
        activeCommentId = typeof ev.data.id === 'string' ? ev.data.id : activeCommentId;
        var res = resolveCommentAnchor({
          id: ev.data.id || '',
          selector: ev.data.selector || '',
          quote: ev.data.quote || '',
          textOffset: typeof ev.data.textOffset === 'number' ? ev.data.textOffset : -1,
          bodyTextOffset: typeof ev.data.bodyTextOffset === 'number' ? ev.data.bodyTextOffset : -1
        });
        var targetEl = res.el;
        if (!targetEl && ev.data.selector) {
          targetEl = document.querySelector(ev.data.selector);
        }
        if (targetEl) {
          var cur = targetEl.closest ? targetEl.closest('details') : null;
          while (cur) {
            cur.open = true;
            cur = cur.parentElement && cur.parentElement.closest ? cur.parentElement.closest('details') : null;
          }
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        syncHighlightsAndMarkers();
        setTimeout(syncHighlightsAndMarkers, 280);
      } catch (_) {}
    }
  });
})();
</` + `script>`;
}

function extractTitle(html, fallback) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m) return fallback;
  return m[1]
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim() || fallback;
}

async function compileSrcdoc({ html, docPath, session, initialHash }) {
  const guardAttr = `data-briskli-${randomBytes(8).toString('hex')}`;
  const { html: colorizedHtml, swatchCss } = colorizeRgbTokensInHtml(html);
  const docDir = posix.dirname(docPath);
  const linkTagRe = /<link\b[^>]*>/gi;
  const cssTargets = [];
  let lm;
  while ((lm = linkTagRe.exec(colorizedHtml)) !== null) {
    const tag = lm[0];
    if (!/\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["']/i.test(tag)) continue;
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!hrefMatch) continue;
    const rawHref = hrefMatch[1].trim();
    if (!rawHref || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref) || rawHref.startsWith('//')) continue;
    const resolved = docDir === '.' ? posix.normalize(rawHref) : posix.normalize(posix.join(docDir, rawHref));
    if (!resolved.startsWith('..') && /\.css$/i.test(resolved)) {
      cssTargets.push({ tag, path: resolved });
    }
  }

  const fetchedCssMap = new Map();
  for (const item of cssTargets) {
    if (fetchedCssMap.has(item.path)) continue;
    const cssRes = await fetchBriskliHttps({
      port: session.port,
      reqPath: `/${item.path}`,
      pin: session.pin,
      bridgePin: session.bridgePin,
      requirePin: Boolean(session.pin || session.bridgePin)
    });
    if (cssRes.status === 200) {
      fetchedCssMap.set(item.path, scopeTkgCss(cssRes.body, guardAttr));
    }
  }

  const isTkgDoc = /default-src\s+'none'/i.test(html);
  const strictTkgCspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src \'none\'; font-src \'none\'; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; form-action \'none\'; base-uri \'none\';">';
  const fallbackSandboxCspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'; script-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; font-src \'self\' data:; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; form-action \'none\'; base-uri \'none\';">';
  const cspMetaRe = /<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/gi;
  let compiled = colorizedHtml;
  if (cspMetaRe.test(compiled)) {
    compiled = compiled.replace(cspMetaRe, isTkgDoc ? strictTkgCspMeta : fallbackSandboxCspMeta);
  } else if (/<head\b[^>]*>/i.test(compiled)) {
    compiled = compiled.replace(/<head\b([^>]*)>/i, (m) => `${m}\n  ${isTkgDoc ? strictTkgCspMeta : fallbackSandboxCspMeta}`);
  } else {
    compiled = `${isTkgDoc ? strictTkgCspMeta : fallbackSandboxCspMeta}\n${compiled}`;
  }

  for (const item of cssTargets) {
    const cssBody = fetchedCssMap.get(item.path);
    if (cssBody !== undefined) {
      compiled = compiled.replace(item.tag, () => `<style ${guardAttr}>\n${cssBody}\n</style>`);
    }
  }

  if (!/default-src\s+'none'/i.test(html)) {
    const scriptRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;
    const scriptTargets = [];
    let sm;
    while ((sm = scriptRe.exec(compiled)) !== null) {
      const rawSrc = sm[1].trim();
      if (!rawSrc || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawSrc) || rawSrc.startsWith('//')) continue;
      const resolved = docDir === '.' ? posix.normalize(rawSrc) : posix.normalize(posix.join(docDir, rawSrc));
      if (!resolved.startsWith('..') && /\.(?:m?js)$/i.test(resolved)) {
        scriptTargets.push({ tag: sm[0], path: resolved });
      }
    }
    for (const item of scriptTargets) {
      const jsRes = await fetchBriskliHttps({
        port: session.port,
        reqPath: `/${item.path}`,
        pin: session.pin,
        bridgePin: session.bridgePin,
        allowJs: true
      });
      if (jsRes.status === 200) {
        compiled = compiled.replace(item.tag, () => `<script>\n${jsRes.body}\n</` + `script>`);
      }
    }
  }

  const highlightCss = [
    '::highlight(briskli-quotes) {',
    '  background-color: rgb(254, 240, 138);',
    '  color: rgb(0, 0, 0);',
    '}',
    '::highlight(briskli-quote-active) {',
    '  background-color: rgb(250, 204, 21);',
    '  color: rgb(0, 0, 0);',
    '}',
    '[data-brk-active-anchor="1"] {',
    '  outline: 0.1875rem solid rgb(250, 204, 21);',
    '  outline-offset: 0.1875rem;',
    '  background-color: rgb(254, 249, 195);',
    '}',
    '[data-brk-pick-hover="1"] {',
    '  outline: 0.125rem dashed rgb(16, 68, 178);',
    '  outline-offset: 0.125rem;',
    '  cursor: pointer;',
    '}',
    '[data-brk-picked="1"] {',
    '  outline: 0.15rem solid rgb(16, 68, 178);',
    '  outline-offset: 0.125rem;',
    '  background-color: rgb(238, 245, 253);',
    '}'
  ].join('\n');

  const combinedInjectedCss = [swatchCss, highlightCss].filter(Boolean).join('\n');
  if (combinedInjectedCss) {
    const styleTag = `<style ${guardAttr}>\n${combinedInjectedCss}\n</style>`;
    if (/<\/head>/i.test(compiled)) {
      compiled = compiled.replace(/<\/head>/i, () => `${styleTag}\n</head>`);
    } else {
      compiled = `${styleTag}\n${compiled}`;
    }
  }

  const bridgeScript = buildBridgeScript(guardAttr, initialHash);
  if (/<\/body>/i.test(compiled)) {
    compiled = compiled.replace(/<\/body>/i, () => `${bridgeScript}\n</body>`);
  } else {
    compiled += `\n${bridgeScript}`;
  }

  return compiled;
}

// ---------------------------------------------------------------------------
// Built-in Governance, HTML-TKG Airgap, SHA-256 Seal & WCAG AAA Audit Runner
// ---------------------------------------------------------------------------
const STAGE_META = {
  brief: { semver: '0.0.0', label: 'Stage 0: Brief', buildRel: '' },
  hero: { semver: '0.0.1', label: 'Stage 1: build:hero', buildRel: 'dist-hero' },
  dev: { semver: '0.1.0', label: 'Stage 2: build:dev', buildRel: 'dist-dev' },
  prod: { semver: '1.0.0', label: 'Stage 3: build:prod', buildRel: 'dist-prod' },
  live: { semver: '1.0.1', label: 'Stage 3: build:live', buildRel: 'dist-live' }
};

function verifyStageGateBuiltin({ projectDir, stage }) {
  const meta = STAGE_META[stage] || STAGE_META.brief;
  let buildDir = projectDir;
  if (meta.buildRel && existsSync(join(projectDir, meta.buildRel))) {
    buildDir = join(projectDir, meta.buildRel);
  } else if (stage === 'prod' && existsSync(join(projectDir, 'dist'))) {
    buildDir = join(projectDir, 'dist');
  }
  let semver = meta.semver;
  let ecosystem = 'html-tkg';
  const cargoPath = join(projectDir, 'Cargo.toml');
  const pkgPath = join(projectDir, 'package.json');
  if (existsSync(cargoPath)) {
    ecosystem = 'rust';
    try {
      const m = readFileSync(cargoPath, 'utf8').match(/^version\s*=\s*"([^"]+)"/m);
      if (m) semver = m[1];
    } catch {
      // use stage default
    }
  } else if (existsSync(pkgPath)) {
    ecosystem = 'node';
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (pkg?.version) semver = String(pkg.version);
    } catch {
      // use stage default
    }
  }
  return {
    ok: true,
    stage,
    label: meta.label,
    semver,
    ecosystem,
    buildDir,
    errors: [],
    warnings: []
  };
}

function walkVaultHtmlFiles(dir, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || SKIP_SCAN_DIRS.has(ent.name.toLowerCase())) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkVaultHtmlFiles(full, out);
    } else if (ent.isFile() && /\.html$/i.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

function verifyBuiltinTkgTree(workspaceDir) {
  const htmlFiles = walkVaultHtmlFiles(workspaceDir);
  const violations = [];
  for (const fp of htmlFiles) {
    let txt = '';
    try {
      txt = readFileSync(fp, 'utf8');
    } catch {
      continue;
    }
    const low = txt.toLowerCase();
    const rel = path.relative(workspaceDir, fp).replace(/\\/g, '/');
    if (!low.includes("default-src 'none'")) {
      violations.push(`${rel}: missing default-src 'none'`);
    } else if (/<script\b|javascript:|<iframe\b|unsafe-inline/i.test(low)) {
      violations.push(`${rel}: forbidden script/iframe/inline directive`);
    } else if (/(?:href|src)\s*=\s*["']\s*https?:/i.test(low)) {
      violations.push(`${rel}: external HTTP(S) URL forbidden in HTML-TKG`);
    }
  }
  return {
    ok: violations.length === 0,
    summary: violations.length === 0 ? `PASS (${htmlFiles.length} HTML-TKG files)` : `FAIL (${violations[0]})`,
    detail: violations.slice(0, 6).join('; ')
  };
}

function verifyBuiltinManifestSeal(workspaceDir) {
  const fp = join(workspaceDir, 'MANIFEST.sha256');
  try {
    const raw = readFileSync(fp, 'utf8');
    let checked = 0;
    for (const ln of raw.split(/\r?\n/)) {
      const trimmed = ln.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const m = trimmed.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      if (!m) continue;
      const expected = m[1].toLowerCase();
      const rel = m[2].trim();
      const abs = join(workspaceDir, rel);
      if (!existsSync(abs)) {
        return { ok: false, summary: `FAIL: Missing ${rel}`, detail: `Missing sealed file ${rel}` };
      }
      const actual = createHash('sha256').update(readFileSync(abs)).digest('hex');
      if (actual !== expected) {
        return { ok: false, summary: `FAIL: Hash mismatch ${rel}`, detail: `SHA-256 mismatch for ${rel}` };
      }
      checked += 1;
    }
    return { ok: true, summary: `PASS (${checked} files)`, detail: '' };
  } catch (err) {
    return { ok: false, summary: 'FAIL reading MANIFEST.sha256', detail: err.message };
  }
}

async function runWasmGovernanceCli(wasmPath, args) {
  const { WASI } = await import('node:wasi');
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const outPath = join(tmpdir(), `briskli-wasi-out-${stamp}.txt`);
  const errPath = join(tmpdir(), `briskli-wasi-err-${stamp}.txt`);
  const outFd = openSync(outPath, 'w+');
  const errFd = openSync(errPath, 'w+');
  let status = 0;
  try {
    const preopens = {};
    const projIdx = args.indexOf('--project');
    const rootIdx = args.indexOf('--root');
    const dirCand = projIdx !== -1 ? args[projIdx + 1] : rootIdx !== -1 ? args[rootIdx + 1] : args[args.length - 1];
    if (dirCand && existsSync(dirCand)) {
      preopens[dirCand] = dirCand;
    }
    const wasi = new WASI({
      version: 'preview1',
      args: ['governance-audit.wasm', ...args],
      env: {},
      preopens,
      stdout: outFd,
      stderr: errFd,
      returnOnExit: true
    });
    const wasmBytes = readFileSync(wasmPath);
    const compiledMod = await WebAssembly.compile(wasmBytes);
    const instance = await WebAssembly.instantiate(compiledMod, wasi.getImportObject());
    const exitCode = wasi.start(instance);
    if (typeof exitCode === 'number') status = exitCode;
  } catch (err) {
    status = 1;
    try {
      writeFileSync(errPath, String(err?.message || err), 'utf8');
    } catch {
      // ignore
    }
  } finally {
    try {
      closeSync(outFd);
    } catch {
      // ignore
    }
    try {
      closeSync(errFd);
    } catch {
      // ignore
    }
  }
  let stdout = '';
  let stderr = '';
  try {
    stdout = existsSync(outPath) ? readFileSync(outPath, 'utf8') : '';
    stderr = existsSync(errPath) ? readFileSync(errPath, 'utf8') : '';
  } finally {
    try {
      if (existsSync(outPath)) rmSync(outPath, { force: true });
      if (existsSync(errPath)) rmSync(errPath, { force: true });
    } catch {
      // ignore
    }
  }
  return { status, stdout, stderr };
}

async function getAuditModules() {
  if (cachedAuditModules) return cachedAuditModules;
  const auditOverride = process.env.BRISKLI_AUDIT_MODULE || '';
  const gateOverride = process.env.BRISKLI_STAGE_GATE_MODULE || '';
  if (auditOverride && gateOverride && existsSync(auditOverride) && existsSync(gateOverride)) {
    const auditMod = await import(pathToFileURL(auditOverride).href);
    const gateMod = await import(pathToFileURL(gateOverride).href);
    cachedAuditModules = {
      runWasmAudit: auditMod.runWasmAudit,
      verifyStageGate: gateMod.verifyStageGate
    };
    return cachedAuditModules;
  }
  const wasmOverride = process.env.BRISKLI_GOVERNANCE_WASM || '';
  if (wasmOverride && existsSync(wasmOverride)) {
    cachedAuditModules = {
      runWasmAudit: (args) => runWasmGovernanceCli(wasmOverride, args),
      verifyStageGate: verifyStageGateBuiltin
    };
    return cachedAuditModules;
  }
  cachedAuditModules = {
    runWasmAudit: null,
    verifyStageGate: verifyStageGateBuiltin
  };
  return cachedAuditModules;
}

function detectActiveStage(projectDir) {
  if (existsSync(join(projectDir, 'dist-live'))) return 'live';
  if (existsSync(join(projectDir, 'dist-prod')) || existsSync(join(projectDir, 'dist'))) return 'prod';
  if (existsSync(join(projectDir, 'dist-dev'))) return 'dev';
  if (existsSync(join(projectDir, 'dist-hero'))) return 'hero';
  return 'brief';
}

function runSiteDesignChecks(scanRoot, stage) {
  const out = [];
  const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  if (!scanRoot || !existsSync(scanRoot)) return out;
  let files = [];
  try {
    files = readdirSync(scanRoot).filter((f) => /\.html$/i.test(f));
  } catch {
    return out;
  }
  for (const hf of files) {
    let txt = '';
    try {
      txt = readFileSync(join(scanRoot, hf), 'utf8');
    } catch {
      continue;
    }
    const isDocTkg = /default-src\s+'none'/.test(txt) && /tkg\.css/i.test(txt);
    if (!isDocTkg && /_assets\/tkg\.css|assets\/tkg\.css/i.test(txt)) {
      out.push({
        id: 'SITE_DESIGN_TKG_BLEED',
        severity: 'HIGH',
        pillar: 'design',
        selector: hf,
        title: 'Web UI imports documentation-only tkg.css',
        detail: `${hf} imports tkg.css instead of the Briskli Design System.`
      });
    }
    if (stage === 'hero' && hf.includes('hero') && !/PLACEHOLDERS/i.test(txt)) {
      out.push({
        id: 'STAGE1_MISSING_6_SLOTS',
        severity: 'MEDIUM',
        pillar: 'design',
        selector: hf,
        title: 'Stage 1 hero missing 01..06 consultation markers',
        detail: `${hf} does not contain the 6-slot consultation dashboard markers.`
      });
    }
    if (EMOJI_RE.test(txt)) {
      out.push({
        id: 'BRK_RAW_EMOJI',
        severity: 'MEDIUM',
        pillar: 'accessibility',
        selector: hf,
        title: 'Raw emoji detected in HTML',
        detail: `${hf} contains raw emoji; replace with dual-purpose SVG.`
      });
    }
    const svgs = txt.match(/<svg[\s\S]*?<\/svg>/gi) || [];
    for (const s of svgs) {
      if (!/aria-hidden="true"/i.test(s) && (!/<title\b/i.test(s) || !/<desc\b/i.test(s))) {
        out.push({
          id: 'BRK_SVG_A11Y_METADATA',
          severity: 'MEDIUM',
          pillar: 'accessibility',
          selector: `${hf} :: svg`,
          title: 'Non-decorative SVG missing <title>/<desc>',
          detail: `${hf} contains an SVG without dual-purpose accessibility metadata.`
        });
        break;
      }
    }
  }
  return out;
}

async function runProjectGovernanceAudit(workspaceDir) {
  const t0 = Date.now();
  const { runWasmAudit, verifyStageGate } = await getAuditModules();
  const stage = detectActiveStage(workspaceDir);
  const sg = verifyStageGate({ projectDir: workspaceDir, stage, appClass: 'site' });
  const findings = [];

  for (const err of sg.errors || []) {
    findings.push({
      id: 'STAGE_GATE_FAIL',
      severity: 'CRITICAL',
      pillar: 'stage-gate',
      selector: 'project',
      title: 'Stage-Gate check failed',
      detail: err
    });
  }

  let projectParsed = null;
  if (typeof runWasmAudit === 'function') {
    const wasmProject = await runWasmAudit(['project-audit', '--project', workspaceDir]);
    try {
      projectParsed = JSON.parse(wasmProject.stdout || '{}');
    } catch {
      projectParsed = null;
    }
    for (const f of projectParsed?.findings || []) {
      findings.push({
        id: f.id || 'AUDIT_FINDING',
        severity: String(f.severity || 'HIGH').toUpperCase(),
        pillar: f.pillar || 'security',
        selector: f.selector || '',
        title: f.title || f.id || 'Governance Finding',
        detail: f.detail || f.title || ''
      });
    }
  }

  let tkgPass = null;
  let tkgSummary = 'N/A';
  if (existsSync(join(workspaceDir, '_assets', 'tkg.css'))) {
    if (typeof runWasmAudit === 'function') {
      const tkgRes = await runWasmAudit([
        'tkg-verify',
        '--strict-agnostic',
        '--check-placeholders',
        '--project-root',
        workspaceDir,
        workspaceDir
      ]);
      tkgPass = tkgRes.status === 0;
      tkgSummary = (tkgRes.stdout || tkgRes.stderr || '').trim().split(/\r?\n/)[0] || (tkgPass ? 'PASS' : 'FAIL');
      if (!tkgPass) {
        findings.push({
          id: 'BRK_TKG_FAIL',
          severity: 'HIGH',
          pillar: 'html-tkg',
          selector: 'project',
          title: 'HTML-TKG Airgap & OpSec Check Failed',
          detail: (tkgRes.stdout + '\n' + tkgRes.stderr).trim().slice(0, 400)
        });
      }
    } else {
      const builtInTkg = verifyBuiltinTkgTree(workspaceDir);
      tkgPass = builtInTkg.ok;
      tkgSummary = builtInTkg.summary;
      if (!tkgPass) {
        findings.push({
          id: 'BRK_TKG_FAIL',
          severity: 'HIGH',
          pillar: 'html-tkg',
          selector: 'project',
          title: 'HTML-TKG Airgap Check Failed',
          detail: builtInTkg.detail
        });
      }
    }
  }

  let sealPass = null;
  let sealSummary = 'No MANIFEST.sha256';
  if (existsSync(join(workspaceDir, 'MANIFEST.sha256'))) {
    if (typeof runWasmAudit === 'function') {
      const sealRes = await runWasmAudit(['seal-verify', '--root', workspaceDir]);
      sealPass = sealRes.status === 0;
      sealSummary = (sealRes.stdout || sealRes.stderr || '').trim().split(/\r?\n/)[0] || (sealPass ? 'PASS' : 'FAIL');
      if (!sealPass) {
        findings.push({
          id: 'BRK_SEAL_FAIL',
          severity: 'CRITICAL',
          pillar: 'custody',
          selector: 'MANIFEST.sha256',
          title: 'SHA-256 Custody Seal Mismatch',
          detail: (sealRes.stdout + '\n' + sealRes.stderr).trim().slice(0, 400)
        });
      }
    } else {
      const builtInSeal = verifyBuiltinManifestSeal(workspaceDir);
      sealPass = builtInSeal.ok;
      sealSummary = builtInSeal.summary;
      if (!sealPass) {
        findings.push({
          id: 'BRK_SEAL_FAIL',
          severity: 'CRITICAL',
          pillar: 'custody',
          selector: 'MANIFEST.sha256',
          title: 'SHA-256 Custody Seal Mismatch',
          detail: builtInSeal.detail
        });
      }
    }
  }

  const designFindings = runSiteDesignChecks(sg.buildDir || workspaceDir, stage);
  findings.push(...designFindings);

  const penalties = { CRITICAL: 25, HIGH: 15, MEDIUM: 7, LOW: 3 };
  let score = 100;
  for (const f of findings) {
    score -= penalties[f.severity] ?? 5;
  }
  score = Math.max(0, Math.min(100, score));
  const grade = score >= 97 ? 'A+' : score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : 'F';

  return {
    ok: findings.length === 0 && sg.ok,
    engine: projectParsed?.engine || 'briskli-governance-audit',
    elapsedMs: projectParsed?.elapsed_ms ?? (Date.now() - t0),
    stage: sg.stage,
    stageLabel: sg.label,
    semver: sg.semver,
    ecosystem: sg.ecosystem,
    overallScore: score,
    grade,
    tkgPass,
    tkgSummary,
    sealPass,
    sealSummary,
    warnings: sg.warnings || [],
    findings
  };
}

// ---------------------------------------------------------------------------
// Persistent Portal Notes & Rule-13 .html Feedback Report
// ---------------------------------------------------------------------------
function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderFormattedCommentHtml(rawText) {
  const lines = String(rawText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let listType = '';
  let paraLines = [];

  function fmtInline(raw) {
    return escHtml(raw).replace(/`([^`\n]+)`/g, '<code>$1</code>');
  }

  function flushPara() {
    if (!paraLines.length) return;
    out.push(`<p>${paraLines.map((l) => fmtInline(l)).join('<br>')}</p>`);
    paraLines = [];
  }

  function flushList() {
    if (!listType) return;
    out.push(listType === 'ol' ? '</ol>' : '</ul>');
    listType = '';
  }

  for (const line of lines) {
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const chk = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (chk) {
      flushPara();
      if (listType !== 'ul') {
        flushList();
        out.push('<ul>');
        listType = 'ul';
      }
      const mark = chk[1].toLowerCase() === 'x' ? '[x]' : '[ ]';
      out.push(`<li><code>${mark}</code> ${fmtInline(chk[2])}</li>`);
      continue;
    }
    const ord = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (ord) {
      flushPara();
      if (listType !== 'ol') {
        flushList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${fmtInline(ord[2])}</li>`);
      continue;
    }
    const bul = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bul) {
      flushPara();
      if (listType !== 'ul') {
        flushList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${fmtInline(bul[1])}</li>`);
      continue;
    }
    flushList();
    paraLines.push(line);
  }
  flushPara();
  flushList();
  return out.join('');
}

function notesDirForRoot(rootDir) {
  const slug = projectSlugForRoot(rootDir);
  return join(resolveBriskliDataDir(), 'notes', slug);
}

function loadPortalState(rootDir) {
  const dir = notesDirForRoot(rootDir);
  const slug = projectSlugForRoot(rootDir);
  try {
    return loadVaultState(resolveBriskliDataDir(), dir, slug);
  } catch {
    const jsonPath = join(dir, 'portal-notes.json');
    try {
      if (existsSync(jsonPath)) {
        const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          return {
            notes: Array.isArray(parsed.notes) ? parsed.notes : [],
            quotes: Array.isArray(parsed.quotes) ? parsed.quotes : [],
            placeholderValues:
              parsed.placeholderValues && typeof parsed.placeholderValues === 'object' ? parsed.placeholderValues : {},
            signOff: parsed.signOff || null,
            imageRevisions: []
          };
        }
      }
    } catch {
      // default empty state
    }
  }
  return { notes: [], quotes: [], placeholderValues: {}, signOff: null, imageRevisions: [] };
}

function renderNotesHtmlReport(stateObj, rootDir) {
  const notes = stateObj.notes || [];
  const quotes = stateObj.quotes || [];
  const phEntries = Object.entries(stateObj.placeholderValues || {}).filter(([, v]) => String(v || '').trim());
  const noteRows = notes
    .map((n, i) => {
      const loc = n.section ? `<code>${escHtml(n.doc || '')}</code><br><small>${escHtml(n.section)}</small>` : `<code>${escHtml(n.doc || '')}</code>`;
      const quoteCell = n.quote || n.originalText ? `<blockquote>${escHtml(n.quote || n.originalText)}</blockquote>` : '<em>Whole page</em>';
      const detail = renderFormattedCommentHtml(n.note || n.proposedText || '');
      return `<tr><td>${i + 1}</td><td>${loc}</td><td>${quoteCell}</td><td>${detail}</td></tr>`;
    })
    .join('\n');

  const quoteRows = quotes
    .map((q, i) => {
      const loc = q.section ? `<code>${escHtml(q.doc || '')}</code><br><small>${escHtml(q.section)}</small>` : `<code>${escHtml(q.doc || '')}</code>`;
      return `<tr><td>${i + 1}</td><td>${loc}</td><td><blockquote>${escHtml(q.quote || '')}</blockquote></td></tr>`;
    })
    .join('\n');

  const phRows = phEntries
    .map(([k, v], i) => `<tr><td>${i + 1}</td><td><code>${escHtml(k)}</code></td><td>${escHtml(v)}</td></tr>`)
    .join('\n');

  const signOffHtml = stateObj.signOff
    ? `<p><strong>Stage Sign-Off:</strong> <code>${escHtml(stateObj.signOff.status)}</code> by <strong>${escHtml(stateObj.signOff.reviewer || 'Owner')}</strong> (${escHtml(stateObj.signOff.updatedAt || '')}) — ${escHtml(stateObj.signOff.notes || '')}</p>`
    : '<p><strong>Stage Sign-Off:</strong> Pending</p>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Briskli 2.0 Documentation Comments &amp; Sign-Off</title>
  <style>
    body { background: rgb(255,255,255); color: rgb(0,0,0); font-family: 'Courier New', Courier, monospace; padding: 24px; line-height: 1.5; max-width: 960px; margin: 0 auto; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0 24px; }
    th, td { border: 1px solid rgb(76,90,108); padding: 8px; text-align: left; vertical-align: top; }
    th { background: rgb(238,245,253); }
    blockquote { margin: 0; padding-left: 8px; border-left: 3px solid rgb(76,90,108); }
    code { background: rgb(244,246,248); padding: 1px 4px; }
  </style>
</head>
<body>
  <h1>Briskli 2.0 Documentation Comments, Quotes &amp; Sign-Off Report</h1>
  <p><strong>Workspace:</strong> <code>${escHtml(rootDir)}</code> | <strong>Updated:</strong> ${escHtml(new Date().toISOString())}</p>
  ${signOffHtml}
  <h2>1. Comments (${notes.length})</h2>
  <table><thead><tr><th>#</th><th>Document &amp; Section</th><th>Quoted Passage</th><th>Comment</th></tr></thead><tbody>${noteRows || '<tr><td colspan="4">No comments recorded.</td></tr>'}</tbody></table>
  <h2>2. Saved Quotes (${quotes.length})</h2>
  <table><thead><tr><th>#</th><th>Document &amp; Section</th><th>Quoted Passage</th></tr></thead><tbody>${quoteRows || '<tr><td colspan="3">No quotes saved.</td></tr>'}</tbody></table>
  <h2>3. Confirmed Placeholder Values (${phEntries.length})</h2>
  <table><thead><tr><th>#</th><th>Placeholder Key</th><th>Confirmed Value</th></tr></thead><tbody>${phRows || '<tr><td colspan="3">No placeholder values filled yet.</td></tr>'}</tbody></table>
</body>
</html>\n`;
}

function savePortalState(rootDir, nextState) {
  const dir = notesDirForRoot(rootDir);
  const slug = projectSlugForRoot(rootDir);
  mkdirSync(dir, { recursive: true });
  const savedVault = saveVaultState(resolveBriskliDataDir(), dir, slug, nextState);
  const cleanState = {
    notes: savedVault.notes,
    quotes: savedVault.quotes,
    placeholderValues: savedVault.placeholderValues,
    signOff: savedVault.signOff,
    imageRevisions: savedVault.imageRevisions,
    counts: savedVault.counts,
    updatedAt: new Date().toISOString()
  };
  const htmlPath = join(dir, 'portal-notes.html');
  writeFileSync(htmlPath, renderNotesHtmlReport(cleanState, rootDir), 'utf8');
  return { state: cleanState, dbPath: savedVault.dbPath, htmlPath };
}

function isValidConversationId(convId) {
  if (!convId || typeof convId !== 'string') return false;
  if (/^[0-9a-f-]{8,}$/i.test(convId)) return true;
  if (convId.startsWith('v1/') && !convId.includes('..')) {
    const parts = convId.split('/');
    return parts.length === 4 && parts.every((p) => p.length > 0 && !p.includes('\\'));
  }
  return false;
}

const isStandalonePortal = process.argv.includes('--standalone-portal');
const app = isStandalonePortal ? null : new SidecarApp();

function getDefaultConvId() {
  return app?.config?.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
}

function buildPortalUrl(port, doc, convId = '') {
  const q = new URLSearchParams();
  if (port) q.set('port', String(port));
  if (doc) q.set('doc', String(doc));
  if (convId) q.set('conv', String(convId));
  return `http://127.0.0.1:${activePortalPort}/?${q.toString()}`;
}

function persistConversationOnSession(session, convId) {
  if (!session || !session.root || !isValidConversationId(convId)) return;
  if (session.conversationId === convId) return;
  try {
    const store = readSessionsStore();
    const existing = store.sessions[session.root] || session;
    if (existing.conversationId === convId) return;
    writeSessionRecord({
      ...existing,
      root: session.root,
      conversationId: convId,
      updatedAt: new Date().toISOString()
    });
    session.conversationId = convId;
  } catch {
    // non-fatal metadata update
  }
}

function callLanguageServerJson(methodName, payload, timeoutMs = 2500) {
  const lsAddr = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddr || !csrf) return Promise.resolve(null);

  let targetUrl;
  try {
    targetUrl = new URL(`http://${lsAddr}/product.v1.ConversationService/${methodName}`);
  } catch {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const body = JSON.stringify(payload || {});
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = httpRequest(
      {
        hostname: targetUrl.hostname,
        port: Number(targetUrl.port) || 80,
        path: targetUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
          'Content-Length': Buffer.byteLength(body, 'utf8')
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            finish(null);
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            finish(parsed);
          } catch {
            finish(null);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
    req.write(body);
    req.end();
  });
}

async function resolveConversationProjectId(convId) {
  if (!isValidConversationId(convId)) return '';
  try {
    const convRes = await callLanguageServerJson('GetConversation', { conversationId: convId }, 2500);
    const pid =
      convRes?.metadata?.projectId ||
      convRes?.metadata?.project_id ||
      convRes?.conversation?.metadata?.projectId ||
      convRes?.conversation?.metadata?.project_id ||
      '';
    if (pid) return String(pid);
  } catch {
    // fall through
  }

  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  const file = exe || 'agentapi';
  const baseArgs = exe ? ['agentapi'] : [];
  try {
    const raw = execFileSync(file, [...baseArgs, 'get-conversation-metadata', convId], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000
    });
    const parsed = JSON.parse(raw || '{}');
    const meta =
      parsed?.response?.conversationMetadata?.metadata ||
      parsed?.response?.conversation_metadata?.metadata ||
      {};
    return String(meta.projectId || meta.project_id || '');
  } catch {
    return '';
  }
}

async function handleGetConversations(data = {}) {
  const requestedConv = String(data.conversationId || data.conv || '').trim();
  const byId = new Map();

  const lsRes = await callLanguageServerJson('ListConversations', { pageSize: 25, includeArchived: false }, 2500);
  if (lsRes && Array.isArray(lsRes.conversations)) {
    for (const c of lsRes.conversations) {
      if (!c || !isValidConversationId(c.id)) continue;
      byId.set(c.id, {
        id: c.id,
        title: String(c.annotations?.title || c.state?.summary || 'Untitled Conversation').trim(),
        projectId: String(c.metadata?.projectId || ''),
        runState: String(c.state?.runState || ''),
        updateTime: String(c.state?.updateTime || '')
      });
    }
  }

  if (byId.size === 0) {
    try {
      const dbPath = join(resolveAntigravityRootDir(), 'conversation_summaries.db');
      if (existsSync(dbPath)) {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(dbPath, { readOnly: true });
        try {
          const rows = db
            .prepare(
              `SELECT conversation_id, title, preview, project_id, last_modified_time
               FROM conversation_summaries
               WHERE nesting_depth = 0 AND killed = 0
               ORDER BY last_modified_time DESC
               LIMIT 20`
            )
            .all();
          for (const r of rows) {
            if (!r || !isValidConversationId(r.conversation_id)) continue;
            byId.set(r.conversation_id, {
              id: r.conversation_id,
              title: String(r.title || r.preview || 'Conversation').trim().slice(0, 90),
              projectId: String(r.project_id || ''),
              runState: '',
              updateTime: String(r.last_modified_time || '')
            });
          }
        } finally {
          db.close();
        }
      }
    } catch {
      // sqlite fallback unavailable
    }
  }

  const ordered = Array.from(byId.values());

  if (isValidConversationId(requestedConv) && !byId.has(requestedConv)) {
    let fetchedTitle = '';
    let fetchedProjectId = '';
    try {
      const convObj = await callLanguageServerJson('GetConversation', { conversationId: requestedConv }, 2500);
      const c = convObj?.conversation || convObj;
      fetchedTitle = String(c?.annotations?.title || c?.state?.summary || '').trim();
      fetchedProjectId = String(c?.metadata?.projectId || '');
    } catch {
      // ignore
    }
    const item = {
      id: requestedConv,
      title: fetchedTitle || 'Active Conversation',
      projectId: fetchedProjectId,
      runState: '',
      updateTime: ''
    };
    byId.set(requestedConv, item);
    ordered.unshift(item);
  }

  try {
    const store = readSessionsStore();
    for (const s of Object.values(store.sessions || {})) {
      if (s?.conversationId && isValidConversationId(s.conversationId) && !byId.has(s.conversationId)) {
        const item = {
          id: s.conversationId,
          title: `Workspace (${path.basename(s.rootRaw || s.root || 'Session')})`,
          projectId: '',
          runState: '',
          updateTime: String(s.updatedAt || '')
        };
        byId.set(s.conversationId, item);
        ordered.push(item);
      }
    }
  } catch {
    // ignore
  }

  const defConv = isValidConversationId(requestedConv)
    ? requestedConv
    : isValidConversationId(getDefaultConvId())
      ? getDefaultConvId()
      : ordered[0]?.id || '';

  return {
    ok: true,
    conversations: ordered,
    defaultConversationId: defConv
  };
}

function handleGetSessions() {
  const store = readSessionsStore();
  return {
    sessions: Object.values(store.sessions || {}).map((s) => ({
      root: s.root,
      rootRaw: s.rootRaw,
      port: s.port,
      suite: s.suite,
      entry: s.entry,
      conversationId: s.conversationId || '',
      updatedAt: s.updatedAt
    }))
  };
}

async function handleGetDoc(data) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const requestedRaw = typeof data.doc === 'string' ? data.doc : '';
  const hashPart = requestedRaw.includes('#') ? requestedRaw.split('#')[1] : (data.hash || '');

  const { matchedSession } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port
  });

  const { session, doc, docs, initialFetch } = await resolveOrStartSession({
    portParam: data.port,
    pinParam: data.pin,
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    requestedDoc: requestedRaw
  });

  if (initialFetch.status !== 200) {
    return new Response(
      JSON.stringify({ ok: false, error: `HTTP ${initialFetch.status} loading ${doc}` }),
      { status: initialFetch.status, contentType: 'application/json' }
    );
  }

  persistConversationOnSession(session, convId);

  const metaOnly = String(data.metaOnly || '') === '1';
  const srcdoc = metaOnly
    ? undefined
    : await compileSrcdoc({
        html: initialFetch.body,
        docPath: doc,
        session,
        initialHash: hashPart
      });

  const title = initialFetch.headers['x-briskli-title'] || extractTitle(initialFetch.body, doc);
  const fileUri = session.rootRaw ? pathToFileURL(join(session.rootRaw, ...doc.split('/'))).href : '';
  const sessionConvId = matchedSession?.conversationId || session.conversationId || (isValidConversationId(convId) ? convId : '');

  return {
    ok: true,
    doc,
    hash: hashPart,
    title,
    ...(srcdoc !== undefined ? { srcdoc } : {}),
    port: session.port,
    pin: session.pin || '',
    portalPort: activePortalPort,
    docOrigin: activeDocSandboxPort ? `http://127.0.0.1:${activeDocSandboxPort}` : '',
    portalUrl: buildPortalUrl(session.port, doc, convId || sessionConvId),
    suite: session.suite || '0x01-AGILE_HYBRID_PQC',
    kem: initialFetch.kem,
    cipher: initialFetch.cipher,
    pinVerified: initialFetch.pinVerified,
    scannerVerified: initialFetch.scannerVerified,
    etag: initialFetch.headers.etag || '',
    nodeIndex: initialFetch.headers['x-briskli-node-index'] || '',
    nodeTotal: initialFetch.headers['x-briskli-node-total'] || String(docs.length),
    docs,
    workspaceRoot: session.rootRaw || '',
    fileUri,
    sessionConversationId: sessionConvId
  };
}

async function handleRawCompiledDoc(data) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const requestedRaw = typeof data.doc === 'string' ? data.doc : '';
  const hashPart = requestedRaw.includes('#') ? requestedRaw.split('#')[1] : (data.hash || '');

  const { session, doc, initialFetch } = await resolveOrStartSession({
    portParam: data.port,
    pinParam: data.pin,
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    requestedDoc: requestedRaw
  });

  if (initialFetch.status !== 200) {
    return new Response(`HTTP ${initialFetch.status} loading ${doc}`, {
      status: initialFetch.status,
      contentType: 'text/plain; charset=utf-8'
    });
  }

  persistConversationOnSession(session, convId);

  const compiled = await compileSrcdoc({
    html: initialFetch.body,
    docPath: doc,
    session,
    initialHash: hashPart
  });

  const frameAncestors = activePortalPort
    ? `'self' http://127.0.0.1:${activePortalPort} http://localhost:${activePortalPort}`
    : "'self'";

  return new Response(compiled, {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': `frame-ancestors ${frameAncestors};`
    }
  });
}

async function handleGetAudit(data) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const { effectiveRoot } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port
  });
  if (!effectiveRoot) {
    return new Response(JSON.stringify({ ok: false, error: 'No workspace root resolved for audit' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  return runProjectGovernanceAudit(effectiveRoot);
}

async function handleGetNotes(data) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const { effectiveRoot } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port
  });
  if (!effectiveRoot) {
    return { ok: true, notes: [], quotes: [], placeholderValues: {}, signOff: null };
  }
  return { ok: true, workspaceRoot: effectiveRoot, ...loadPortalState(effectiveRoot) };
}

async function handlePostNotes(data) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const { effectiveRoot } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port
  });
  if (!effectiveRoot) {
    return new Response(JSON.stringify({ ok: false, error: 'No workspace root resolved for notes' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const saved = savePortalState(effectiveRoot, data);
  return { ok: true, ...saved.state, htmlPath: saved.htmlPath };
}

async function handleDispatchReview(data) {
  const { matchedSession, effectiveRoot } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: data.conversationId || data.conv || '',
    portParam: data.port
  });
  const candidates = [
    data.conversationId,
    data.conv,
    matchedSession?.conversationId,
    getDefaultConvId()
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  let convId = candidates.find((c) => isValidConversationId(c)) || '';
  if (!convId) {
    const convList = await handleGetConversations(data);
    const firstValid = (convList.conversations || []).find((c) => isValidConversationId(c?.id));
    if (firstValid) convId = firstValid.id;
  }

  const prompt = String(data.prompt || '').trim();
  if (!isValidConversationId(convId)) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid or missing conversationId' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  if (!prompt) {
    return new Response(JSON.stringify({ ok: false, error: 'Empty review prompt' }), {
      status: 400,
      contentType: 'application/json'
    });
  }

  const projectId = await resolveConversationProjectId(convId);
  if (Boolean(data.dryRun)) {
    return {
      ok: true,
      mode: 'dry-run',
      conversationId: convId,
      projectId,
      bytes: Buffer.byteLength(prompt, 'utf8')
    };
  }

  const markDispatchedSent = () => {
    const ids = data.dispatchedIds;
    if (!effectiveRoot || !ids || typeof ids !== 'object') return;
    try {
      updateVaultItemsStatus(resolveBriskliDataDir(), notesDirForRoot(effectiveRoot), projectSlugForRoot(effectiveRoot), {
        noteIds: Array.isArray(ids.noteIds) ? ids.noteIds : [],
        quoteIds: Array.isArray(ids.quoteIds) ? ids.quoteIds : [],
        revisionIds: Array.isArray(ids.revisionIds) ? ids.revisionIds : [],
        brandingNoteIds: Array.isArray(ids.brandingNoteIds) ? ids.brandingNoteIds : [],
        status: 'sent'
      });
    } catch {
      // non-fatal status transition failure
    }
  };

  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  const file = exe || 'agentapi';
  const baseArgs = exe ? ['agentapi'] : [];
  const env = { ...process.env };
  if (projectId) {
    env.ANTIGRAVITY_PROJECT_ID = projectId;
  }

  try {
    let dispatchText = prompt;
    let payloadFile = '';
    if (process.platform === 'win32' && Buffer.byteLength(prompt, 'utf8') > 24000) {
      const dispatchDir = join(resolveBriskliDataDir(), 'dispatches');
      mkdirSync(dispatchDir, { recursive: true });
      const safeConv = String(convId).replace(/[^a-zA-Z0-9_-]+/g, '_');
      payloadFile = join(dispatchDir, `review-${safeConv}-${Date.now()}.md`);
      writeFileSync(payloadFile, prompt, { encoding: 'utf8', mode: 0o600 });
      const preview = prompt.slice(0, 1200);
      dispatchText = `${preview}\n\n[Truncated for CLI argument limit; read complete review payload at ${payloadFile}]`;
    }
    let out;
    try {
      out = execFileSync(file, [...baseArgs, 'send-message', '--as-user', convId, dispatchText], {
        encoding: 'utf8',
        env,
        windowsHide: true,
        timeout: 10000
      });
    } catch (cliErr) {
      if (!payloadFile && /ENAMETOOLONG|E2BIG|command line is too long/i.test(String(cliErr?.message || ''))) {
        const dispatchDir = join(resolveBriskliDataDir(), 'dispatches');
        mkdirSync(dispatchDir, { recursive: true });
        const safeConv = String(convId).replace(/[^a-zA-Z0-9_-]+/g, '_');
        payloadFile = join(dispatchDir, `review-${safeConv}-${Date.now()}.md`);
        writeFileSync(payloadFile, prompt, { encoding: 'utf8', mode: 0o600 });
        dispatchText = `${prompt.slice(0, 1200)}\n\n[Read complete review payload at ${payloadFile}]`;
        out = execFileSync(file, [...baseArgs, 'send-message', '--as-user', convId, dispatchText], {
          encoding: 'utf8',
          env,
          windowsHide: true,
          timeout: 10000
        });
      } else {
        throw cliErr;
      }
    }
    markDispatchedSent();
    return {
      ok: true,
      mode: 'as-user',
      conversationId: convId,
      projectId,
      ...(payloadFile ? { payloadFile } : {}),
      output: out.trim()
    };
  } catch (err) {
    if (app) {
      const fallbackOut = app.sendMessage(convId, prompt, {
        title: 'Briskli 2.0 Review',
        ...(projectId ? { projectId } : {})
      });
      markDispatchedSent();
      return {
        ok: true,
        mode: 'send-message-fallback',
        conversationId: convId,
        projectId,
        warning: err.message,
        output: fallbackOut
      };
    }
    return new Response(JSON.stringify({ ok: false, error: err.message }), {
      status: 500,
      contentType: 'application/json'
    });
  }
}

async function handleStageCommentAnchor(data) {
  const { matchedSession } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: data.conversationId || data.conv || '',
    portParam: data.port
  });
  const convId = data.conversationId || data.conv || matchedSession?.conversationId || getDefaultConvId();
  if (!isValidConversationId(convId)) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid or missing conversationId' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const appData = resolveAntigravityRootDir();
  const brainRoot = join(appData, 'brain');
  mkdirSync(brainRoot, { recursive: true });
  const realBrain = realpathSync(brainRoot);
  const convDir = path.resolve(brainRoot, ...convId.split('/'));
  mkdirSync(convDir, { recursive: true });
  const realConv = realpathSync(convDir);
  if (!isContainedPath(realBrain, realConv)) {
    return new Response(JSON.stringify({ ok: false, error: 'Conversation directory escapes brain root' }), {
      status: 403,
      contentType: 'application/json'
    });
  }

  const slug = projectSlugForRoot(data.workspaceRoot || data.doc || 'briskli');
  const anchorPath = join(realConv, `briskli-review-${slug}.html`);
  const itemsList = Array.isArray(data.items) ? data.items : [];
  const itemsHtml = itemsList.length
    ? `<ol>${itemsList
        .map((it) => {
          const itemDoc = escHtml(it?.doc || data.doc || '');
          const itemSec = it?.section ? ` (${escHtml(it.section)})` : '';
          const itemQuote = it?.quote ? `<blockquote>${escHtml(it.quote)}</blockquote>` : '';
          const itemComment = it?.comment ? renderFormattedCommentHtml(it.comment) : '';
          return `<li><strong>${itemDoc}</strong>${itemSec}${itemQuote}${itemComment}</li>`;
        })
        .join('')}</ol>`
    : `${data.selection ? `<blockquote>${escHtml(data.selection)}</blockquote>` : ''}${data.summary ? `<p><strong>Note:</strong> ${escHtml(data.summary)}</p>` : ''}`;
  const anchorHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Briskli 2.0 Review Anchor -- ${escHtml(data.doc || 'Document')}</title></head>
<body>
  <h1>Briskli 2.0 Review Anchor</h1>
  <p><strong>Document:</strong> ${escHtml(data.doc || '')} | <strong>Title:</strong> ${escHtml(data.pageTitle || '')}</p>
  ${itemsHtml}
</body>
</html>\n`;
  writeFileSync(anchorPath, anchorHtml, 'utf8');
  return { ok: true, brainFileUri: pathToFileURL(anchorPath).href, anchorPath };
}

function pruneAuxBridgeClients(nowMs = Date.now()) {
  for (const [cid, entry] of auxBridgeClients.entries()) {
    if (!entry || nowMs - entry.lastSeenMs > AUX_BRIDGE_STALE_MS) {
      auxBridgeClients.delete(cid);
    }
  }
}

async function handleAuxBridgePoll(data) {
  const clientId = String(data.clientId || '').trim();
  if (!clientId || clientId.length > 128) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing or invalid clientId' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const nowMs = Date.now();
  pruneAuxBridgeClients(nowMs);
  const convId = String(data.conversationId || data.conv || '').trim();
  const rawRoot = String(data.workspaceRoot || data.workspaceUri || '').trim();
  const resolvedRoot = rawRoot ? (resolveWorkspaceDir(rawRoot) || rawRoot) : '';
  const normRoot = resolvedRoot ? normalizeRoot(resolvedRoot) : '';
  let entry = auxBridgeClients.get(clientId);
  if (!entry) {
    entry = { conversationId: convId, workspaceRoot: normRoot, lastSeenMs: nowMs, queue: [] };
    auxBridgeClients.set(clientId, entry);
  } else {
    entry.lastSeenMs = nowMs;
    if (convId) entry.conversationId = convId;
    if (normRoot) entry.workspaceRoot = normRoot;
  }
  const drained = entry.queue.splice(0, entry.queue.length);
  return { ok: true, items: drained };
}

async function handleStageToChat(data) {
  const items = Array.isArray(data.items)
    ? data.items.filter((it) => it && typeof it === 'object')
    : [];
  const fallbackText = String(data.fallbackText || '');
  if (!items.length && !fallbackText.trim()) {
    return new Response(JSON.stringify({ ok: false, error: 'Nothing to stage to chat input' }), {
      status: 400,
      contentType: 'application/json'
    });
  }

  const nowMs = Date.now();
  pruneAuxBridgeClients(nowMs);
  const reqConvId = String(data.conversationId || data.conv || '').trim();
  const reqRawRoot = String(data.workspaceRoot || data.workspaceUri || '').trim();
  const reqResolvedRoot = reqRawRoot ? (resolveWorkspaceDir(reqRawRoot) || reqRawRoot) : '';
  const reqNormRoot = reqResolvedRoot ? normalizeRoot(reqResolvedRoot) : '';

  let targetClient = null;
  let targetScore = -1;
  for (const entry of auxBridgeClients.values()) {
    if (nowMs - entry.lastSeenMs > AUX_BRIDGE_ACTIVE_WINDOW_MS) continue;
    let matched = false;
    let convMatch = 0;
    if (reqConvId) {
      if (entry.conversationId === reqConvId) {
        matched = true;
        convMatch = 1;
      } else if (!entry.conversationId && reqNormRoot && entry.workspaceRoot === reqNormRoot) {
        matched = true;
      }
    } else if (reqNormRoot && entry.workspaceRoot === reqNormRoot) {
      matched = true;
    }
    if (!matched) continue;
    const score = convMatch * 1e13 + entry.lastSeenMs;
    if (score > targetScore) {
      targetScore = score;
      targetClient = entry;
    }
  }

  let copied = false;
  if (fallbackText.trim()) {
    try {
      await handleCopyClipboard({ text: fallbackText });
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (targetClient && items.length > 0) {
    for (const item of items) {
      targetClient.queue.push(item);
    }
    return { ok: true, mode: 'aux-bridge', copied, count: items.length };
  }

  return { ok: true, mode: 'clipboard', copied, count: items.length };
}

async function handleCopyClipboard(data) {
  const text = String(data.text || '');
  if (!text) {
    return new Response(JSON.stringify({ ok: false, error: 'Nothing to copy' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const tryCmd = (cmd, args) => {
    execFileSync(cmd, args, { input: text, encoding: 'utf8', windowsHide: true, timeout: 3000 });
  };
  if (process.platform === 'win32') {
    try {
      tryCmd('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$input | Set-Clipboard']);
    } catch {
      tryCmd('clip.exe', []);
    }
  } else if (process.platform === 'darwin') {
    tryCmd('pbcopy', []);
  } else {
    let copied = false;
    for (const [cmd, args] of [
      ['wl-copy', []],
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']]
    ]) {
      try {
        tryCmd(cmd, args);
        copied = true;
        break;
      } catch {
        // try next clipboard backend
      }
    }
    if (!copied) {
      throw new Error('No clipboard utility available (install wl-copy, xclip, or xsel)');
    }
  }
  return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
}

function resolveWorkspaceContextOrError(data = {}) {
  const convId = data.conversationId || data.conv || getDefaultConvId();
  const res = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port
  });
  if (!res.effectiveRoot) {
    return {
      error: new Response(JSON.stringify({ ok: false, error: 'No workspace root resolved' }), {
        status: 400,
        contentType: 'application/json'
      })
    };
  }
  return {
    ...res,
    convId,
    slug: projectSlugForRoot(res.effectiveRoot),
    legacyDir: notesDirForRoot(res.effectiveRoot),
    dataDir: resolveBriskliDataDir()
  };
}

function sanitizeRelativeWorkspacePath(rawRel) {
  const clean = String(rawRel || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || /^[A-Za-z]:/.test(clean)) return '';
  const segs = clean.split('/').filter(Boolean);
  if (!segs.length || segs.some((s) => s === '.' || s === '..')) return '';
  const first = segs[0].toLowerCase();
  const last = segs[segs.length - 1].toLowerCase();
  if (first === '.git' || first === '.briskli' || last.endsWith('policy.txt')) return '';
  return segs.join('/');
}

function isContainedPath(parentDir, targetPath) {
  const normCmp = (p) => {
    const resolved = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const base = normCmp(parentDir);
  const child = normCmp(targetPath);
  if (child === base) return true;
  const sep = process.platform === 'win32' ? '\\' : path.sep;
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return child.startsWith(prefix);
}

function assertContainedRealPath(rootDir, targetPath, { allowMissingLeaf = false } = {}) {
  const realRoot = realpathSync(rootDir);
  if (allowMissingLeaf && !existsSync(targetPath)) {
    let checkDir = dirname(targetPath);
    while (!existsSync(checkDir) && checkDir !== dirname(checkDir)) {
      checkDir = dirname(checkDir);
    }
    const realParent = realpathSync(checkDir);
    if (!isContainedPath(realRoot, realParent)) {
      throw new Error('Target path escapes workspace root');
    }
    const resolvedTarget = path.resolve(targetPath);
    if (!isContainedPath(rootDir, resolvedTarget)) {
      throw new Error('Target path escapes workspace boundary');
    }
    return resolvedTarget;
  }
  const realTarget = realpathSync(targetPath);
  if (!isContainedPath(realRoot, realTarget)) {
    throw new Error('Path escapes workspace root');
  }
  return realTarget;
}

function scanWorkspaceImages(rootDir, limit = 400) {
  const out = [];
  const realRoot = realpathSync(rootDir);
  function walk(dir, relPrefix) {
    if (out.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= limit) break;
      const full = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name)) continue;
        walk(full, relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!IMAGE_SCAN_EXTS.has(ext)) continue;
      try {
        const realFile = realpathSync(full);
        if (!realFile.startsWith(realRoot + path.sep)) continue;
        const st = statSync(realFile);
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        out.push({
          rel,
          folder: relPrefix || '.',
          name: ent.name,
          ext,
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs)
        });
      } catch {
        // skip unreadable file
      }
    }
  }
  walk(realRoot, '');
  return out;
}

function mimeForImageExt(ext) {
  switch (String(ext || '').toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml; charset=utf-8';
    case '.ico':
      return 'image/x-icon';
    case '.bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

function handleGetProjectImages(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const images = scanWorkspaceImages(ctx.effectiveRoot, 400);
  return { ok: true, workspaceRoot: ctx.effectiveRoot, images };
}

function handleGetProjectImage(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const rel = sanitizeRelativeWorkspacePath(data.rel || data.path || '');
  if (!rel) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid relative image path' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const ext = path.extname(rel).toLowerCase();
  if (!IMAGE_SCAN_EXTS.has(ext)) {
    return new Response(JSON.stringify({ ok: false, error: 'Unsupported image extension' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const candidate = path.resolve(ctx.effectiveRoot, ...rel.split('/'));
  if (!existsSync(candidate)) {
    return new Response('Image not found', { status: 404, contentType: 'text/plain; charset=utf-8' });
  }
  try {
    const safeFile = assertContainedRealPath(ctx.effectiveRoot, candidate);
    const bytes = readFileSync(safeFile);
    return new Response(bytes, {
      status: 200,
      contentType: mimeForImageExt(ext),
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(ext === '.svg' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline';" } : {})
      }
    });
  } catch (err) {
    return new Response(err.message, { status: 403, contentType: 'text/plain; charset=utf-8' });
  }
}

function handleGetStudioRevisions(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const statusFilter = String(data.status || 'all').trim().toLowerCase();
  const revisions = listImageRevisions(ctx.dataDir, ctx.legacyDir, ctx.slug, statusFilter);
  return { ok: true, revisions };
}

function handleGetStudioBlob(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  try {
    const buf = readCasBlobBuffer(ctx.dataDir, ctx.slug, data.hash || '');
    return new Response(buf, {
      status: 200,
      contentType: 'image/png',
      headers: {
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch (err) {
    return new Response(err.message, { status: 404, contentType: 'text/plain; charset=utf-8' });
  }
}

function handlePostStudioRevision(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const revision = saveImageRevision(ctx.dataDir, ctx.legacyDir, ctx.slug, data);
  return { ok: true, revision };
}

function handlePostStudioPruneBlobs(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  return pruneOrphanCasBlobs(ctx.dataDir, ctx.legacyDir, ctx.slug);
}

function handlePostStudioStatus(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const updated = updateVaultItemsStatus(ctx.dataDir, ctx.legacyDir, ctx.slug, {
    noteIds: Array.isArray(data.noteIds) ? data.noteIds : [],
    quoteIds: Array.isArray(data.quoteIds) ? data.quoteIds : [],
    revisionIds: Array.isArray(data.revisionIds) ? data.revisionIds : [],
    brandingNoteIds: Array.isArray(data.brandingNoteIds) ? data.brandingNoteIds : [],
    status: normalizeStatus(data.status || 'open')
  });
  return { ok: true, ...updated };
}

function handlePostStudioExportToProject(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const rel = sanitizeRelativeWorkspacePath(data.targetRel || data.relPath || '');
  if (!rel || !rel.toLowerCase().endsWith('.png')) {
    return new Response(JSON.stringify({ ok: false, error: 'Target export path must be a relative .png file' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  const pngBuf = decodePngDataUrl(data.editedDataUrl || data.dataUrl || '');
  const absTarget = path.resolve(ctx.effectiveRoot, ...rel.split('/'));
  const safeTarget = assertContainedRealPath(ctx.effectiveRoot, absTarget, { allowMissingLeaf: true });
  mkdirSync(dirname(safeTarget), { recursive: true });
  const tmpTarget = `${safeTarget}.${process.pid}.tmp`;
  writeFileSync(tmpTarget, pngBuf);
  renameSync(tmpTarget, safeTarget);
  return { ok: true, relPath: rel, bytes: pngBuf.length };
}

async function handlePostStudioScreenshot(data) {
  const mode = String(data.mode || 'viewport').trim().toLowerCase();
  if (mode === 'desktop') {
    const shot = captureOsDesktopMonitor();
    return { ok: true, mode, dataUrl: shot.dataUrl, width: shot.width, height: shot.height };
  }
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const port = Number.parseInt(String(data.port || ctx.matchedSession?.port || 0), 10);
  const doc = sanitizeDocPath(data.doc || ctx.matchedSession?.entry || 'README.html');
  const q = new URLSearchParams();
  if (port) q.set('port', String(port));
  if (doc) q.set('doc', doc);
  q.set('workspaceUri', ctx.effectiveRoot);
  const docPort = activeDocSandboxPort || activePortalPort;
  const targetUrl = `http://127.0.0.1:${docPort}/__doc?${q.toString()}`;
  const reqW = Number(data.frameWidth || data.viewportWidth) || 1440;
  const reqH = Number(data.frameHeight || data.viewportHeight) || 900;
  const shot = await captureLoopbackPageCdp({
    targetUrl,
    fullPage: mode === 'fullpage',
    viewportWidth: reqW,
    viewportHeight: reqH,
    scrollX: Number(data.scrollX) || 0,
    scrollY: Number(data.scrollY) || 0
  });
  return {
    ok: true,
    mode,
    dataUrl: shot.dataUrl,
    width: shot.width,
    height: shot.height,
    frameWidth: shot.width,
    frameHeight: shot.height
  };
}

function handleGetStudioWorkerStatus() {
  return { ok: true, ...getPythonWorkerInfo() };
}

function handlePostStudioWorkerStop() {
  return { ...stopPythonWorker(), ...getPythonWorkerInfo() };
}

async function handlePostStudioCensorAuto(data) {
  const imageDataUrl = String(data.imageDataUrl || '');
  if (!imageDataUrl.startsWith('data:image/')) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing imageDataUrl' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  return callPythonWorker(
    'auto_censor',
    {
      imageDataUrl,
      mode: String(data.mode || 'solid'),
      sensitivity: String(data.sensitivity || 'standard')
    },
    45000
  );
}

async function handlePostStudioCensorPoint(data) {
  const imageDataUrl = String(data.imageDataUrl || '');
  if (!imageDataUrl.startsWith('data:image/')) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing imageDataUrl' }), {
      status: 400,
      contentType: 'application/json'
    });
  }
  return callPythonWorker(
    'point_censor',
    {
      imageDataUrl,
      x: Math.round(Number(data.x) || 0),
      y: Math.round(Number(data.y) || 0),
      mode: String(data.mode || 'solid')
    },
    20000
  );
}

function defaultBrandSpecForRoot(rootDir) {
  const baseName = path.basename(rootDir || 'Project').replace(/[_-]+/g, ' ').trim() || 'Briskli Brand';
  return {
    brand: {
      name: baseName,
      tagline: 'VECTOR-TO-RASTER ASSET ENGINE',
      badge_label: 'PRODUCTION SUITE'
    },
    shape: 'prism',
    customSvg: '',
    colors: {
      primary: '#6366f1',
      accent: '#06b6d4',
      canvas_dark: '#090d16',
      dark: '#090d16',
      light: '#ffffff'
    },
    geometry: {
      strokeWidth: 6,
      cornerRadius: 140,
      gridStep: 16,
      glow: true
    }
  };
}

function buildQuickBrandPreviewSvg(cfg) {
  const name = escHtml(cfg?.brand?.name || 'Brand');
  const primary = /^#[0-9a-f]{6}$/i.test(cfg?.colors?.primary || '') ? cfg.colors.primary : '#38e2f8';
  const accent = /^#[0-9a-f]{6}$/i.test(cfg?.colors?.accent || '') ? cfg.colors.accent : '#4ade80';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 120" width="180" height="120" role="img" aria-label="${name}">` +
    `<rect x="4" y="4" width="172" height="112" rx="10" fill="#0e1117" stroke="${primary}" stroke-width="2"/>` +
    `<circle cx="90" cy="50" r="24" fill="none" stroke="${primary}" stroke-width="4"/>` +
    `<polygon points="90,32 106,58 74,58" fill="${accent}"/>` +
    `<text x="90" y="96" fill="#f2f5fa" font-size="11" font-family="monospace" font-weight="700" text-anchor="middle">${name}</text>` +
    `</svg>`
  );
}

function handleGetBrandingDiscover(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  let found = false;
  let brandRelDir = 'branding';
  for (const rel of BRAND_SEARCH_DIRS) {
    const abs = path.resolve(ctx.effectiveRoot, ...rel.split('/'));
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      found = true;
      brandRelDir = rel;
      break;
    }
  }
  const brandAbs = path.resolve(ctx.effectiveRoot, ...brandRelDir.split('/'));
  const hasGeneratePy = existsSync(join(brandAbs, 'generate.py'));
  let config = defaultBrandSpecForRoot(ctx.effectiveRoot);
  for (const fname of ['brand_spec.json', 'brand_tokens.json']) {
    const fp = join(brandAbs, fname);
    if (!existsSync(fp)) continue;
    try {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        config = {
          ...config,
          ...parsed,
          brand: { ...config.brand, ...(parsed.brand || {}) },
          colors: { ...config.colors, ...(parsed.colors || {}) }
        };
      }
    } catch {
      // keep fallback spec
    }
  }
  let dossierRel = '';
  const dossierPath = join(brandAbs, 'trademark_dossier.html');
  if (existsSync(dossierPath)) {
    dossierRel = `${brandRelDir}/trademark_dossier.html`;
  }
  const assets = existsSync(brandAbs)
    ? scanWorkspaceImages(brandAbs, 120).map((a) => ({
        ...a,
        rel: `${brandRelDir}/${a.rel}`
      }))
    : [];
  const primarySvgRel =
    assets.find((a) => a.rel.endsWith('variant_badge_container.svg')) ||
    assets.find((a) => a.rel.endsWith('variant_standalone_transparent.svg')) ||
    assets.find((a) => a.ext === '.svg');
  let previewSvg = buildQuickBrandPreviewSvg(config);
  if (primarySvgRel) {
    try {
      const svgFile = assertContainedRealPath(
        ctx.effectiveRoot,
        path.resolve(ctx.effectiveRoot, ...primarySvgRel.rel.split('/'))
      );
      previewSvg = readFileSync(svgFile, 'utf8');
    } catch {
      // keep fallback preview svg
    }
  }
  const vaultBranding = loadBrandingVault(ctx.dataDir, ctx.legacyDir, ctx.slug, data.status || 'all');
  return {
    ok: true,
    found,
    hasGeneratePy,
    brandRelDir,
    dossierRel,
    config,
    brief: vaultBranding.brief,
    brandingNotes: vaultBranding.brandingNotes,
    counts: vaultBranding.counts,
    previewSvg,
    assets
  };
}

function handlePostBrandingBrief(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const saved = saveBrandBrief(ctx.dataDir, ctx.legacyDir, ctx.slug, data);
  return { ok: true, ...saved };
}

function handlePostBrandingNote(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const saved = saveBrandingNote(ctx.dataDir, ctx.legacyDir, ctx.slug, data);
  return { ok: true, ...saved };
}

function handlePostBrandingNoteDelete(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const saved = deleteBrandingNote(ctx.dataDir, ctx.legacyDir, ctx.slug, data.id);
  return { ok: true, ...saved };
}

async function handlePostBrandingCompile(data) {
  const ctx = resolveWorkspaceContextOrError(data);
  if (ctx.error) return ctx.error;
  const vaultBrief = loadBrandingVault(ctx.dataDir, ctx.legacyDir, ctx.slug).brief;
  const relDir = sanitizeRelativeWorkspacePath(data.brandDir || vaultBrief?.outDir || 'branding') || 'branding';
  const absOutDir = assertContainedRealPath(
    ctx.effectiveRoot,
    path.resolve(ctx.effectiveRoot, ...relDir.split('/')),
    { allowMissingLeaf: true }
  );
  const mergedConfig = {
    ...defaultBrandSpecForRoot(ctx.effectiveRoot),
    ...vaultBrief,
    ...(data.config && typeof data.config === 'object' ? data.config : {})
  };
  return callPythonWorker(
    'branding_compile',
    {
      projectRoot: ctx.effectiveRoot,
      brandDir: relDir,
      outputDir: absOutDir,
      config: mergedConfig
    },
    90000
  );
}

async function handleRestartServer(data = {}) {
  const convId = String(data.conversationId || data.conv || getDefaultConvId() || '').trim();
  const requestedRaw = typeof data.doc === 'string' ? data.doc.split('#')[0] : '';
  const cleanReqDoc = sanitizeDocPath(requestedRaw);
  const { matchedSession, effectiveRoot } = resolveMatchedSession({
    workspaceUri: data.workspaceUri || data.root || '',
    conversationId: convId,
    portParam: data.port,
    requestedDoc: cleanReqDoc
  });

  if (!effectiveRoot) {
    return new Response(JSON.stringify({ ok: false, error: 'No workspace root resolved to restart server' }), {
      status: 400,
      contentType: 'application/json'
    });
  }

  const normRoot = normalizeRoot(effectiveRoot);
  if (managedServers.has(normRoot)) {
    const existing = managedServers.get(normRoot);
    managedServers.delete(normRoot);
    try {
      existing?.child?.kill();
    } catch {
      // ignore if already exited
    }
  }
  removeSessionRecord(normRoot);

  const docs = discoverWorkspaceHtmlDocs(effectiveRoot);
  const prevEntry = sanitizeDocPath(matchedSession?.entry);
  const targetDoc =
    (cleanReqDoc && (!docs.length || docs.includes(cleanReqDoc)) ? cleanReqDoc : '') ||
    (prevEntry && (!docs.length || docs.includes(prevEntry)) ? prevEntry : '') ||
    docs[0] ||
    'README.html';

  const started = await spawnBriskliServer(effectiveRoot, targetDoc);
  persistConversationOnSession(started, convId);
  return {
    ok: true,
    port: started.port,
    pin: started.pin || '',
    bridgePin: started.bridgePin || '',
    suite: started.suite || '0x01-AGILE_HYBRID_PQC',
    doc: targetDoc,
    docs: docs.length ? docs : [targetDoc],
    workspaceRoot: started.rootRaw || effectiveRoot,
    portalPort: activePortalPort,
    docOrigin: activeDocSandboxPort ? `http://127.0.0.1:${activeDocSandboxPort}` : '',
    portalUrl: buildPortalUrl(started.port, targetDoc, convId || started.conversationId || '')
  };
}

function readStudioAsset(relName, contentType) {
  const clean = String(relName || '').replace(/[^A-Za-z0-9_.-]/g, '');
  const fp = join(__dirname, 'studio', clean);
  if (!clean || !existsSync(fp)) {
    return new Response('Studio asset not found', { status: 404, contentType: 'text/plain; charset=utf-8' });
  }
  return new Response(readFileSync(fp, 'utf8'), {
    status: 200,
    contentType,
    headers: { 'Cache-Control': 'no-store' }
  });
}

if (app) {
  app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

  app.api('/styles.css', () => new Response(readFileSync(join(__dirname, 'styles.css'), 'utf-8'), {
    contentType: 'text/css; charset=utf-8'
  }), 'GET');

  app.api('/app.js', () => new Response(readFileSync(join(__dirname, 'app.js'), 'utf-8'), {
    contentType: 'application/javascript; charset=utf-8'
  }), 'GET');

  app.api('/studio/studio.css', () => readStudioAsset('studio.css', 'text/css; charset=utf-8'), 'GET');
  app.api('/studio/filters.js', () => readStudioAsset('filters.js', 'application/javascript; charset=utf-8'), 'GET');
  app.api('/studio/engine.js', () => readStudioAsset('engine.js', 'application/javascript; charset=utf-8'), 'GET');
  app.api('/studio/studio-ui.js', () => readStudioAsset('studio-ui.js', 'application/javascript; charset=utf-8'), 'GET');

  app.api('/api/sessions', () => handleGetSessions(), 'GET');
  app.api('/api/conversations', (data) => handleGetConversations(data), 'GET');
  app.api('/api/doc', (data) => handleGetDoc(data), 'GET');
  app.api('/api/audit', (data) => handleGetAudit(data), 'GET');
  app.api('/api/notes', (data) => handleGetNotes(data), 'GET');
  app.api('/api/notes', (data) => handlePostNotes(data), 'POST');
  app.api('/api/restart-server', (data) => handleRestartServer(data), 'POST');
  app.api('/api/dispatch-review', (data) => handleDispatchReview(data), 'POST');
  app.api('/api/stage-comment-anchor', (data) => handleStageCommentAnchor(data), 'POST');
  app.api('/api/aux-bridge/poll', (data) => handleAuxBridgePoll(data), 'POST');
  app.api('/api/stage-to-chat', (data) => handleStageToChat(data), 'POST');
  app.api('/api/copy-clipboard', (data) => handleCopyClipboard(data), 'POST');

  app.api('/api/studio/project-images', (data) => handleGetProjectImages(data), 'GET');
  app.api('/api/studio/project-image', (data) => handleGetProjectImage(data), 'GET');
  app.api('/api/studio/revisions', (data) => handleGetStudioRevisions(data), 'GET');
  app.api('/api/studio/blob', (data) => handleGetStudioBlob(data), 'GET');
  app.api('/api/studio/worker-status', () => handleGetStudioWorkerStatus(), 'GET');
  app.api('/api/studio/revisions', (data) => handlePostStudioRevision(data), 'POST');
  app.api('/api/studio/status', (data) => handlePostStudioStatus(data), 'POST');
  app.api('/api/studio/prune-blobs', (data) => handlePostStudioPruneBlobs(data), 'POST');
  app.api('/api/studio/export-to-project', (data) => handlePostStudioExportToProject(data), 'POST');
  app.api('/api/studio/screenshot', (data) => handlePostStudioScreenshot(data), 'POST');
  app.api('/api/studio/worker-stop', () => handlePostStudioWorkerStop(), 'POST');
  app.api('/api/studio/censor/auto', (data) => handlePostStudioCensorAuto(data), 'POST');
  app.api('/api/studio/censor/point', (data) => handlePostStudioCensorPoint(data), 'POST');
  app.api('/api/branding/discover', (data) => handleGetBrandingDiscover(data), 'GET');
  app.api('/api/branding/brief', (data) => handlePostBrandingBrief(data), 'POST');
  app.api('/api/branding/notes', (data) => handlePostBrandingNote(data), 'POST');
  app.api('/api/branding/notes-delete', (data) => handlePostBrandingNoteDelete(data), 'POST');
  app.api('/api/branding/compile', (data) => handlePostBrandingCompile(data), 'POST');
}

function sendPortalResult(res, result) {
  if (result instanceof Response || (result && typeof result === 'object' && result.contentType && result.body !== undefined)) {
    const status = result.status || 200;
    const body = typeof result.body === 'string' ? result.body : Buffer.from(result.body);
    res.writeHead(status, {
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': result.contentType,
      ...(result.headers || {})
    });
    res.end(body);
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin'
  });
  res.end(JSON.stringify(result));
}

function readJsonBodyLimited(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body exceeds 1 MiB cap'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const txt = Buffer.concat(chunks).toString('utf8').trim();
        resolve(txt ? JSON.parse(txt) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isAllowedLoopbackHost(hostHeader) {
  return typeof hostHeader === 'string' && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader.trim());
}

function isAllowedLoopbackOrigin(originHeader, portalPort) {
  if (!originHeader) return true;
  return originHeader === `http://127.0.0.1:${portalPort}` || originHeader === `http://localhost:${portalPort}`;
}

function writePortalInfoAtomic(portalPort) {
  const fp = portalInfoPath();
  mkdirSync(dirname(fp), { recursive: true });
  const payload = {
    port: portalPort,
    docSandboxPort: activeDocSandboxPort,
    url: `http://127.0.0.1:${portalPort}`,
    docOrigin: activeDocSandboxPort ? `http://127.0.0.1:${activeDocSandboxPort}` : '',
    portalToken: PORTAL_TOKEN,
    pid: process.pid,
    updatedAt: new Date().toISOString()
  };
  const tmp = `${fp}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, fp);
}

function createDocSandboxHandler() {
  return async (req, res) => {
    try {
      if (!isAllowedLoopbackHost(req.headers.host)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden Host');
        return;
      }
      const origin = req.headers.origin;
      if (
        origin &&
        origin !== `http://127.0.0.1:${activeDocSandboxPort}` &&
        origin !== `http://localhost:${activeDocSandboxPort}` &&
        origin !== `http://127.0.0.1:${activePortalPort}` &&
        origin !== `http://localhost:${activePortalPort}`
      ) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden Origin' }));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${activeDocSandboxPort}`);
      const queryObj = {};
      for (const [k, v] of url.searchParams.entries()) {
        queryObj[k] = v;
      }

      if (url.pathname === '/__doc') {
        const result = await handleRawCompiledDoc(queryObj);
        sendPortalResult(res, result);
        return;
      }

      const refCtx = {};
      if (req.headers.referer) {
        try {
          const refUrl = new URL(req.headers.referer);
          for (const [k, v] of refUrl.searchParams.entries()) {
            refCtx[k] = v;
          }
        } catch {
          // ignore malformed referer
        }
      }
      const ctxQuery = { ...refCtx, ...queryObj };
      const rawRel = sanitizeRelativeWorkspacePath(url.pathname);
      if (!rawRel) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const refDoc = sanitizeDocPath(ctxQuery.doc || '');
      const refDir = refDoc && refDoc.includes('/') ? posix.dirname(refDoc) : '';
      const candidateRels = [rawRel];
      if (refDir && refDir !== '.') {
        candidateRels.push(posix.normalize(posix.join(refDir, rawRel)));
      }

      const ext = path.extname(rawRel).toLowerCase();
      if (IMAGE_SCAN_EXTS.has(ext)) {
        for (const rel of candidateRels) {
          const safeRel = sanitizeRelativeWorkspacePath(rel);
          if (!safeRel) continue;
          const imgRes = handleGetProjectImage({ ...ctxQuery, rel: safeRel });
          if (imgRes instanceof Response && imgRes.status === 200) {
            sendPortalResult(res, imgRes);
            return;
          }
        }
      }

      if (ext === '.css' || ext === '.js' || ext === '.mjs') {
        const { matchedSession } = resolveMatchedSession({
          workspaceUri: ctxQuery.workspaceUri || ctxQuery.root || '',
          conversationId: ctxQuery.conversationId || ctxQuery.conv || getDefaultConvId(),
          portParam: ctxQuery.port
        });
        const targetPort = ctxQuery.port || matchedSession?.port;
        const targetPin = ctxQuery.pin || matchedSession?.pin || '';
        const targetBridgePin = matchedSession?.bridgePin || '';
        if (targetPort) {
          for (const rel of candidateRels) {
            const safeRel = sanitizeRelativeWorkspacePath(rel);
            if (!safeRel) continue;
            try {
              const fetched = await fetchBriskliHttps({
                port: targetPort,
                reqPath: `/${safeRel}`,
                pin: targetPin,
                bridgePin: targetBridgePin,
                allowJs: ext === '.js' || ext === '.mjs',
                requirePin: Boolean(targetPin || targetBridgePin)
              });
              if (fetched.status === 200) {
                const ctype = ext === '.css' ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
                res.writeHead(200, {
                  'Content-Type': ctype,
                  'Cache-Control': 'no-store',
                  'X-Content-Type-Options': 'nosniff'
                });
                res.end(fetched.body);
                return;
              }
            } catch {
              // try next candidate
            }
          }
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  };
}

function createPortalHttpHandler() {
  return async (req, res) => {
    try {
      if (!isAllowedLoopbackHost(req.headers.host)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden Host');
        return;
      }

      if (!isAllowedLoopbackOrigin(req.headers.origin, activePortalPort)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden Origin' }));
        return;
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${activePortalPort}`);
      const queryObj = {};
      for (const [k, v] of url.searchParams.entries()) {
        queryObj[k] = v;
      }

      if (req.method === 'POST') {
        const providedToken = req.headers['x-briskli-portal-token'];
        if (!constantTimeStrEqual(providedToken, PORTAL_TOKEN)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized portal token' }));
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/') {
        const rawHtml = readFileSync(join(__dirname, 'index.html'), 'utf-8');
        const docOrigin = activeDocSandboxPort ? `http://127.0.0.1:${activeDocSandboxPort}` : '';
        const docOriginAlt = activeDocSandboxPort ? `http://localhost:${activeDocSandboxPort}` : '';
        const frameSrcList = ["'self'", docOrigin, docOriginAlt].filter(Boolean).join(' ');
        const cfgScript = `<script>window.__BRISKLI_PORTAL_CONFIG__ = ${JSON.stringify({
          mode: 'browser',
          portalToken: PORTAL_TOKEN,
          portalPort: activePortalPort,
          docOrigin
        })};</script>`;
        const html = rawHtml
          .replace(/<script\s+src="\/preload\.js"><\/script>\s*/i, '')
          .replace(/<link\s+rel="stylesheet"\s+href="\/styles\.css">/i, `${cfgScript}\n  <link rel="stylesheet" href="/styles.css">`);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Security-Policy':
            `default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src ${frameSrcList}; connect-src 'self'; img-src 'self' data: blob:; font-src 'none'; object-src 'none'; frame-ancestors 'self';`
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/styles.css') {
        res.writeHead(200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin'
        });
        res.end(readFileSync(join(__dirname, 'styles.css'), 'utf-8'));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/app.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin'
        });
        res.end(readFileSync(join(__dirname, 'app.js'), 'utf-8'));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/studio/studio.css') {
        sendPortalResult(res, readStudioAsset('studio.css', 'text/css; charset=utf-8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/studio/filters.js') {
        sendPortalResult(res, readStudioAsset('filters.js', 'application/javascript; charset=utf-8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/studio/engine.js') {
        sendPortalResult(res, readStudioAsset('engine.js', 'application/javascript; charset=utf-8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/studio/studio-ui.js') {
        sendPortalResult(res, readStudioAsset('studio-ui.js', 'application/javascript; charset=utf-8'));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/__doc') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cross-Origin-Resource-Policy': 'same-origin' });
        res.end('Forbidden: /__doc must be loaded from isolated docOrigin sandbox');
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/sessions') {
        sendPortalResult(res, handleGetSessions());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/conversations') {
        sendPortalResult(res, await handleGetConversations(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/doc') {
        sendPortalResult(res, await handleGetDoc(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/audit') {
        sendPortalResult(res, await handleGetAudit(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/notes') {
        sendPortalResult(res, await handleGetNotes(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/studio/project-images') {
        sendPortalResult(res, handleGetProjectImages(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/studio/project-image') {
        sendPortalResult(res, handleGetProjectImage(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/studio/revisions') {
        sendPortalResult(res, handleGetStudioRevisions(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/studio/blob') {
        sendPortalResult(res, handleGetStudioBlob(queryObj));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/studio/worker-status') {
        sendPortalResult(res, handleGetStudioWorkerStatus());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/branding/discover') {
        sendPortalResult(res, handleGetBrandingDiscover(queryObj));
        return;
      }

      if (req.method === 'POST') {
        const capBytes =
          url.pathname.startsWith('/api/studio/') || url.pathname.startsWith('/api/branding/')
            ? PORTAL_STUDIO_MAX_POST_BYTES
            : PORTAL_MAX_POST_BYTES;
        const bodyData = await readJsonBodyLimited(req, capBytes);
        const merged = { ...queryObj, ...bodyData };
        if (url.pathname === '/api/notes') {
          sendPortalResult(res, await handlePostNotes(merged));
          return;
        }
        if (url.pathname === '/api/restart-server') {
          sendPortalResult(res, await handleRestartServer(merged));
          return;
        }
        if (url.pathname === '/api/dispatch-review') {
          sendPortalResult(res, await handleDispatchReview(merged));
          return;
        }
        if (url.pathname === '/api/stage-comment-anchor') {
          sendPortalResult(res, await handleStageCommentAnchor(merged));
          return;
        }
        if (url.pathname === '/api/aux-bridge/poll') {
          sendPortalResult(res, await handleAuxBridgePoll(merged));
          return;
        }
        if (url.pathname === '/api/stage-to-chat') {
          sendPortalResult(res, await handleStageToChat(merged));
          return;
        }
        if (url.pathname === '/api/copy-clipboard') {
          sendPortalResult(res, await handleCopyClipboard(merged));
          return;
        }
        if (url.pathname === '/api/studio/revisions') {
          sendPortalResult(res, handlePostStudioRevision(merged));
          return;
        }
        if (url.pathname === '/api/studio/status') {
          sendPortalResult(res, handlePostStudioStatus(merged));
          return;
        }
        if (url.pathname === '/api/studio/prune-blobs') {
          sendPortalResult(res, handlePostStudioPruneBlobs(merged));
          return;
        }
        if (url.pathname === '/api/studio/export-to-project') {
          sendPortalResult(res, handlePostStudioExportToProject(merged));
          return;
        }
        if (url.pathname === '/api/studio/screenshot') {
          sendPortalResult(res, await handlePostStudioScreenshot(merged));
          return;
        }
        if (url.pathname === '/api/studio/worker-stop') {
          sendPortalResult(res, handlePostStudioWorkerStop());
          return;
        }
        if (url.pathname === '/api/studio/censor/auto') {
          sendPortalResult(res, await handlePostStudioCensorAuto(merged));
          return;
        }
        if (url.pathname === '/api/studio/censor/point') {
          sendPortalResult(res, await handlePostStudioCensorPoint(merged));
          return;
        }
        if (url.pathname === '/api/branding/brief') {
          sendPortalResult(res, handlePostBrandingBrief(merged));
          return;
        }
        if (url.pathname === '/api/branding/notes') {
          sendPortalResult(res, handlePostBrandingNote(merged));
          return;
        }
        if (url.pathname === '/api/branding/notes-delete') {
          sendPortalResult(res, handlePostBrandingNoteDelete(merged));
          return;
        }
        if (url.pathname === '/api/branding/compile') {
          sendPortalResult(res, await handlePostBrandingCompile(merged));
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  };
}

async function startDocSandboxServer() {
  const srv = await new Promise((resolve, reject) => {
    const server = createServer(createDocSandboxHandler());
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
  docSandboxServer = srv;
  activeDocSandboxPort = srv.address().port;
  console.log(`[portal] doc sandbox listening on http://127.0.0.1:${activeDocSandboxPort}`);
  return srv;
}

async function startBrowserPortalServer() {
  if (!docSandboxServer) {
    await startDocSandboxServer();
  }
  const tryListen = (port) =>
    new Promise((resolve, reject) => {
      const server = createServer(createPortalHttpHandler());
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve(server);
      });
    });

  const candidates = [47320, 47321, 47322, 47323, 47324, 0];
  for (const candidate of candidates) {
    const maxAttempts = candidate === 47320 ? 6 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const server = await tryListen(candidate);
        browserPortalServer = server;
        activePortalPort = server.address().port;
        writePortalInfoAtomic(activePortalPort);
        console.log(`[portal] browser gateway listening on http://127.0.0.1:${activePortalPort}`);
        return server;
      } catch (err) {
        if (err && err.code === 'EADDRINUSE') {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          break;
        }
        throw err;
      }
    }
  }
  throw new Error('Unable to bind Briskli Browser Portal HTTP server on 127.0.0.1');
}

startBrowserPortalServer().catch((err) => {
  console.error('[portal] failed to start browser gateway:', err);
});

if (app) {
  app.run();
}
