/**
 * On-demand Python AI / AgentMagick stdio JSON-RPC supervisor (zero idle VRAM).
 * Spawns `worker/briskli_worker.py` only when invoked and tears it down cleanly
 * after idle timeout or explicit Free VRAM / Stop Worker requests.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path, { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const WORKER_SCRIPT = path.resolve(__dirname, '../../worker/briskli_worker.py');
const IDLE_TTL_MS = 180_000;

let activeChild = null;
let stdoutBuf = '';
let stderrTail = '';
let pendingQueue = Promise.resolve();
let nextRpcId = 1;
let idleTimer = null;
const inflight = new Map();

export function resolvePythonBin() {
  const names = process.platform === 'win32' ? ['python.exe'] : ['python3', 'python'];
  const candidates = [];
  if (process.env.BRISKLI_PYTHON) candidates.push(process.env.BRISKLI_PYTHON);
  for (const n of names) {
    candidates.push(
      path.resolve(__dirname, '../../runtime/python', n),
      path.resolve(__dirname, '../../../runtime/python', n),
      join(homedir(), '.briskli', 'runtime', 'python', n)
    );
  }
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    for (const n of names) {
      candidates.push(join(clean, n));
    }
  }
  for (const cand of candidates) {
    try {
      if (cand && existsSync(cand) && statSync(cand).isFile()) {
        return cand;
      }
    } catch {
      // skip invalid entry
    }
  }
  return '';
}

function resetIdleTimer() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    stopPythonWorker();
  }, IDLE_TTL_MS);
}

export function getPythonWorkerInfo() {
  return {
    running: Boolean(activeChild && activeChild.exitCode === null),
    pid: activeChild?.pid || null,
    pythonBin: resolvePythonBin(),
    scriptExists: existsSync(WORKER_SCRIPT),
    workerScript: WORKER_SCRIPT
  };
}

export function stopPythonWorker() {
  clearTimeout(idleTimer);
  idleTimer = null;
  if (activeChild) {
    const child = activeChild;
    activeChild = null;
    try {
      if (child.exitCode === null) {
        try {
          child.stdin?.write(JSON.stringify({ id: 0, method: 'shutdown', params: {} }) + '\n', 'utf8');
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            if (child.exitCode === null) child.kill();
          } catch {
            // ignore
          }
        }, 120).unref?.();
      }
    } catch {
      // ignore
    }
  }
  for (const [id, entry] of inflight.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Python worker stopped'));
    inflight.delete(id);
  }
  return { ok: true, stopped: true };
}

function ensureWorkerSpawned() {
  if (activeChild && activeChild.exitCode === null) {
    return activeChild;
  }
  if (!existsSync(WORKER_SCRIPT)) {
    throw new Error(`Missing Python worker script at ${WORKER_SCRIPT}`);
  }
  const pyBin = resolvePythonBin();
  if (!pyBin) {
    throw new Error('Python 3 runtime not found (set BRISKLI_PYTHON or install Python 3)');
  }
  stdoutBuf = '';
  stderrTail = '';
  const child = spawn(pyBin, ['-u', WORKER_SCRIPT], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    for (const ln of lines) {
      const trimmed = ln.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const entry = inflight.get(msg.id);
      if (!entry) continue;
      clearTimeout(entry.timer);
      inflight.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error));
      } else {
        entry.resolve(msg.result);
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048);
  });

  child.once('exit', (code) => {
    if (activeChild === child) {
      activeChild = null;
    }
    const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(-240)}` : '';
    for (const [id, entry] of inflight.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`Python worker exited unexpectedly (${code ?? 'signal'})${detail}`));
      inflight.delete(id);
    }
  });

  activeChild = child;
  return child;
}

export function callPythonWorker(method, params = {}, timeoutMs = 45000) {
  const run = () =>
    new Promise((resolve, reject) => {
      let child;
      try {
        child = ensureWorkerSpawned();
      } catch (err) {
        reject(err);
        return;
      }
      resetIdleTimer();
      const id = nextRpcId++;
      const timer = setTimeout(() => {
        inflight.delete(id);
        reject(new Error(`Python worker timed out on ${method}`));
      }, timeoutMs);
      inflight.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n', 'utf8');
      } catch (err) {
        clearTimeout(timer);
        inflight.delete(id);
        reject(err);
      }
    });

  const next = pendingQueue.then(run, run);
  pendingQueue = next.catch(() => {});
  return next;
}
