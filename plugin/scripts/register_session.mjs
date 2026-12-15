#!/usr/bin/env node
/**
 * Registers an active Briskli 2.0 loopback HTTPS session into Antigravity's
 * sidecar_data directory so the `briskli/viewer` Aux Pane can resolve it
 * automatically by workspace path or conversation ID.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      out[k.slice(2)] = argv[++i];
    }
  }
  return out;
}

function normalizeRoot(dir) {
  return path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function probeLoopbackPort(portNum, timeoutMs = 220) {
  return new Promise((resolve) => {
    const p = Number.parseInt(String(portNum), 10);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      resolve(false);
      return;
    }
    const sock = net.createConnection({ host: '127.0.0.1', port: p });
    let done = false;
    const finish = (alive) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve(alive);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

async function acquireLockFile(lockPath, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
      fs.closeSync(fd);
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 10000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // ignore race
        }
        await new Promise((r) => setTimeout(r, 25));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Timed out waiting for sessions lockfile: ${lockPath}`);
}

const args = parseArgs(process.argv.slice(2));
if (!args.root || !args.port) {
  console.error('Usage: node register_session.mjs --root <dir> --port <int> [--pin <spki>] [--bridge-pin <spki>] [--suite <str>] [--entry <rel_html>] [--conv <conversationId>]');
  process.exit(1);
}

const port = Number.parseInt(args.port, 10);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error(`Invalid port: ${args.port}`);
  process.exit(1);
}

const appDataDir = (() => {
  if (process.env.BRISKLI_APPDATA_DIR) return path.resolve(process.env.BRISKLI_APPDATA_DIR);
  const raw = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (raw) {
    const fwd = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    const stripped = fwd.replace(/\/sidecar_data\/[^/]+\/[^/]+\/data$/i, '');
    return path.resolve(stripped || raw);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity');
})();

const dataDir = path.join(appDataDir, 'sidecar_data', 'briskli');
const sessionsFile = path.join(dataDir, 'sessions.json');
const lockFile = `${sessionsFile}.lock`;
const portalFile = path.join(dataDir, 'portal.json');
fs.mkdirSync(dataDir, { recursive: true });

const rootRaw = path.resolve(args.root);
const norm = normalizeRoot(rootRaw);
const entry = (args.entry || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

let store = { sessions: {} };
let prunedCount = 0;

await acquireLockFile(lockFile);
try {
  try {
    if (fs.existsSync(sessionsFile)) {
      const parsed = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
        store = parsed;
      }
    }
  } catch {
    store = { sessions: {} };
  }

  const existingEntries = Object.entries(store.sessions).filter(([k]) => k !== norm);
  const probeResults = await Promise.all(
    existingEntries.map(async ([k, s]) => ({
      key: k,
      alive: await probeLoopbackPort(s?.port)
    }))
  );
  for (const { key, alive } of probeResults) {
    if (!alive) {
      delete store.sessions[key];
      prunedCount += 1;
    }
  }

  store.sessions[norm] = {
    root: norm,
    rootRaw,
    port,
    pin: args.pin || '',
    bridgePin: args['bridge-pin'] || '',
    suite: args.suite || '0x01-AGILE_HYBRID_PQC',
    entry,
    conversationId: args.conv || '',
    updatedAt: new Date().toISOString()
  };

  const tmpFile = `${sessionsFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, sessionsFile);
} finally {
  try {
    if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
  } catch {
    // ignore
  }
}

let portalPort = 47320;
try {
  if (fs.existsSync(portalFile)) {
    const pJson = JSON.parse(fs.readFileSync(portalFile, 'utf8'));
    if (Number.isInteger(pJson?.port)) portalPort = pJson.port;
  }
} catch {
  // use default 47320
}

const pq = new URLSearchParams();
pq.set('port', String(port));
if (entry) pq.set('doc', entry);
if (args.conv) pq.set('conv', args.conv);
const portalUrl = `http://127.0.0.1:${portalPort}/?${pq.toString()}`;
const sidecarUrl = `sidecar://briskli/viewer/?port=${port}&doc=${encodeURIComponent(entry || 'README.html')}`;

console.log(JSON.stringify({ ok: true, sessionsFile, portalUrl, sidecarUrl, prunedCount, session: store.sessions[norm] }));
