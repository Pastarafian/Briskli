/**
 * Briskli 2.0 Loopback & Local Screenshot Backends (zero npm dependencies).
 * Supports:
 *  - Visible Viewport via temporary headless Chromium/Edge CDP over 127.0.0.1
 *  - Full Scrollable Page via CDP captureBeyondViewport
 *  - Full OS Desktop Monitor via native Win32 DPI-aware screen capture (or scrot/screencapture on POSIX)
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';

export function detectLocalBrowserExe() {
  const candidates = [];
  if (process.env.BRISKLI_BROWSER_PATH) candidates.push(process.env.BRISKLI_BROWSER_PATH);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const lad = process.env.LOCALAPPDATA || '';
    candidates.push(
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(lad, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  }
  return candidates.find((p) => p && existsSync(p)) || '';
}

function cdpRpc(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1e9) + 1;
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error(`CDP timeout on ${method}`));
    }, 15000);

    function onMsg(ev) {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (msg.id === id) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        if (msg.error) {
          reject(new Error(msg.error.message || `CDP error in ${method}`));
        } else {
          resolve(msg.result || {});
        }
      }
    }

    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function readPngDimensions(buf) {
  if (!buf || buf.length < 24) return { width: 0, height: 0 };
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

export async function captureLoopbackPageCdp({
  targetUrl,
  fullPage = false,
  viewportWidth = 1440,
  viewportHeight = 900,
  scrollX = 0,
  scrollY = 0
}) {
  const u = new URL(targetUrl);
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    throw new Error('Screenshot URL must target 127.0.0.1 loopback only');
  }
  const browserExe = detectLocalBrowserExe();
  if (!browserExe) {
    throw new Error('No local Chromium/Chrome/Edge browser found for headless page screenshot');
  }

  const profileDir = join(tmpdir(), `briskli_cdp_${process.pid}_${Date.now()}`);
  mkdirSync(profileDir, { recursive: true });

  let proc = null;
  let ws = null;
  try {
    const wsEndpoint = await new Promise((resolve, reject) => {
      proc = spawn(
        browserExe,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--hide-scrollbars',
          `--user-data-dir=${profileDir}`,
          '--remote-debugging-address=127.0.0.1',
          '--remote-debugging-port=0',
          `--window-size=${viewportWidth},${viewportHeight}`,
          'about:blank'
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let errBuf = '';
      let settled = false;
      const t = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Headless browser launch timeout: ${errBuf.slice(0, 240)}`));
        }
      }, 12000);

      const onData = (chunk) => {
        errBuf += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/i.exec(errBuf);
        if (m && !settled) {
          settled = true;
          clearTimeout(t);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
      proc.once('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(t);
          reject(new Error(`Headless browser exited early (${code}): ${errBuf.slice(0, 240)}`));
        }
      });
    });

    const browserWs = new WebSocket(wsEndpoint);
    await new Promise((res, rej) => {
      browserWs.addEventListener('open', res, { once: true });
      browserWs.addEventListener('error', () => rej(new Error('CDP WebSocket connect failed')), { once: true });
    });

    const targetsRes = await cdpRpc(browserWs, 'Target.getTargets');
    let pageTarget = (targetsRes.targetInfos || []).find((t) => t.type === 'page');
    if (!pageTarget) {
      const created = await cdpRpc(browserWs, 'Target.createTarget', { url: 'about:blank' });
      pageTarget = { targetId: created.targetId };
    }
    browserWs.close();

    const parsedWs = new URL(wsEndpoint);
    const pageWsUrl = `ws://127.0.0.1:${parsedWs.port}/devtools/page/${pageTarget.targetId}`;
    ws = new WebSocket(pageWsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('CDP Page WebSocket failed')), { once: true });
    });

    await cdpRpc(ws, 'Page.enable');
    await cdpRpc(ws, 'Emulation.setDeviceMetricsOverride', {
      width: Math.max(320, Math.min(3840, Number(viewportWidth) || 1440)),
      height: Math.max(240, Math.min(2160, Number(viewportHeight) || 900)),
      deviceScaleFactor: 1,
      mobile: false
    });

    const loaded = new Promise((res) => {
      const handler = (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
          if (msg.method === 'Page.loadEventFired') {
            ws.removeEventListener('message', handler);
            res();
          }
        } catch {
          // ignore
        }
      };
      ws.addEventListener('message', handler);
      setTimeout(() => {
        ws.removeEventListener('message', handler);
        res();
      }, 6000);
    });

    await cdpRpc(ws, 'Page.navigate', { url: targetUrl });
    await loaded;
    await new Promise((r) => setTimeout(r, 350));

    const capW = Math.max(320, Math.min(3840, Number(viewportWidth) || 1440));
    const capH = Math.max(240, Math.min(2160, Number(viewportHeight) || 900));
    let shotParams = { format: 'png', fromSurface: true };
    if (fullPage) {
      const metrics = await cdpRpc(ws, 'Page.getLayoutMetrics');
      const content = metrics.cssContentSize || metrics.contentSize || { width: capW, height: capH };
      const fullW = Math.min(3840, Math.max(320, Math.ceil(content.width || capW)));
      const fullH = Math.min(12000, Math.max(240, Math.ceil(content.height || capH)));
      shotParams = {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: fullW, height: fullH, scale: 1 }
      };
    } else if ((Number(scrollX) || 0) > 0 || (Number(scrollY) || 0) > 0) {
      const metrics = await cdpRpc(ws, 'Page.getLayoutMetrics');
      const content = metrics.cssContentSize || metrics.contentSize || { width: capW, height: capH };
      const maxX = Math.max(0, Math.ceil((content.width || capW) - capW));
      const maxY = Math.max(0, Math.ceil((content.height || capH) - capH));
      const sx = Math.max(0, Math.min(maxX, Math.round(Number(scrollX) || 0)));
      const sy = Math.max(0, Math.min(maxY, Math.round(Number(scrollY) || 0)));
      shotParams = {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: sx, y: sy, width: capW, height: capH, scale: 1 }
      };
    }

    const shot = await cdpRpc(ws, 'Page.captureScreenshot', shotParams);
    const pngBuf = Buffer.from(shot.data || '', 'base64');
    const dims = readPngDimensions(pngBuf);
    return {
      buffer: pngBuf,
      dataUrl: `data:image/png;base64,${pngBuf.toString('base64')}`,
      width: dims.width,
      height: dims.height
    };
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    try {
      proc?.kill();
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // ignore transient Windows file handle
      }
    }, 300);
  }
}

export function captureOsDesktopMonitor() {
  const tmpPng = join(tmpdir(), `briskli_desktop_${process.pid}_${Date.now()}.png`);
  try {
    if (process.platform === 'win32') {
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
        '$sig = \'[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\'',
        '$u32 = Add-Type -MemberDefinition $sig -Name "Win32DPI" -Namespace "Brk" -PassThru',
        '$null = $u32::SetProcessDPIAware()',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
        '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)',
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)',
        `$bmp.Save('${tmpPng.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
        '$g.Dispose(); $bmp.Dispose()'
      ].join('\n');
      const encodedPs = Buffer.from(psScript, 'utf16le').toString('base64');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPs], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000
      });
    } else if (process.platform === 'darwin') {
      execFileSync('screencapture', ['-x', tmpPng], { timeout: 8000 });
    } else {
      execFileSync('scrot', [tmpPng], { timeout: 8000 });
    }
    const buf = readFileSync(tmpPng);
    const dims = readPngDimensions(buf);
    return {
      buffer: buf,
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
      width: dims.width,
      height: dims.height
    };
  } finally {
    try {
      if (existsSync(tmpPng)) rmSync(tmpPng, { force: true });
    } catch {
      // ignore
    }
  }
}
