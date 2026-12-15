(() => {
  const $ = (id) => document.getElementById(id);

  const rawSearch =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    window.location.search ||
    '';
  const initParams = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`);
  const portalCfg = window.__BRISKLI_PORTAL_CONFIG__ || null;
  const isBrowserPortal = Boolean(portalCfg && portalCfg.mode === 'browser');
  const portalToken = isBrowserPortal && typeof portalCfg?.portalToken === 'string' ? portalCfg.portalToken : '';
  const initialDocOrigin = isBrowserPortal && typeof portalCfg?.docOrigin === 'string' ? portalCfg.docOrigin : '';
  if (portalCfg && typeof portalCfg === 'object' && 'portalToken' in portalCfg) {
    try {
      delete portalCfg.portalToken;
    } catch {
      portalCfg.portalToken = '';
    }
  }

  const state = {
    port: initParams.get('port') || '',
    pin: initParams.get('pin') || '',
    doc: initParams.get('doc') || '',
    hash: initParams.get('hash') || '',
    workspaceUri: initParams.get('workspaceUri') || initParams.get('root') || '',
    conversationId: initParams.get('conv') || initParams.get('conversationId') || window.sidecar?.conversationId || '',
    sessionConversationId: '',
    portalPort: portalCfg?.portalPort || 47320,
    docOrigin: initialDocOrigin,
    workspaceRoot: '',
    docs: [],
    docOutline: [],
    frameViewport: { scrollX: 0, scrollY: 0, innerWidth: 0, innerHeight: 0 },
    title: '',
    fileUri: '',
    loading: false,
    selection: '',
    selectionSection: '',
    selectionSelector: '',
    selectionOffset: -1,
    selectionBodyOffset: -1,
    selectionSource: '',
    selectionGuardUntil: 0,
    latchedSelection: null,
    pickMode: false,
    draftsByDoc: Object.create(null),
    notes: [],
    quotes: [],
    notesLoaded: false,
    placeholderValues: {},
    placeholderMetaByKey: Object.create(null),
    placeholders: [],
    signOff: null,
    audit: null,
    auditDrawerOpen: false,
    stepperOpen: false,
    panelOpen: false,
    quotesOpen: false,
    panelTab: 'notes',
    editingNoteId: '',
    activeCommentId: '',
    popoverCommentId: '',
    popoverEditing: false,
    pendingOpenPopoverId: '',
    pendingJump: null,
    markerPositions: [],
    renderedMarkers: [],
    conversations: [],
    sendingToAgent: false,
    restartingServer: false,
    notesFilter: 'open',
    quotesFilter: 'open',
    tabsCollapsed: false,
    closedDocs: [],
    tabsUiLoadedKey: '',
    pendingDispatchIds: null,
    dragCropActive: false
  };

  const els = {
    lamp: $('lamp'),
    addrPill: $('addr-pill'),
    cryptoPill: $('crypto-pill'),
    nodePill: $('node-pill'),
    auditPill: $('audit-pill'),
    btnComment: $('btn-comment'),
    btnPickTop: $('btn-pick-top'),
    btnNotes: $('btn-notes'),
    btnQuotes: $('btn-quotes'),
    btnSendQuotesTop: $('btn-send-quotes-top'),
    btnSendTop: $('btn-send-top'),
    btnSignoff: $('btn-signoff'),
    btnImageMenu: $('btn-image-menu'),
    imageMenuDropdown: $('image-menu-dropdown'),
    btnToggleTabs: $('btn-toggle-tabs'),
    btnReload: $('btn-reload'),
    btnRestartServer: $('btn-restart-server'),
    btnOpenBrowser: $('btn-open-browser'),
    btnSource: $('btn-source'),
    linkPastarafian: $('link-pastarafian'),
    btnDonate: $('btn-donate'),
    drawer: $('comment-drawer'),
    selPreview: $('selection-preview'),
    btnPickAnchor: $('btn-pick-anchor'),
    btnClearQuote: $('btn-clear-quote'),
    commentForm: $('comment-form'),
    commentInput: $('comment-input'),
    btnSendNow: $('btn-send-now'),
    btnCancelComment: $('btn-cancel-comment'),
    sendDrawer: $('send-drawer'),
    sendPreviewLabel: $('send-preview-label'),
    sendConvSelect: $('send-conv-select'),
    sendForm: $('send-form'),
    sendInput: $('send-input'),
    btnConfirmSend: $('btn-confirm-send'),
    btnCopySend: $('btn-copy-send'),
    btnCancelSend: $('btn-cancel-send'),
    docTabs: $('doc-tabs'),
    notesPanel: $('notes-panel'),
    ptabNotes: $('ptab-notes'),
    ptabPlaceholders: $('ptab-placeholders'),
    notesList: $('notes-list'),
    placeholdersList: $('placeholders-list'),
    btnSendAgent: $('btn-send-agent'),
    btnCopyPrompt: $('btn-copy-prompt'),
    btnClearNotes: $('btn-clear-notes'),
    btnCloseNotes: $('btn-close-notes'),
    quotesPanel: $('quotes-panel'),
    quotesPanelTitle: $('quotes-panel-title'),
    btnSendAllQuotes: $('btn-send-all-quotes'),
    btnCopyQuotes: $('btn-copy-quotes'),
    btnClearQuotes: $('btn-clear-quotes'),
    btnCloseQuotes: $('btn-close-quotes'),
    quotesList: $('quotes-list'),
    banner: $('status-banner'),
    docWrap: $('doc-wrap'),
    frame: $('doc-frame'),
    markersLayer: $('markers-layer'),
    selectionBar: $('selection-bar'),
    btnSelComment: $('btn-sel-comment'),
    btnSelQuote: $('btn-sel-quote'),
    commentPopover: $('comment-popover'),
    signoffBg: $('signoff-bg'),
    signoffMeta: $('signoff-meta'),
    soReviewer: $('so-reviewer'),
    soNotes: $('so-notes'),
    soCancel: $('so-cancel'),
    soSubmit: $('so-submit'),
    donateBg: $('donate-bg'),
    linkDonatePrimary: $('link-donate-primary'),
    btnCopyDonate: $('btn-copy-donate'),
    btnCloseDonate: $('btn-close-donate'),
    dragCropOverlay: $('drag-crop-overlay'),
    dragCropRect: $('drag-crop-rect'),
    toast: $('toast')
  };

  let toastTimer = null;
  function showToast(msg, isError = false, opts = null) {
    const options = typeof isError === 'object' && isError !== null ? isError : opts || {};
    const errFlag = typeof isError === 'boolean' ? isError : Boolean(options.isError);
    els.toast.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = msg;
    els.toast.appendChild(textSpan);
    if (options.actionLabel && typeof options.onAction === 'function') {
      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'toast-undo-btn';
      actBtn.textContent = options.actionLabel;
      actBtn.addEventListener('click', () => {
        clearTimeout(toastTimer);
        els.toast.classList.add('hidden');
        options.onAction();
      });
      els.toast.appendChild(actBtn);
    }
    els.toast.style.color = errFlag ? 'var(--brk-red)' : 'var(--brk-green)';
    els.toast.style.borderColor = errFlag ? 'var(--brk-red)' : 'var(--brk-green)';
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    const ms = Number(options.durationMs) > 0 ? Number(options.durationMs) : 2800;
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInlineText(raw) {
    return esc(raw).replace(/`([^`\n]+)`/g, '<code>$1</code>');
  }

  function renderFormattedCommentHtml(rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let listType = '';
    let paraLines = [];

    function flushPara() {
      if (!paraLines.length) return;
      out.push(`<p>${paraLines.map((l) => formatInlineText(l)).join('<br>')}</p>`);
      paraLines = [];
    }

    function flushList() {
      if (!listType) return;
      out.push(listType === 'ol' ? '</ol>' : '</ul>');
      listType = '';
    }

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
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
        out.push(`<li><code>${mark}</code> ${formatInlineText(chk[2])}</li>`);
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
        out.push(`<li>${formatInlineText(ord[2])}</li>`);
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
        out.push(`<li>${formatInlineText(bul[1])}</li>`);
        continue;
      }

      flushList();
      paraLines.push(line);
    }

    flushPara();
    flushList();
    return out.length ? `<div class="cmt-rendered">${out.join('')}</div>` : '';
  }

  function autoResizeTextarea(ta, minH = 46, maxH = 220) {
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = Math.min(maxH, Math.max(minH, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function attachSmartTextarea(ta, { onSubmit, onCancel } = {}) {
    if (!ta) return;
    if (ta.dataset.smartBound === '1') {
      autoResizeTextarea(ta);
      return;
    }
    ta.dataset.smartBound = '1';
    autoResizeTextarea(ta);

    ta.addEventListener('input', () => autoResizeTextarea(ta));

    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel?.();
        return;
      }

      if (e.key === 'Enter') {
        if (!e.shiftKey && !e.altKey) {
          e.preventDefault();
          onSubmit?.();
          return;
        }
        if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          const val = ta.value;
          const start = ta.selectionStart ?? val.length;
          const end = ta.selectionEnd ?? start;
          const before = val.slice(0, start);
          const after = val.slice(end);
          const lineStart = before.lastIndexOf('\n') + 1;
          const currentLine = before.slice(lineStart);
          let nextBefore = before;
          let insert = '\n';

          if (/^\s*(?:\d+[.)]\s+|[-*+]\s+(?:\[[ xX]\]\s+)?)$/.test(currentLine)) {
            nextBefore = before.slice(0, lineStart);
            insert = '';
          } else {
            const checkMatch = /^(\s*)([-*+]\s+\[[ xX]\]\s+)(.+)$/.exec(currentLine);
            const numMatch = !checkMatch ? /^(\s*)(\d+)(\.\s+|\)\s+)(.+)$/.exec(currentLine) : null;
            const bulletMatch = !checkMatch && !numMatch ? /^(\s*)([-*+]\s+)(.+)$/.exec(currentLine) : null;
            if (checkMatch) {
              insert = `\n${checkMatch[1]}- [ ] `;
            } else if (numMatch) {
              insert = `\n${numMatch[1]}${Number(numMatch[2]) + 1}${numMatch[3]}`;
            } else if (bulletMatch) {
              insert = `\n${bulletMatch[1]}${bulletMatch[2]}`;
            }
          }

          const nextVal = nextBefore + insert + after;
          const caret = nextBefore.length + insert.length;
          ta.value = nextVal;
          ta.selectionStart = caret;
          ta.selectionEnd = caret;
          autoResizeTextarea(ta);
          return;
        }
      }

      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const val = ta.value;
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? start;
        const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
        const rawBlockEnd = val.indexOf('\n', end);
        const blockEnd = rawBlockEnd === -1 ? val.length : rawBlockEnd;
        const lines = val.slice(blockStart, blockEnd).split('\n');
        const hasListLine = lines.some((ln) => /^\s*(?:\d+[.)]\s+|[-*+]\s+)/.test(ln));
        if (!hasListLine) return;

        e.preventDefault();
        if (!e.shiftKey) {
          const updated = lines.map((ln) => `  ${ln}`).join('\n');
          ta.value = val.slice(0, blockStart) + updated + val.slice(blockEnd);
          ta.selectionStart = start + 2;
          ta.selectionEnd = end + 2 * lines.length;
        } else {
          let firstRemoved = 0;
          let totalRemoved = 0;
          const updated = lines
            .map((ln, idx) => {
              const m = /^( {1,2})/.exec(ln);
              const rm = m ? m[1].length : 0;
              if (idx === 0) firstRemoved = rm;
              totalRemoved += rm;
              return ln.slice(rm);
            })
            .join('\n');
          ta.value = val.slice(0, blockStart) + updated + val.slice(blockEnd);
          ta.selectionStart = Math.max(blockStart, start - firstRemoved);
          ta.selectionEnd = Math.max(blockStart, end - totalRemoved);
        }
        autoResizeTextarea(ta);
      }
    });
  }

  const LAST_ROOT_STORAGE_KEY = 'briskli_last_root_v1';

  function rememberLastWorkspaceRoot(rootDir) {
    if (!rootDir) return;
    try {
      window.localStorage?.setItem(LAST_ROOT_STORAGE_KEY, rootDir);
    } catch {
      // ignore storage errors
    }
  }

  function getRememberedWorkspaceRoot() {
    try {
      return window.localStorage?.getItem(LAST_ROOT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  function setBanner(text, isError = false) {
    if (!text) {
      els.banner.classList.add('hidden');
      els.banner.innerHTML = '';
      return;
    }
    els.banner.classList.toggle('error', isError);
    els.banner.classList.remove('hidden');
    if (isError) {
      els.banner.innerHTML = '';
      const row = document.createElement('div');
      row.className = 'banner-row';
      const msgSpan = document.createElement('span');
      msgSpan.textContent = text;
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-sm btn-restart-needed';
      retryBtn.textContent = state.restartingServer ? 'Restarting...' : 'Restart Server';
      retryBtn.disabled = Boolean(state.restartingServer);
      retryBtn.addEventListener('click', () => handleRestartServer());
      row.appendChild(msgSpan);
      row.appendChild(retryBtn);
      els.banner.appendChild(row);
    } else {
      els.banner.textContent = text;
    }
  }

  function setLamp(mode) {
    els.lamp.className = 'lamp ' + (mode === 'ok' ? 'lamp-ok' : mode === 'err' ? 'lamp-err' : 'lamp-idle');
    els.btnRestartServer?.classList.toggle('btn-restart-needed', mode === 'err');
  }

  function effectiveConvId() {
    return state.conversationId || window.sidecar?.conversationId || state.sessionConversationId || '';
  }

  async function apiGet(pathAndQuery) {
    const f = !isBrowserPortal && window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const res = await f(pathAndQuery, { method: 'GET' });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function apiPost(pathAndQuery, payload) {
    const headers = { 'Content-Type': 'application/json' };
    if (isBrowserPortal && portalToken) {
      headers['X-Briskli-Portal-Token'] = portalToken;
    }
    const f = !isBrowserPortal && window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const res = await f(pathAndQuery, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {})
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function queryParamsWithContext() {
    const q = new URLSearchParams();
    const ws = state.workspaceUri || state.workspaceRoot;
    if (ws) q.set('workspaceUri', ws);
    const conv = effectiveConvId();
    if (conv) q.set('conversationId', conv);
    if (state.port) q.set('port', state.port);
    return q;
  }

  function resolveRelativeDoc(currentDoc, href) {
    const [rawPath, rawHash = ''] = String(href || '').split('#');
    if (!rawPath) return { doc: currentDoc, hash: rawHash };
    const baseParts = currentDoc.split('/').slice(0, -1);
    const relParts = rawPath.replace(/\\/g, '/').split('/');
    for (const seg of relParts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (baseParts.length > 0) baseParts.pop();
      } else {
        baseParts.push(seg);
      }
    }
    return { doc: baseParts.join('/'), hash: rawHash };
  }

  function postToFrame(msg) {
    try {
      els.frame.contentWindow?.postMessage(msg, '*');
    } catch {
      // ignore if frame not ready
    }
  }

  function latchCurrentSelection() {
    if (!state.selection) return;
    state.latchedSelection = {
      selection: state.selection,
      selectionSource: state.selectionSource || 'text',
      selectionSection: state.selectionSection || '',
      selectionSelector: state.selectionSelector || '',
      selectionOffset: typeof state.selectionOffset === 'number' ? state.selectionOffset : -1,
      selectionBodyOffset: typeof state.selectionBodyOffset === 'number' ? state.selectionBodyOffset : -1,
      ts: Date.now()
    };
  }

  function syncSelectionFromSameOriginFrame() {
    if (!isBrowserPortal) return;
    try {
      const fWin = els.frame.contentWindow;
      const selObj = fWin && fWin.getSelection ? fWin.getSelection() : null;
      const text = selObj ? String(selObj).replace(/\s+/g, ' ').trim() : '';
      if (text && selObj.rangeCount > 0 && !state.selection) {
        const range = selObj.getRangeAt(0);
        const rawAnchor = range.commonAncestorContainer;
        const el = rawAnchor && rawAnchor.nodeType === 1 ? rawAnchor : rawAnchor?.parentElement;
        const sec = el && typeof el.closest === 'function' ? el.closest('section[id], fieldset, article, header') : null;
        const hd = sec ? sec.querySelector('legend, h1, h2, h3, .filing-card-title h1') : null;
        const secLabel = hd ? (hd.innerText || hd.textContent || '') : (sec?.id || '');
        state.selection = text.slice(0, 1200);
        state.selectionSource = 'text';
        state.selectionSection = secLabel.replace(/\s+/g, ' ').trim().slice(0, 80);
        latchCurrentSelection();
      }
    } catch {
      // cross-origin srcdoc or unavailable frame
    }
  }

  function resolveEffectiveSelection() {
    syncSelectionFromSameOriginFrame();
    if (state.selection) {
      return {
        selection: state.selection,
        selectionSource: state.selectionSource || 'text',
        selectionSection: state.selectionSection || '',
        selectionSelector: state.selectionSelector || '',
        selectionOffset: typeof state.selectionOffset === 'number' ? state.selectionOffset : -1,
        selectionBodyOffset: typeof state.selectionBodyOffset === 'number' ? state.selectionBodyOffset : -1
      };
    }
    const latched = state.latchedSelection;
    if (latched && latched.selection && (Date.now() < state.selectionGuardUntil || Date.now() - latched.ts < 800)) {
      state.selection = latched.selection;
      state.selectionSource = latched.selectionSource || 'text';
      state.selectionSection = latched.selectionSection || '';
      state.selectionSelector = latched.selectionSelector || '';
      state.selectionOffset = typeof latched.selectionOffset === 'number' ? latched.selectionOffset : -1;
      state.selectionBodyOffset = typeof latched.selectionBodyOffset === 'number' ? latched.selectionBodyOffset : -1;
      return { ...latched };
    }
    return null;
  }

  function armSelectionGuard() {
    state.selectionGuardUntil = Date.now() + 900;
    syncSelectionFromSameOriginFrame();
    if (state.selection) {
      latchCurrentSelection();
    }
  }

  function setPickMode(enabled) {
    state.pickMode = Boolean(enabled);
    [els.btnPickTop, els.btnPickAnchor].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('pick-active', state.pickMode);
      btn.setAttribute('aria-pressed', state.pickMode ? 'true' : 'false');
      btn.textContent = state.pickMode ? 'Picking block...' : 'Pick block';
    });
    postToFrame({ type: 'BRISKLI_SET_PICK_MODE', enabled: state.pickMode });
  }

  function saveDraftForCurrentDoc() {
    if (!state.doc) return;
    const isTransientBlock = state.selectionSource === 'block';
    state.draftsByDoc[state.doc] = {
      text: els.commentInput.value || '',
      selection: isTransientBlock ? '' : (state.selection || ''),
      selectionSection: isTransientBlock ? '' : (state.selectionSection || ''),
      selectionSelector: isTransientBlock ? '' : (state.selectionSelector || ''),
      selectionOffset: !isTransientBlock && typeof state.selectionOffset === 'number' ? state.selectionOffset : -1,
      selectionBodyOffset: !isTransientBlock && typeof state.selectionBodyOffset === 'number' ? state.selectionBodyOffset : -1,
      selectionSource: isTransientBlock ? '' : (state.selectionSource || '')
    };
  }

  function restoreDraftForDoc(docPath) {
    const draft = state.draftsByDoc[docPath] || null;
    els.commentInput.value = draft ? draft.text : '';
    state.selection = draft ? draft.selection : '';
    state.selectionSection = draft ? draft.selectionSection : '';
    state.selectionSelector = draft ? draft.selectionSelector : '';
    state.selectionOffset = draft ? draft.selectionOffset : -1;
    state.selectionBodyOffset = draft && typeof draft.selectionBodyOffset === 'number' ? draft.selectionBodyOffset : -1;
    state.selectionSource = draft && draft.selectionSource ? draft.selectionSource : (state.selection ? 'text' : '');
    autoResizeTextarea(els.commentInput);
    updateSelectionPreview();
  }

  function tabsStorageKey() {
    const scope = state.workspaceRoot || state.workspaceUri || state.port || 'default';
    return `briskli_tabs_ui_v1::${scope}`;
  }

  function loadTabsUiState() {
    const key = tabsStorageKey();
    if (state.tabsUiLoadedKey === key) return;
    state.tabsUiLoadedKey = key;
    try {
      const raw = window.localStorage?.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.tabsCollapsed = Boolean(parsed.collapsed);
          state.closedDocs = Array.isArray(parsed.closedDocs) ? parsed.closedDocs.map(String) : [];
          return;
        }
      }
    } catch {
      // ignore storage failures
    }
    state.tabsCollapsed = false;
    state.closedDocs = [];
  }

  function saveTabsUiState() {
    try {
      window.localStorage?.setItem(
        tabsStorageKey(),
        JSON.stringify({ collapsed: Boolean(state.tabsCollapsed), closedDocs: state.closedDocs })
      );
    } catch {
      // ignore storage failures
    }
  }

  function ensureDocOpenInTabs(docPath) {
    if (!docPath) return;
    loadTabsUiState();
    if (state.closedDocs.includes(docPath)) {
      state.closedDocs = state.closedDocs.filter((d) => d !== docPath);
      saveTabsUiState();
    }
  }

  function getOpenAndClosedDocs() {
    loadTabsUiState();
    const docSet = new Set(state.docs);
    state.closedDocs = state.closedDocs.filter((d) => docSet.has(d) && d !== state.doc);
    const closedSet = new Set(state.closedDocs);
    let openDocs = state.docs.filter((d) => !closedSet.has(d));
    if (!openDocs.length && state.docs.length > 0) {
      openDocs = [state.docs[0]];
      state.closedDocs = state.docs.slice(1);
    }
    const finalClosedSet = new Set(state.closedDocs);
    const closedDocs = state.docs.filter((d) => finalClosedSet.has(d));
    return { openDocs, closedDocs };
  }

  function closeTabDoc(docPath) {
    const { openDocs } = getOpenAndClosedDocs();
    if (openDocs.length <= 1) {
      showToast('Keep at least one tab open, or click Tabs to hide the tab bar.');
      return;
    }
    const idx = openDocs.indexOf(docPath);
    if (!state.closedDocs.includes(docPath)) {
      state.closedDocs.push(docPath);
    }
    if (docPath === state.doc) {
      const nextDoc = openDocs[idx + 1] || openDocs[idx - 1] || openDocs.find((d) => d !== docPath);
      if (nextDoc) {
        state.closedDocs = state.closedDocs.filter((d) => d !== nextDoc);
        saveTabsUiState();
        loadDocument(nextDoc, '');
        return;
      }
    }
    saveTabsUiState();
    renderTabs();
  }

  function closeOtherTabDocs() {
    if (!state.doc) return;
    state.closedDocs = state.docs.filter((d) => d !== state.doc);
    saveTabsUiState();
    renderTabs();
    showToast(`Closed ${state.closedDocs.length} unused tab(s)`);
  }

  function reopenTabDoc(docPath, openAll = false) {
    if (openAll) {
      state.closedDocs = [];
      saveTabsUiState();
      ensureDocOpenInTabs(state.doc);
      renderTabs();
      showToast('Restored all HTML tabs');
      return;
    }
    state.closedDocs = state.closedDocs.filter((d) => d !== docPath);
    saveTabsUiState();
    if (docPath && docPath !== state.doc) {
      loadDocument(docPath, '');
    } else {
      ensureDocOpenInTabs(state.doc);
      renderTabs();
    }
  }

  function renderTabs() {
    const { openDocs, closedDocs } = getOpenAndClosedDocs();
    const total = state.docs.length;
    if (els.btnToggleTabs) {
      const countText = closedDocs.length > 0 ? `${openDocs.length}/${total}` : `${total}`;
      els.btnToggleTabs.textContent = state.tabsCollapsed
        ? `Show Tabs (${countText}) \u25B8`
        : `Tabs (${countText}) \u25BE`;
      els.btnToggleTabs.setAttribute('aria-expanded', state.tabsCollapsed ? 'false' : 'true');
      els.btnToggleTabs.classList.toggle('tabs-collapsed-active', Boolean(state.tabsCollapsed));
    }

    els.docTabs.classList.toggle('hidden', Boolean(state.tabsCollapsed) || total === 0);
    els.docTabs.innerHTML = '';
    if (state.tabsCollapsed || total === 0) return;

    openDocs.forEach((docPath) => {
      const origIdx = Math.max(0, state.docs.indexOf(docPath));
      const isActive = docPath === state.doc;
      const shortName = docPath.split('/').pop() || docPath;

      const wrap = document.createElement('div');
      wrap.className = `doc-tab-wrap tab-accent-${origIdx % 7}${isActive ? ' active' : ''}`;
      wrap.title = docPath;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.className = 'doc-tab-btn';
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.textContent = shortName;
      btn.addEventListener('click', () => loadDocument(docPath, ''));
      btn.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeTabDoc(docPath);
        }
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'doc-tab-close';
      closeBtn.innerHTML = '&times;';
      closeBtn.disabled = openDocs.length <= 1;
      closeBtn.setAttribute('aria-label', `Close ${shortName} tab`);
      closeBtn.title = openDocs.length <= 1 ? 'Keep at least one tab open (or click Hide/Tabs)' : `Close ${shortName} tab`;
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTabDoc(docPath);
      });

      wrap.appendChild(btn);
      wrap.appendChild(closeBtn);
      els.docTabs.appendChild(wrap);
    });

    const controls = document.createElement('div');
    controls.className = 'doc-tabs-controls';

    if (openDocs.length > 1) {
      const closeOthersBtn = document.createElement('button');
      closeOthersBtn.id = 'btn-close-other-tabs';
      closeOthersBtn.type = 'button';
      closeOthersBtn.className = 'doc-tab-util';
      closeOthersBtn.textContent = 'Close Others';
      closeOthersBtn.title = 'Close all tabs except the active document';
      closeOthersBtn.addEventListener('click', closeOtherTabDocs);
      controls.appendChild(closeOthersBtn);
    }

    if (closedDocs.length > 0) {
      const reopenWrap = document.createElement('div');
      reopenWrap.className = 'closed-tabs-wrap';

      const reopenBtn = document.createElement('button');
      reopenBtn.id = 'btn-reopen-tabs';
      reopenBtn.type = 'button';
      reopenBtn.className = 'doc-tab-util';
      reopenBtn.setAttribute('aria-expanded', 'false');
      reopenBtn.setAttribute('aria-controls', 'closed-tabs-menu');
      reopenBtn.textContent = `+ Closed (${closedDocs.length}) \u25BE`;

      const menu = document.createElement('div');
      menu.id = 'closed-tabs-menu';
      menu.className = 'closed-tabs-menu hidden';
      menu.setAttribute('role', 'menu');

      const showAllBtn = document.createElement('button');
      showAllBtn.type = 'button';
      showAllBtn.className = 'dropdown-item';
      showAllBtn.setAttribute('role', 'menuitem');
      showAllBtn.innerHTML = `<span>Show All Tabs</span><span class="dropdown-hint">${closedDocs.length} closed</span>`;
      showAllBtn.addEventListener('click', () => reopenTabDoc('', true));
      menu.appendChild(showAllBtn);

      const sep = document.createElement('div');
      sep.className = 'dropdown-sep';
      menu.appendChild(sep);

      closedDocs.forEach((cDoc) => {
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = 'dropdown-item';
        itemBtn.setAttribute('role', 'menuitem');
        const cName = cDoc.split('/').pop() || cDoc;
        itemBtn.innerHTML = `<span>${esc(cName)}</span><span class="dropdown-hint">Reopen</span>`;
        itemBtn.title = cDoc;
        itemBtn.addEventListener('click', () => reopenTabDoc(cDoc, false));
        menu.appendChild(itemBtn);
      });

      reopenBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = menu.classList.toggle('hidden');
        reopenBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      });

      reopenWrap.appendChild(reopenBtn);
      reopenWrap.appendChild(menu);
      controls.appendChild(reopenWrap);
    }

    const hideBtn = document.createElement('button');
    hideBtn.id = 'btn-hide-tabs-inline';
    hideBtn.type = 'button';
    hideBtn.className = 'doc-tab-util';
    hideBtn.textContent = 'Hide \u25B4';
    hideBtn.title = 'Collapse and hide the tab bar';
    hideBtn.addEventListener('click', () => {
      state.tabsCollapsed = true;
      saveTabsUiState();
      ensureDocOpenInTabs(state.doc);
      renderTabs();
    });
    controls.appendChild(hideBtn);

    els.docTabs.appendChild(controls);
  }

  function updateSelectionPreview() {
    if (state.selection) {
      const prefix = state.selectionSource === 'block' ? 'Block' : 'Selected';
      const sec = state.selectionSection ? `[${state.selectionSection}] ` : '';
      const snippet = state.selection.length > 130 ? state.selection.slice(0, 130) + '...' : state.selection;
      els.selPreview.textContent = `${prefix} ${sec}"${snippet}"`;
      els.btnClearQuote.classList.remove('hidden');
    } else {
      els.selPreview.textContent = `General comment on ${state.doc || 'Active Document'} · Highlight text or click Pick block`;
      els.btnClearQuote.classList.add('hidden');
    }
  }

  function hideSelectionBar() {
    els.selectionBar.classList.add('hidden');
  }

  function positionSelectionBar(rect) {
    if (!rect || !state.selection || !els.drawer.classList.contains('hidden')) {
      hideSelectionBar();
      return;
    }
    const wrapW = els.docWrap.clientWidth || 800;
    const wrapH = els.docWrap.clientHeight || 600;
    els.selectionBar.classList.remove('hidden');
    const barW = els.selectionBar.offsetWidth || 168;
    const left = Math.max(8, Math.min(wrapW - barW - 8, Math.round(rect.x)));
    const top = rect.y > 46 ? Math.round(rect.y - 38) : Math.min(wrapH - 40, Math.round(rect.y + rect.h + 8));
    els.selectionBar.style.left = `${left}px`;
    els.selectionBar.style.top = `${top}px`;
  }

  function openQuoteDrawer() {
    hideSelectionBar();
    closeCommentPopover();
    setPickMode(false);
    els.drawer.classList.remove('hidden');
    els.btnComment.setAttribute('aria-expanded', 'true');
    updateSelectionPreview();
    autoResizeTextarea(els.commentInput);
    els.commentInput.focus();
  }

  function closeQuoteDrawer({ restoreFocus = false, clearPicked = true } = {}) {
    els.drawer.classList.add('hidden');
    els.btnComment.setAttribute('aria-expanded', 'false');
    setPickMode(false);
    if (clearPicked && state.selectionSource === 'block') {
      clearCurrentAnchorState();
    }
    if (restoreFocus) els.btnComment.focus();
  }

  function syncCommentsToIframe() {
    const docComments = [];
    state.notes.forEach((n, idx) => {
      if (n.doc === state.doc) {
        docComments.push({
          id: n.id,
          index: idx + 1,
          selector: n.selector || '',
          quote: n.quote || '',
          textOffset: typeof n.textOffset === 'number' ? n.textOffset : -1,
          bodyTextOffset: typeof n.bodyTextOffset === 'number' ? n.bodyTextOffset : -1
        });
      }
    });
    postToFrame({
      type: 'BRISKLI_SYNC_COMMENTS',
      activeId: state.activeCommentId || '',
      comments: docComments
    });
  }

  function setActiveComment(commentId) {
    state.activeCommentId = commentId || '';
    postToFrame({ type: 'BRISKLI_SET_ACTIVE_COMMENT', id: state.activeCommentId });
    renderMarkerBadges(state.markerPositions);
    els.notesList.querySelectorAll('.note-card[data-note-id]').forEach((card) => {
      card.classList.toggle('active', card.dataset.noteId === state.activeCommentId);
    });
  }

  function openClusterPopover(cluster) {
    if (!cluster || !Array.isArray(cluster.items) || !cluster.items.length) return;
    state.popoverCommentId = '';
    state.popoverEditing = false;
    const rowsHtml = cluster.items
      .map((m) => {
        const noteObj = state.notes.find((x) => x.id === m.id);
        const st = itemStatus(noteObj);
        const preview = esc((noteObj?.note || noteObj?.proposedText || '').slice(0, 72));
        return (
          `<button type="button" class="dropdown-item" data-cluster-pick="${esc(m.id)}">` +
          `<span>#${m.index} <span class="item-status-tag ${st}">${st}</span> ${preview || '(No text)'}</span>` +
          `<span class="dropdown-hint">Open</span>` +
          `</button>`
        );
      })
      .join('');
    els.commentPopover.innerHTML =
      `<div class="popover-head">` +
      `<span class="note-loc">Clustered Comments (${cluster.items.length})</span>` +
      `<button type="button" class="btn btn-sm" id="pop-close" aria-label="Close comment cluster">Close</button>` +
      `</div>` +
      `<div class="notes-list">${rowsHtml}</div>`;
    els.commentPopover.classList.remove('hidden');
    positionCommentPopover({ left: cluster.left, top: cluster.top });
    $('pop-close')?.addEventListener('click', () => closeCommentPopover());
    els.commentPopover.querySelectorAll('[data-cluster-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openCommentPopover(btn.dataset.clusterPick);
      });
    });
  }

  function renderMarkerBadges(positions) {
    state.markerPositions = Array.isArray(positions) ? positions : [];
    const layerW = els.markersLayer.clientWidth || Math.max(200, (els.docWrap.clientWidth || 800) - 22);
    const layerH = els.markersLayer.clientHeight || els.docWrap.clientHeight || 600;
    const visible = state.markerPositions
      .filter((p) => p && p.visible)
      .slice()
      .sort((a, b) => (a.top - b.top) || (a.index - b.index));

    const clusters = [];
    for (const p of visible) {
      const clampedY = Math.max(4, Math.min(layerH - 30, Math.round(p.top)));
      const prev = clusters[clusters.length - 1];
      if (prev && Math.abs(clampedY - prev.top) < 20) {
        prev.items.push({ id: p.id, index: p.index });
      } else {
        const rightAnchor = Number.isFinite(p.right) ? p.right + 8 : layerW - 52;
        const x = Math.max(8, Math.min(layerW - 54, Math.round(rightAnchor)));
        clusters.push({
          top: clampedY,
          left: x,
          items: [{ id: p.id, index: p.index }]
        });
      }
    }

    const rendered = [];
    for (const cl of clusters) {
      rendered.push({
        id: cl.items[0].id,
        index: cl.items[0].index,
        left: cl.left,
        top: cl.top,
        items: cl.items
      });
    }

    state.renderedMarkers = rendered;
    els.markersLayer.innerHTML = '';
    for (const cl of rendered) {
      const isCluster = cl.items.length > 1;
      const isActive = cl.items.some((it) => it.id === state.activeCommentId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `marker-badge${isCluster ? ' cluster' : ''}${isActive ? ' active' : ''}`;
      btn.dataset.markerId = cl.id;
      btn.setAttribute(
        'aria-label',
        isCluster ? `Open ${cl.items.length} clustered comments starting at #${cl.index}` : `Open comment #${cl.index}`
      );
      btn.textContent = isCluster ? `+${cl.items.length}` : `#${cl.index}`;
      btn.style.left = `${cl.left}px`;
      btn.style.top = `${cl.top}px`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isCluster) {
          openClusterPopover(cl);
        } else if (state.popoverCommentId === cl.id && !els.commentPopover.classList.contains('hidden')) {
          closeCommentPopover();
        } else {
          openCommentPopover(cl.id);
        }
      });
      els.markersLayer.appendChild(btn);
    }

    if (state.pendingOpenPopoverId) {
      const targetCluster = rendered.find((m) => m.items.some((it) => it.id === state.pendingOpenPopoverId));
      if (targetCluster) {
        const openId = state.pendingOpenPopoverId;
        state.pendingOpenPopoverId = '';
        openCommentPopover(openId);
      }
    }

    if (state.popoverCommentId && !els.commentPopover.classList.contains('hidden')) {
      const activeCluster = rendered.find((m) => m.items.some((it) => it.id === state.popoverCommentId));
      if (activeCluster) {
        positionCommentPopover(activeCluster);
      } else if (!state.popoverEditing) {
        const note = state.notes.find((x) => x.id === state.popoverCommentId);
        if (note && (note.selector || note.quote)) {
          closeCommentPopover();
        }
      }
    }
  }

  function positionCommentPopover(markerPos) {
    const wrapW = els.docWrap.clientWidth || 800;
    const wrapH = els.docWrap.clientHeight || 600;
    const popW = Math.min(350, Math.max(240, wrapW - 20));
    els.commentPopover.style.width = `${popW}px`;
    const popH = els.commentPopover.offsetHeight || 190;

    let left;
    let top;
    if (markerPos) {
      if (markerPos.left - popW - 12 >= 8) {
        left = markerPos.left - popW - 10;
      } else if (markerPos.left + 48 + popW <= wrapW - 8) {
        left = markerPos.left + 44;
      } else {
        left = Math.max(8, wrapW - popW - 10);
      }
      top = Math.max(8, Math.min(Math.max(8, wrapH - popH - 8), markerPos.top - 6));
    } else {
      left = Math.max(8, wrapW - popW - 14);
      top = 12;
    }
    els.commentPopover.style.left = `${Math.round(left)}px`;
    els.commentPopover.style.top = `${Math.round(top)}px`;
  }

  function closeCommentPopover({ restoreMarkerFocus = false } = {}) {
    const prevId = state.popoverCommentId;
    state.popoverCommentId = '';
    state.popoverEditing = false;
    els.commentPopover.classList.add('hidden');
    els.commentPopover.innerHTML = '';
    if (state.activeCommentId) {
      setActiveComment('');
    }
    if (restoreMarkerFocus && prevId) {
      const badge = els.markersLayer.querySelector(`[data-marker-id="${CSS.escape(prevId)}"]`);
      badge?.focus();
    }
  }

  function openCommentPopover(commentId, { startEditing = false } = {}) {
    const idx = state.notes.findIndex((x) => x.id === commentId);
    if (idx === -1) {
      closeCommentPopover();
      return;
    }
    const n = state.notes[idx];
    state.popoverCommentId = n.id;
    state.popoverEditing = startEditing;
    setActiveComment(n.id);

    const sec = n.section ? ` · ${esc(n.section)}` : '';
    const quoteHtml = n.quote ? `<div class="note-quote">"${esc(n.quote)}"</div>` : '';

    if (startEditing) {
      els.commentPopover.innerHTML =
        `<div class="popover-head">` +
        `<span class="note-loc">#${idx + 1} · ${esc(n.doc)}${sec}</span>` +
        `<button type="button" class="btn btn-sm" id="pop-close" aria-label="Close comment">Close</button>` +
        `</div>` +
        quoteHtml +
        `<div class="edit-box">` +
        `<textarea id="pop-edit-input" rows="3" class="comment-input" aria-label="Edit comment #${idx + 1}"></textarea>` +
        `<div class="composer-hint">Enter to save · Shift+Enter for new line &amp; auto-list (1. / - )</div>` +
        `<div class="edit-actions">` +
        `<div class="action-cluster">` +
        `<button type="button" class="btn btn-primary btn-sm" id="pop-save">Save</button>` +
        `<button type="button" class="btn btn-sm" id="pop-cancel-edit">Cancel</button>` +
        `</div>` +
        `</div>` +
        `</div>`;
    } else {
      const bodyHtml = renderFormattedCommentHtml(n.note || n.proposedText || '');
      const st = itemStatus(n);
      const nextSt = st === 'resolved' ? 'open' : 'resolved';
      els.commentPopover.innerHTML =
        `<div class="popover-head">` +
        `<span class="note-loc">#${idx + 1} · ${esc(n.doc)}${sec} <span class="item-status-tag ${st}">${st}</span></span>` +
        `<button type="button" class="btn btn-sm" id="pop-close" aria-label="Close comment">Close</button>` +
        `</div>` +
        quoteHtml +
        `<div class="note-body" id="pop-body" title="Double-click to edit">${bodyHtml || '<em class="ph-detail">(No text)</em>'}</div>` +
        `<div class="popover-foot">` +
        `<button type="button" class="btn btn-sm" id="pop-edit">Edit</button>` +
        `<button type="button" class="btn btn-sm" id="pop-status" data-next-st="${nextSt}">${st === 'resolved' ? 'Reopen' : 'Resolve'}</button>` +
        `<button type="button" class="btn btn-primary btn-sm" id="pop-send" title="Review and send this comment to Agent">Send...</button>` +
        `<button type="button" class="btn btn-sm btn-danger" id="pop-del">Delete</button>` +
        `</div>`;
    }

    els.commentPopover.classList.remove('hidden');
    const markerPos = state.renderedMarkers.find((m) => m.id === n.id || (m.items && m.items.some((it) => it.id === n.id))) || null;
    positionCommentPopover(markerPos);

    $('pop-close')?.addEventListener('click', () => closeCommentPopover({ restoreMarkerFocus: true }));

    if (startEditing) {
      const ta = $('pop-edit-input');
      ta.value = n.note || n.proposedText || '';
      const commitEdit = async () => {
        if (await saveEditedNote(n.id, ta.value)) {
          openCommentPopover(n.id, { startEditing: false });
          showToast(`Updated comment #${idx + 1}`);
        }
      };
      const cancelEdit = () => openCommentPopover(n.id, { startEditing: false });
      attachSmartTextarea(ta, { onSubmit: commitEdit, onCancel: cancelEdit });
      $('pop-save')?.addEventListener('click', commitEdit);
      $('pop-cancel-edit')?.addEventListener('click', cancelEdit);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = ta.value.length;
    } else {
      $('pop-edit')?.addEventListener('click', () => openCommentPopover(n.id, { startEditing: true }));
      $('pop-body')?.addEventListener('dblclick', () => openCommentPopover(n.id, { startEditing: true }));
      $('pop-status')?.addEventListener('click', async () => {
        const nextSt = $('pop-status')?.dataset?.nextSt || 'resolved';
        n.status = nextSt;
        n.updatedAt = new Date().toISOString();
        await saveNotesToBackend();
        openCommentPopover(n.id, { startEditing: false });
      });
      $('pop-send')?.addEventListener('click', () => {
        openSendDrawer({
          text: compileSingleCommentPrompt(n, idx),
          label: `Comment #${idx + 1} (${n.doc}) — read or edit before sending`,
          dispatchedIds: { noteIds: [n.id] }
        });
      });
      $('pop-del')?.addEventListener('click', async () => {
        state.notes = state.notes.filter((x) => x.id !== n.id);
        closeCommentPopover();
        await saveNotesToBackend();
        showToast('Deleted comment');
      });
      $('pop-edit')?.focus();
    }
  }

  async function saveEditedNote(noteId, nextText) {
    const clean = String(nextText || '').trim();
    if (!clean) {
      showToast('Comment cannot be empty.', true);
      return false;
    }
    const target = state.notes.find((x) => x.id === noteId);
    if (!target) return false;
    target.note = clean;
    target.updatedAt = new Date().toISOString();
    state.editingNoteId = '';
    await saveNotesToBackend();
    return true;
  }

  function itemStatus(it) {
    const s = String(it?.status || 'open').trim().toLowerCase();
    return s === 'sent' || s === 'resolved' ? s : 'open';
  }

  function filterByStatus(list, filterMode) {
    if (filterMode === 'all') return list;
    return list.filter((it) => itemStatus(it) === filterMode);
  }

  function phScopedKey(docPath, rawKey) {
    const cleanKey = String(rawKey || '');
    if (!docPath || cleanKey.includes('::')) return cleanKey;
    return `${docPath}::${cleanKey}`;
  }

  function getFilledPlaceholderEntries() {
    const out = [];
    const seen = new Set();
    for (const ph of state.placeholders || []) {
      const scoped = phScopedKey(state.doc, ph.key);
      const val = String(state.placeholderValues?.[scoped] ?? state.placeholderValues?.[ph.key] ?? '').trim();
      if (val) {
        seen.add(scoped);
        seen.add(ph.key);
        out.push({ key: scoped, doc: state.doc, field: ph.field || ph.key, value: val });
      }
    }
    for (const [k, rawV] of Object.entries(state.placeholderValues || {})) {
      if (seen.has(k)) continue;
      const val = String(rawV || '').trim();
      if (!val) continue;
      const meta = state.placeholderMetaByKey[k] || null;
      const sep = k.indexOf('::');
      const docPart = sep > 0 ? k.slice(0, sep) : '';
      const rawPart = sep > 0 ? k.slice(sep + 2) : k;
      out.push({
        key: k,
        doc: meta?.doc || docPart,
        field: meta?.field || rawPart,
        value: val
      });
    }
    return out;
  }

  function updateCounts() {
    const filledPh = getFilledPlaceholderEntries().length;
    const openNotesCount = state.notes.filter((n) => itemStatus(n) === 'open').length + filledPh;
    const openQuotesCount = state.quotes.filter((q) => itemStatus(q) === 'open').length;
    const grandOpenTotal = openNotesCount + openQuotesCount;
    els.btnNotes.textContent = `Comments (${openNotesCount})`;
    els.ptabNotes.textContent = `Quotes & Comments (${state.notes.length})`;
    els.ptabPlaceholders.textContent = `Brief Placeholders (${state.placeholders.length})`;
    els.btnQuotes.textContent = `Quotes (${openQuotesCount}) \u25BE`;
    els.quotesPanelTitle.textContent = `Saved Quotes (${state.quotes.length})`;
    els.btnSendQuotesTop.classList.toggle('hidden', openQuotesCount === 0);
    els.btnQuotes.classList.toggle('has-send', openQuotesCount > 0);
    els.btnSendTop.textContent = grandOpenTotal > 0 ? `Send to Agent (${grandOpenTotal})` : 'Send to Agent';
  }

  function dispatchPendingJumpToFrame(pending) {
    if (!pending || !pending.item) return;
    const item = pending.item;
    if (pending.fallbackTimer) {
      clearTimeout(pending.fallbackTimer);
      pending.fallbackTimer = null;
    }
    if (pending.openPopover) {
      state.pendingOpenPopoverId = item.id;
    }
    postToFrame({
      type: 'BRISKLI_JUMP_TO',
      id: item.id,
      selector: item.selector || '',
      quote: item.quote || '',
      textOffset: typeof item.textOffset === 'number' ? item.textOffset : -1,
      bodyTextOffset: typeof item.bodyTextOffset === 'number' ? item.bodyTextOffset : -1
    });
    if (pending.openPopover) {
      setTimeout(() => {
        if (state.pendingOpenPopoverId === item.id) {
          state.pendingOpenPopoverId = '';
          openCommentPopover(item.id);
        }
      }, 420);
    }
  }

  async function jumpToAnchoredItem(item, { openPopover = false } = {}) {
    if (!item) return;
    if (state.pendingJump?.fallbackTimer) {
      clearTimeout(state.pendingJump.fallbackTimer);
    }
    state.pendingJump = null;

    if (item.doc && item.doc !== state.doc) {
      if (openPopover) state.pendingOpenPopoverId = item.id;
      const pending = {
        item,
        targetDoc: item.doc,
        openPopover,
        fallbackTimer: setTimeout(() => {
          if (state.pendingJump === pending) {
            state.pendingJump = null;
            dispatchPendingJumpToFrame(pending);
          }
        }, 1500)
      };
      state.pendingJump = pending;
      await loadDocument(item.doc, '');
    } else if (item.selector || item.quote) {
      dispatchPendingJumpToFrame({ item, openPopover, fallbackTimer: null });
    } else if (openPopover) {
      openCommentPopover(item.id);
    }
  }

  function jumpToComment(n) {
    return jumpToAnchoredItem(n, { openPopover: true });
  }

  function jumpToQuote(q) {
    return jumpToAnchoredItem(q, { openPopover: false });
  }

  function renderQuotesPanel() {
    updateCounts();
    document.querySelectorAll('[data-quotes-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quotesFilter === state.quotesFilter);
    });
    const visibleQuotes = filterByStatus(state.quotes, state.quotesFilter);
    if (!visibleQuotes.length) {
      els.quotesList.innerHTML =
        state.quotes.length === 0
          ? '<div class="notes-empty">No quotes saved yet. Highlight any passage on the page and click <b>Quote</b>.</div>'
          : `<div class="notes-empty">No ${esc(state.quotesFilter)} quotes. Switch filter to <b>All</b> to inspect archived items.</div>`;
      return;
    }
    els.quotesList.innerHTML = visibleQuotes
      .map((q) => {
        const origIdx = state.quotes.indexOf(q);
        const sec = q.section ? ` · ${esc(q.section)}` : '';
        const st = itemStatus(q);
        const nextSt = st === 'resolved' ? 'open' : 'resolved';
        return (
          `<div class="note-card note-card-clickable" data-qcard-id="${esc(q.id)}">` +
          `<div class="note-head">` +
          `<span class="note-loc">#${origIdx + 1} · ${esc(q.doc)}${sec} <span class="item-status-tag ${st}">${st}</span></span>` +
          `<div class="note-actions">` +
          `<button type="button" class="btn btn-sm" data-qjump-id="${esc(q.id)}">Locate</button>` +
          `<button type="button" class="btn btn-sm" data-qstatus-id="${esc(q.id)}" data-next-st="${nextSt}">${st === 'resolved' ? 'Reopen' : 'Resolve'}</button>` +
          `<button type="button" class="btn btn-sm btn-primary" data-qsend-id="${esc(q.id)}">Send</button>` +
          `<button type="button" class="btn btn-sm btn-danger" data-qdel-id="${esc(q.id)}">Delete</button>` +
          `</div>` +
          `</div>` +
          `<div class="note-quote">"${esc(q.quote || '')}"</div>` +
          `</div>`
        );
      })
      .join('');

    els.quotesList.querySelectorAll('[data-qcard-id]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const q = state.quotes.find((x) => x.id === card.dataset.qcardId);
        if (q) jumpToQuote(q);
      });
    });

    els.quotesList.querySelectorAll('[data-qjump-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const q = state.quotes.find((x) => x.id === btn.dataset.qjumpId);
        if (q) jumpToQuote(q);
      });
    });

    els.quotesList.querySelectorAll('[data-qstatus-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const q = state.quotes.find((x) => x.id === btn.dataset.qstatusId);
        if (!q) return;
        q.status = btn.dataset.nextSt;
        await saveNotesToBackend();
      });
    });

    els.quotesList.querySelectorAll('[data-qsend-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = state.quotes.findIndex((x) => x.id === btn.dataset.qsendId);
        if (idx !== -1) {
          const q = state.quotes[idx];
          openSendDrawer({
            text: compileSingleQuotePrompt(q, idx),
            label: `Quote #${idx + 1} (${q.doc}) — read or edit before sending`,
            dispatchedIds: { quoteIds: [q.id] }
          });
        }
      });
    });

    els.quotesList.querySelectorAll('[data-qdel-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const delId = btn.dataset.qdelId;
        state.quotes = state.quotes.filter((x) => x.id !== delId);
        await saveNotesToBackend();
        showToast('Deleted quote');
      });
    });
  }

  function renderNotesPanel() {
    updateCounts();
    document.querySelectorAll('[data-notes-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.notesFilter === state.notesFilter);
    });
    const visibleNotes = filterByStatus(state.notes, state.notesFilter);
    if (!visibleNotes.length) {
      els.notesList.innerHTML =
        state.notes.length === 0
          ? '<div class="notes-empty">No comments queued yet. Highlight any passage on the page or click <b>+ Comment</b>.</div>'
          : `<div class="notes-empty">No ${esc(state.notesFilter)} comments. Switch filter to <b>All</b> to inspect sent/resolved history.</div>`;
    } else {
      els.notesList.innerHTML = visibleNotes
        .map((n) => {
          const i = state.notes.indexOf(n);
          const sec = n.section ? ` · ${esc(n.section)}` : '';
          const st = itemStatus(n);
          const nextSt = st === 'resolved' ? 'open' : 'resolved';
          const isEditing = state.editingNoteId === n.id;
          const isActive = state.activeCommentId === n.id;
          const hasAnchor = Boolean(n.selector || n.quote);
          const bodyHtml = isEditing
            ? `<div class="edit-box">` +
              `<textarea class="comment-input note-edit-input" rows="2" data-edit-ta="${esc(n.id)}" aria-label="Edit comment #${i + 1}"></textarea>` +
              `<div class="composer-hint">Enter to save · Shift+Enter for new line &amp; auto-list (1. / - )</div>` +
              `<div class="edit-actions">` +
              `<div class="action-cluster">` +
              `<button type="button" class="btn btn-primary btn-sm" data-save-edit="${esc(n.id)}">Save</button>` +
              `<button type="button" class="btn btn-sm" data-cancel-edit="${esc(n.id)}">Cancel</button>` +
              `</div>` +
              `</div>` +
              `</div>`
            : `<div class="note-body" data-body-id="${esc(n.id)}" title="Double-click to edit">${renderFormattedCommentHtml(n.note || n.proposedText || '')}</div>`;

          return (
            `<div class="note-card${hasAnchor ? ' note-card-clickable' : ''}${isActive ? ' active' : ''}" data-note-id="${esc(n.id)}" data-jump-id="${esc(n.id)}">` +
            `<div class="note-head">` +
            `<span class="note-loc">#${i + 1} · ${esc(n.doc)}${sec} <span class="item-status-tag ${st}">${st}</span></span>` +
            `<div class="note-actions">` +
            (hasAnchor ? `<button type="button" class="btn btn-sm" data-jump-btn="${esc(n.id)}">Locate</button>` : '') +
            `<button type="button" class="btn btn-sm" data-nstatus-id="${esc(n.id)}" data-next-st="${nextSt}">${st === 'resolved' ? 'Reopen' : 'Resolve'}</button>` +
            `<button type="button" class="btn btn-sm" data-edit-id="${esc(n.id)}">Edit</button>` +
            `<button type="button" class="btn btn-sm btn-primary" data-send-id="${esc(n.id)}">Send</button>` +
            `<button type="button" class="btn btn-sm btn-danger" data-del-id="${esc(n.id)}">Delete</button>` +
            `</div>` +
            `</div>` +
            (n.quote ? `<div class="note-quote">"${esc(n.quote)}"</div>` : '') +
            bodyHtml +
            `</div>`
          );
        })
        .join('');

      els.notesList.querySelectorAll('[data-jump-id]').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (
            e.target.closest('button') ||
            e.target.closest('textarea') ||
            e.target.closest('.edit-box')
          ) {
            return;
          }
          const n = state.notes.find((x) => x.id === card.dataset.jumpId);
          if (n) jumpToComment(n);
        });
      });

      els.notesList.querySelectorAll('[data-jump-btn]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const n = state.notes.find((x) => x.id === btn.dataset.jumpBtn);
          if (n) jumpToComment(n);
        });
      });

      els.notesList.querySelectorAll('[data-nstatus-id]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const n = state.notes.find((x) => x.id === btn.dataset.nstatusId);
          if (!n) return;
          n.status = btn.dataset.nextSt;
          n.updatedAt = new Date().toISOString();
          await saveNotesToBackend();
        });
      });

      els.notesList.querySelectorAll('[data-edit-id]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.editingNoteId = btn.dataset.editId;
          renderNotesPanel();
        });
      });

      els.notesList.querySelectorAll('[data-body-id]').forEach((bodyEl) => {
        bodyEl.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          state.editingNoteId = bodyEl.dataset.bodyId;
          renderNotesPanel();
        });
      });

      els.notesList.querySelectorAll('[data-edit-ta]').forEach((ta) => {
        const noteId = ta.dataset.editTa;
        const n = state.notes.find((x) => x.id === noteId);
        const idx = state.notes.findIndex((x) => x.id === noteId);
        ta.value = n ? (n.note || n.proposedText || '') : '';
        const commit = async () => {
          if (await saveEditedNote(noteId, ta.value)) {
            if (state.popoverCommentId === noteId && !els.commentPopover.classList.contains('hidden')) {
              openCommentPopover(noteId, { startEditing: false });
            }
            showToast(`Updated comment #${idx + 1}`);
          }
        };
        const cancel = () => {
          state.editingNoteId = '';
          renderNotesPanel();
        };
        attachSmartTextarea(ta, { onSubmit: commit, onCancel: cancel });
        ta.focus();
        ta.selectionStart = ta.selectionEnd = ta.value.length;
      });

      els.notesList.querySelectorAll('[data-save-edit]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const noteId = btn.dataset.saveEdit;
          const idx = state.notes.findIndex((x) => x.id === noteId);
          const ta = els.notesList.querySelector(`[data-edit-ta="${CSS.escape(noteId)}"]`);
          if (ta && (await saveEditedNote(noteId, ta.value))) {
            if (state.popoverCommentId === noteId && !els.commentPopover.classList.contains('hidden')) {
              openCommentPopover(noteId, { startEditing: false });
            }
            showToast(`Updated comment #${idx + 1}`);
          }
        });
      });

      els.notesList.querySelectorAll('[data-cancel-edit]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.editingNoteId = '';
          renderNotesPanel();
        });
      });

      els.notesList.querySelectorAll('[data-send-id]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = state.notes.findIndex((x) => x.id === btn.dataset.sendId);
          if (idx !== -1) {
            const n = state.notes[idx];
            openSendDrawer({
              text: compileSingleCommentPrompt(n, idx),
              label: `Comment #${idx + 1} (${n.doc}) — read or edit before sending`,
              dispatchedIds: { noteIds: [n.id] }
            });
          }
        });
      });

      els.notesList.querySelectorAll('[data-del-id]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const delId = btn.dataset.delId;
          state.notes = state.notes.filter((x) => x.id !== delId);
          if (state.editingNoteId === delId) state.editingNoteId = '';
          if (state.popoverCommentId === delId) closeCommentPopover();
          await saveNotesToBackend();
          showToast('Deleted comment');
        });
      });
    }

    if (!state.placeholders.length) {
      els.placeholdersList.innerHTML =
        '<div class="notes-empty">No <code>AWAITING SIGN-OFF</code> or <code>isPlaceholder: true</code> fields detected on this page.</div>';
    } else {
      els.placeholdersList.innerHTML = state.placeholders
        .map((ph) => {
          const scopedKey = phScopedKey(state.doc, ph.key);
          state.placeholderMetaByKey[scopedKey] = { doc: state.doc, field: ph.field, detail: ph.detail };
          const val = state.placeholderValues[scopedKey] ?? state.placeholderValues[ph.key] ?? '';
          return (
            `<div class="note-card">` +
            `<div class="note-head"><strong>${esc(ph.field)}</strong><span class="meta-pill warn">${esc(ph.status)}</span></div>` +
            `<div class="ph-detail">${esc(ph.detail)}</div>` +
            `<input type="text" class="ph-input" data-ph-key="${esc(scopedKey)}" data-ph-legacy="${esc(ph.key)}" value="${esc(val)}" placeholder="Enter confirmed client value...">` +
            `</div>`
          );
        })
        .join('');

      let phTimer = null;
      els.placeholdersList.querySelectorAll('[data-ph-key]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const scopedKey = inp.dataset.phKey;
          const legacyKey = inp.dataset.phLegacy;
          state.placeholderValues[scopedKey] = inp.value;
          if (legacyKey && legacyKey !== scopedKey && legacyKey in state.placeholderValues) {
            delete state.placeholderValues[legacyKey];
          }
          updateCounts();
          clearTimeout(phTimer);
          phTimer = setTimeout(() => saveNotesToBackend({ skipNotesRender: true }), 450);
        });
      });
    }
  }

  async function loadNotesFromBackend() {
    try {
      const q = queryParamsWithContext();
      const data = await apiGet(`/api/notes?${q.toString()}`);
      state.notes = Array.isArray(data.notes) ? data.notes : [];
      state.quotes = Array.isArray(data.quotes) ? data.quotes : [];
      state.placeholderValues = data.placeholderValues || {};
      state.signOff = data.signOff || null;
      state.notesLoaded = true;
    } catch {
      state.notes = [];
      state.quotes = [];
      state.placeholderValues = {};
      state.signOff = null;
    }
    renderNotesPanel();
    renderQuotesPanel();
    syncCommentsToIframe();
  }

  async function saveNotesToBackend({ skipNotesRender = false } = {}) {
    try {
      const q = queryParamsWithContext();
      await apiPost(`/api/notes?${q.toString()}`, {
        notes: state.notes,
        quotes: state.quotes,
        placeholderValues: state.placeholderValues,
        signOff: state.signOff
      });
    } catch (err) {
      showToast(`Save error: ${err.message}`, true);
    }
    if (!skipNotesRender) {
      renderNotesPanel();
    } else {
      updateCounts();
    }
    renderQuotesPanel();
    syncCommentsToIframe();
  }

  let auditDrawerEl = null;
  function ensureAuditDrawer() {
    if (auditDrawerEl) return auditDrawerEl;
    auditDrawerEl = document.createElement('section');
    auditDrawerEl.id = 'audit-findings-drawer';
    auditDrawerEl.className = 'audit-drawer hidden';
    auditDrawerEl.setAttribute('aria-label', 'Live Governance Audit Findings');
    els.banner.parentNode.insertBefore(auditDrawerEl, els.banner);
    return auditDrawerEl;
  }

  function renderAuditDrawer() {
    const drawer = ensureAuditDrawer();
    drawer.classList.toggle('hidden', !state.auditDrawerOpen);
    els.auditPill?.setAttribute('aria-expanded', state.auditDrawerOpen ? 'true' : 'false');
    if (!state.auditDrawerOpen) return;
    const d = state.audit;
    if (!d) {
      drawer.innerHTML =
        `<div class="notes-head">` +
        `<span class="quotes-panel-title">Governance Audit</span>` +
        `<div class="action-cluster">` +
        `<button type="button" class="btn btn-sm" id="btn-rerun-audit">Re-Run Audit</button>` +
        `<button type="button" class="btn btn-sm" id="btn-close-audit">Close</button>` +
        `</div></div>` +
        `<div class="notes-empty">Audit data unavailable for this workspace.</div>`;
    } else {
      const findings = Array.isArray(d.findings) ? d.findings : [];
      const findingsHtml = findings.length
        ? findings
            .map(
              (f) =>
                `<div class="audit-finding-card sev-${esc(String(f.severity || 'medium').toLowerCase())}">` +
                `<div class="note-head">` +
                `<span class="note-loc">[${esc(f.severity)}] ${esc(f.title || f.id)}</span>` +
                `<span class="meta-pill">${esc(f.pillar || 'audit')}${f.selector ? ` · ${esc(f.selector)}` : ''}</span>` +
                `</div>` +
                `<div class="ph-detail">${esc(f.detail || '')}</div>` +
                `</div>`
            )
            .join('')
        : `<div class="notes-empty">Zero governance findings — all checks passed (${esc(String(d.overallScore))} ${esc(d.grade)}).</div>`;
      drawer.innerHTML =
        `<div class="notes-head">` +
        `<div class="audit-summary-row">` +
        `<span class="quotes-panel-title">${esc(d.stageLabel || d.stage || 'Stage')} · v${esc(d.semver)} · ${esc(String(d.overallScore))} ${esc(d.grade)}</span>` +
        `<span class="meta-pill">${esc(d.engine || 'audit')} (${esc(String(d.elapsedMs || 0))}ms)</span>` +
        `<span class="meta-pill ${d.tkgPass === false ? 'bad' : d.tkgPass ? 'ok' : ''}">TKG: ${esc(d.tkgSummary || 'N/A')}</span>` +
        `<span class="meta-pill ${d.sealPass === false ? 'bad' : d.sealPass ? 'ok' : ''}">Seal: ${esc(d.sealSummary || 'N/A')}</span>` +
        `</div>` +
        `<div class="action-cluster">` +
        `<button type="button" class="btn btn-sm btn-primary" id="btn-rerun-audit">Re-Run Audit</button>` +
        `<button type="button" class="btn btn-sm" id="btn-close-audit">Close</button>` +
        `</div></div>` +
        `<div class="notes-list">${findingsHtml}</div>`;
    }
    $('btn-close-audit')?.addEventListener('click', () => {
      state.auditDrawerOpen = false;
      renderAuditDrawer();
      els.auditPill?.focus();
    });
    $('btn-rerun-audit')?.addEventListener('click', async () => {
      await runBackendAudit();
      renderAuditDrawer();
    });
  }

  async function runBackendAudit() {
    try {
      const q = queryParamsWithContext();
      const data = await apiGet(`/api/audit?${q.toString()}`);
      state.audit = data;
      els.auditPill.textContent = `v${data.semver} · ${data.overallScore} ${data.grade}`;
      els.auditPill.className = 'meta-pill meta-pill-btn ' + (data.overallScore >= 90 ? 'ok' : data.overallScore >= 75 ? 'warn' : 'bad');
    } catch {
      els.auditPill.textContent = 'Audit N/A';
      els.auditPill.className = 'meta-pill meta-pill-btn';
    }
    if (state.auditDrawerOpen) renderAuditDrawer();
  }

  function compileSingleQuotePrompt(q, idx) {
    const docName = q.doc || state.doc;
    const sec = q.section ? ` (${q.section})` : '';
    return [
      `# Briskli 2.0 Quoted Passage #${idx + 1} (${state.workspaceRoot || docName})`,
      '',
      `${idx + 1}. \`${docName}\`${sec}`,
      `   > "${q.quote || ''}"`
    ].join('\n');
  }

  function compileAllQuotesPrompt({ includeAll = false } = {}) {
    const list = includeAll ? state.quotes : filterByStatus(state.quotes, 'open');
    if (!list.length) {
      return `Reviewing \`${state.doc}\` via Briskli 2.0.`;
    }
    const lines = [
      `# Briskli 2.0 ${includeAll ? 'All' : 'Open'} Saved Quotes (${list.length}) — ${state.workspaceRoot || state.doc}`,
      ''
    ];
    list.forEach((q, i) => {
      const sec = q.section ? ` (${q.section})` : '';
      lines.push(`${i + 1}. \`${q.doc || state.doc}\`${sec}`);
      lines.push(`   > "${q.quote || ''}"`);
    });
    return lines.join('\n');
  }

  function compileSingleCommentPrompt(n, idx) {
    const sec = n.section ? ` (${n.section})` : '';
    const lines = [
      `# Briskli 2.0 Documentation Comment #${idx + 1} (${state.workspaceRoot || n.doc})`,
      '',
      `${idx + 1}. \`${n.doc}\`${sec}`
    ];
    if (n.quote || n.originalText) lines.push(`   > "${n.quote || n.originalText}"`);
    if (n.note || n.proposedText) lines.push(`   - Comment:\n${String(n.note || n.proposedText).split('\n').map((l) => `     ${l}`).join('\n')}`);
    return lines.join('\n');
  }

  function compileCommentsAndMetaPrompt({ includeAll = false } = {}) {
    const openNotes = includeAll ? state.notes : filterByStatus(state.notes, 'open');
    const lines = [`# Briskli 2.0 Documentation Feedback (${state.workspaceRoot || state.doc})`, ''];
    if (state.signOff) {
      lines.push(`## Stage-Gate Sign-Off Decision`);
      lines.push(`- **Status:** \`${state.signOff.status}\``);
      lines.push(`- **Reviewer:** ${state.signOff.reviewer}`);
      if (state.signOff.notes) lines.push(`- **Notes:** ${state.signOff.notes}`);
      lines.push('');
    }
    const phFilled = getFilledPlaceholderEntries();
    if (phFilled.length) {
      lines.push(`## Confirmed Placeholder Answers (${phFilled.length})`);
      phFilled.forEach((ph, i) => {
        const docTag = ph.doc && ph.doc !== state.doc ? `[${ph.doc}] ` : '';
        lines.push(`${i + 1}. ${docTag}**${ph.field}:** ${ph.value}`);
      });
      lines.push('');
    }
    if (openNotes.length) {
      lines.push(`## Quoted Passages & Comments (${openNotes.length})`);
      openNotes.forEach((n, i) => {
        const sec = n.section ? ` (${n.section})` : '';
        lines.push(`${i + 1}. \`${n.doc}\`${sec}`);
        if (n.quote || n.originalText) lines.push(`   > "${n.quote || n.originalText}"`);
        if (n.note || n.proposedText) {
          lines.push(`   - Comment:`);
          String(n.note || n.proposedText)
            .split('\n')
            .forEach((ln) => lines.push(`     ${ln}`));
        }
      });
      lines.push('');
    }
    if (!state.signOff && !phFilled.length && !openNotes.length) {
      lines.push(`Reviewing \`${state.doc}\` via Briskli 2.0.`);
    }
    return lines.join('\n');
  }

  function compileStructuredPrompt({ includeAll = false } = {}) {
    const openNotes = includeAll ? state.notes : filterByStatus(state.notes, 'open');
    const openQuotes = includeAll ? state.quotes : filterByStatus(state.quotes, 'open');
    const lines = [`# Briskli 2.0 Documentation Feedback (${state.workspaceRoot || state.doc})`, ''];
    if (state.signOff) {
      lines.push(`## Stage-Gate Sign-Off Decision`);
      lines.push(`- **Status:** \`${state.signOff.status}\``);
      lines.push(`- **Reviewer:** ${state.signOff.reviewer}`);
      if (state.signOff.notes) lines.push(`- **Notes:** ${state.signOff.notes}`);
      lines.push('');
    }
    const phFilled = getFilledPlaceholderEntries();
    if (phFilled.length) {
      lines.push(`## Confirmed Placeholder Answers (${phFilled.length})`);
      phFilled.forEach((ph, i) => {
        const docTag = ph.doc && ph.doc !== state.doc ? `[${ph.doc}] ` : '';
        lines.push(`${i + 1}. ${docTag}**${ph.field}:** ${ph.value}`);
      });
      lines.push('');
    }
    if (openQuotes.length) {
      lines.push(`## Saved Quotes (${openQuotes.length})`);
      openQuotes.forEach((q, i) => {
        const sec = q.section ? ` (${q.section})` : '';
        lines.push(`${i + 1}. \`${q.doc}\`${sec}`);
        lines.push(`   > "${q.quote || ''}"`);
      });
      lines.push('');
    }
    if (openNotes.length) {
      lines.push(`## Comments (${openNotes.length})`);
      openNotes.forEach((n, i) => {
        const sec = n.section ? ` (${n.section})` : '';
        lines.push(`${i + 1}. \`${n.doc}\`${sec}`);
        if (n.quote || n.originalText) lines.push(`   > "${n.quote || n.originalText}"`);
        if (n.note || n.proposedText) {
          lines.push(`   - Comment:`);
          String(n.note || n.proposedText)
            .split('\n')
            .forEach((ln) => lines.push(`     ${ln}`));
        }
      });
      lines.push('');
    }
    if (!state.signOff && !phFilled.length && !openQuotes.length && !openNotes.length) {
      lines.push(`Reviewing \`${state.doc}\` via Briskli 2.0.`);
    }
    return lines.join('\n');
  }

  async function copyTextWithFallback(text, successMsg) {
    if (!text) {
      showToast('Nothing to copy.', true);
      return;
    }
    try {
      await apiPost('/api/copy-clipboard', { text });
      showToast(successMsg);
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
      } catch (err) {
        showToast(`Clipboard failed: ${err.message}`, true);
      }
    }
  }

  async function refreshConversationsList() {
    try {
      const q = queryParamsWithContext();
      const data = await apiGet(`/api/conversations?${q.toString()}`);
      const list = Array.isArray(data.conversations) ? data.conversations : [];
      state.conversations = list;

      const desired = state.conversationId || effectiveConvId() || data.defaultConversationId || list[0]?.id || '';
      els.sendConvSelect.innerHTML = '';

      if (!list.length && desired) {
        const opt = document.createElement('option');
        opt.value = desired;
        opt.textContent = `Active Conversation (${desired.slice(0, 8)})`;
        els.sendConvSelect.appendChild(opt);
      } else if (!list.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No target conversation detected';
        els.sendConvSelect.appendChild(opt);
      } else {
        for (const c of list) {
          const opt = document.createElement('option');
          opt.value = c.id;
          const shortId = String(c.id || '').slice(0, 8);
          const labelTitle = (c.title || 'Conversation').trim();
          const clipped = labelTitle.length > 44 ? labelTitle.slice(0, 44) + '...' : labelTitle;
          opt.textContent = `${clipped} (${shortId})`;
          els.sendConvSelect.appendChild(opt);
        }
      }

      if (desired) {
        const existsOpt = Array.from(els.sendConvSelect.options).some((o) => o.value === desired);
        if (!existsOpt) {
          const extra = document.createElement('option');
          extra.value = desired;
          extra.textContent = `Active Conversation (${desired.slice(0, 8)})`;
          els.sendConvSelect.insertBefore(extra, els.sendConvSelect.firstChild);
        }
        els.sendConvSelect.value = desired;
      }
    } catch {
      const fallback = state.conversationId || effectiveConvId();
      if (fallback && els.sendConvSelect.options.length === 0) {
        const opt = document.createElement('option');
        opt.value = fallback;
        opt.textContent = `Active Conversation (${fallback.slice(0, 8)})`;
        els.sendConvSelect.appendChild(opt);
        els.sendConvSelect.value = fallback;
      }
    }
  }

  function closeSendDrawer({ restoreFocus = false } = {}) {
    els.sendDrawer.classList.add('hidden');
    els.btnSendTop.setAttribute('aria-expanded', 'false');
    state.pendingDispatchIds = null;
    if (restoreFocus) els.btnSendTop.focus();
  }

  function mergeDispatchIds(a, b) {
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean)));
    return {
      noteIds: uniq([...(a?.noteIds || []), ...(b?.noteIds || [])]),
      quoteIds: uniq([...(a?.quoteIds || []), ...(b?.quoteIds || [])]),
      revisionIds: uniq([...(a?.revisionIds || []), ...(b?.revisionIds || [])]),
      brandingNoteIds: uniq([...(a?.brandingNoteIds || []), ...(b?.brandingNoteIds || [])])
    };
  }

  function openSendDrawer({ text = '', label = '', append = false, dispatchedIds = null } = {}) {
    hideSelectionBar();
    closeCommentPopover();
    setPickMode(false);
    if (!els.drawer.classList.contains('hidden')) {
      closeQuoteDrawer({ clearPicked: false });
    }
    const wasHidden = els.sendDrawer.classList.contains('hidden');
    els.sendDrawer.classList.remove('hidden');
    els.btnSendTop.setAttribute('aria-expanded', 'true');
    els.sendPreviewLabel.textContent = label || 'Review & edit message before sending to Agent';

    if (append && !wasHidden && els.sendInput.value.trim()) {
      els.sendInput.value = `${els.sendInput.value.replace(/\s+$/, '')}\n\n${text || ''}`;
      state.pendingDispatchIds = mergeDispatchIds(state.pendingDispatchIds, dispatchedIds);
    } else {
      els.sendInput.value = text || '';
      state.pendingDispatchIds = dispatchedIds || null;
    }
    autoResizeTextarea(els.sendInput, 96, 280);
    els.sendInput.focus();
    els.sendInput.selectionStart = els.sendInput.selectionEnd = els.sendInput.value.length;
    refreshConversationsList();
  }

  async function confirmAndDispatchToAgent({ dryRun = false } = {}) {
    if (state.sendingToAgent) return false;
    const trimmed = els.sendInput.value.trim();
    if (!trimmed) {
      showToast('Message cannot be empty.', true);
      els.sendInput.focus();
      return false;
    }
    const targetConv = els.sendConvSelect.value || effectiveConvId();
    if (!targetConv) {
      showToast('Select a target conversation first.', true);
      els.sendConvSelect.focus();
      return false;
    }

    state.sendingToAgent = true;
    els.btnConfirmSend.disabled = true;
    els.btnConfirmSend.textContent = 'Sending...';
    const pendingIds = state.pendingDispatchIds;
    try {
      const res = await apiPost('/api/dispatch-review', {
        conversationId: targetConv,
        workspaceUri: state.workspaceUri || state.workspaceRoot,
        port: state.port,
        prompt: trimmed,
        ...(pendingIds ? { dispatchedIds: pendingIds } : {}),
        ...(dryRun ? { dryRun: true } : {})
      });
      if (res.conversationId) {
        state.conversationId = res.conversationId;
      }
      if (!dryRun && pendingIds) {
        const sentNoteSet = new Set(pendingIds.noteIds || []);
        const sentQuoteSet = new Set(pendingIds.quoteIds || []);
        const nowIso = new Date().toISOString();
        state.notes.forEach((n) => {
          if (sentNoteSet.has(n.id) && itemStatus(n) === 'open') {
            n.status = 'sent';
            n.updatedAt = nowIso;
          }
        });
        state.quotes.forEach((q) => {
          if (sentQuoteSet.has(q.id) && itemStatus(q) === 'open') {
            q.status = 'sent';
          }
        });
        renderNotesPanel();
        renderQuotesPanel();
        if (window.__briskliStudio?.refreshRevisions) {
          window.__briskliStudio.refreshRevisions();
        }
        if (window.__briskliStudio?.refreshBranding) {
          window.__briskliStudio.refreshBranding();
        }
      }
      closeSendDrawer();
      els.sendInput.value = '';
      showToast('Sent to Agent');
      return true;
    } catch (err) {
      showToast(`Send failed: ${err.message}`, true);
      return false;
    } finally {
      state.sendingToAgent = false;
      els.btnConfirmSend.disabled = false;
      els.btnConfirmSend.textContent = 'Confirm & Send';
    }
  }

  async function addSavedQuote({ quote, section, selector, textOffset, bodyTextOffset, doc }) {
    const cleanQuote = String(quote || '').trim();
    if (!cleanQuote) return null;
    const item = {
      id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      doc: doc || state.doc,
      section: section || '',
      selector: selector || '',
      textOffset: typeof textOffset === 'number' ? textOffset : -1,
      bodyTextOffset: typeof bodyTextOffset === 'number' ? bodyTextOffset : -1,
      quote: cleanQuote,
      createdAt: new Date().toISOString()
    };
    state.quotes.push(item);
    await saveNotesToBackend();
    showToast(`Added quote #${state.quotes.length} to Quotes`);
    return item;
  }

  function clearCurrentAnchorState() {
    state.selection = '';
    state.selectionSection = '';
    state.selectionSelector = '';
    state.selectionOffset = -1;
    state.selectionBodyOffset = -1;
    state.selectionSource = '';
    state.latchedSelection = null;
    state.selectionGuardUntil = 0;
    postToFrame({ type: 'BRISKLI_CLEAR_PICKED_BLOCK' });
  }

  function addDraftComment(noteText) {
    const clean = String(noteText || '').trim();
    if (!clean) return null;
    const hasSelection = Boolean(state.selection);
    const item = {
      id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      type: hasSelection ? 'quote' : 'page',
      doc: state.doc,
      section: hasSelection ? (state.selectionSection || '') : '',
      selector: hasSelection ? (state.selectionSelector || '') : '',
      textOffset: hasSelection && typeof state.selectionOffset === 'number' ? state.selectionOffset : -1,
      bodyTextOffset: hasSelection && typeof state.selectionBodyOffset === 'number' ? state.selectionBodyOffset : -1,
      quote: state.selection || '',
      note: clean,
      createdAt: new Date().toISOString()
    };
    state.notes.push(item);
    return item;
  }

  let stepperPopoverEl = null;
  function ensureStepperPopover() {
    if (stepperPopoverEl) return stepperPopoverEl;
    stepperPopoverEl = document.createElement('div');
    stepperPopoverEl.id = 'node-stepper-popover';
    stepperPopoverEl.className = 'node-stepper-popover hidden';
    stepperPopoverEl.setAttribute('role', 'dialog');
    stepperPopoverEl.setAttribute('aria-label', 'Document Stepper and Section Outline');
    document.body.appendChild(stepperPopoverEl);
    return stepperPopoverEl;
  }

  function stepDocRelative(delta) {
    if (!state.docs.length) return;
    const idx = Math.max(0, state.docs.indexOf(state.doc));
    const nextIdx = Math.max(0, Math.min(state.docs.length - 1, idx + delta));
    const nextDoc = state.docs[nextIdx];
    if (nextDoc && nextDoc !== state.doc) {
      state.stepperOpen = false;
      renderStepperPopover();
      loadDocument(nextDoc, '');
    }
  }

  function renderStepperPopover() {
    const pop = ensureStepperPopover();
    pop.classList.toggle('hidden', !state.stepperOpen);
    els.nodePill?.setAttribute('aria-expanded', state.stepperOpen ? 'true' : 'false');
    if (!state.stepperOpen) return;
    const pillRect = els.nodePill?.getBoundingClientRect?.();
    if (pillRect) {
      pop.style.top = `${Math.round(pillRect.bottom + 6)}px`;
      pop.style.left = `${Math.max(8, Math.round(pillRect.left))}px`;
    }
    const idx = Math.max(0, state.docs.indexOf(state.doc));
    const total = state.docs.length || 1;
    const outlineHtml = state.docOutline.length
      ? state.docOutline
          .map(
            (h) =>
              `<button type="button" class="stepper-outline-item lvl-${esc(h.tag)}" data-outline-sel="${esc(h.selector)}" data-outline-id="${esc(h.id)}">` +
              `<span class="stepper-tag">${esc(h.tag)}</span>` +
              `<span class="selection-preview">${esc(h.text)}</span>` +
              `</button>`
          )
          .join('')
      : '<div class="notes-empty">No H1-H3 headings found in this document.</div>';
    pop.innerHTML =
      `<div class="stepper-pop-head">` +
      `<span>Node [${idx + 1}/${total}] · ${esc(state.doc || '')}</span>` +
      `<div class="action-cluster">` +
      `<button type="button" class="btn btn-sm" id="btn-step-prev" ${idx <= 0 ? 'disabled' : ''}>&#9664; Prev</button>` +
      `<button type="button" class="btn btn-sm" id="btn-step-next" ${idx >= total - 1 ? 'disabled' : ''}>Next &#9654;</button>` +
      `</div>` +
      `</div>` +
      `<div class="stepper-outline-list">${outlineHtml}</div>`;
    $('btn-step-prev')?.addEventListener('click', () => stepDocRelative(-1));
    $('btn-step-next')?.addEventListener('click', () => stepDocRelative(1));
    pop.querySelectorAll('[data-outline-sel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sel = btn.dataset.outlineSel;
        const id = btn.dataset.outlineId;
        if (id) {
          postToFrame({ type: 'BRISKLI_SCROLL_HASH', hash: id });
        } else if (sel) {
          postToFrame({ type: 'BRISKLI_SCROLL_TO_SELECTOR', selector: sel });
        }
        state.stepperOpen = false;
        renderStepperPopover();
      });
    });
  }

  function updateNodeStepperPill(nodeIdxStr, nodeTotalStr) {
    if (!els.nodePill) return;
    const totalNum = Math.max(1, Number.parseInt(String(nodeTotalStr || state.docs.length || 1), 10) || 1);
    const curIdx = Math.max(0, state.docs.indexOf(state.doc));
    const idxNum = Number.parseInt(String(nodeIdxStr || ''), 10) || (curIdx + 1);

    els.nodePill.className = 'meta-pill meta-pill-btn';
    els.nodePill.setAttribute('role', 'button');
    els.nodePill.setAttribute('tabindex', '0');
    els.nodePill.setAttribute('aria-haspopup', 'dialog');
    els.nodePill.setAttribute('aria-controls', 'node-stepper-popover');
    els.nodePill.setAttribute('aria-expanded', state.stepperOpen ? 'true' : 'false');
    els.nodePill.title = 'Click for H1-H3 section outline or use arrows for Prev/Next document';

    els.nodePill.innerHTML = '';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'stepper-mini-btn';
    prevBtn.textContent = '\u25C0';
    prevBtn.title = 'Previous document';
    prevBtn.setAttribute('aria-label', 'Previous document');
    prevBtn.disabled = curIdx <= 0;
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepDocRelative(-1);
    });

    const labelSpan = document.createElement('span');
    labelSpan.textContent = `[${idxNum}/${totalNum}]`;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'stepper-mini-btn';
    nextBtn.textContent = '\u25B6';
    nextBtn.title = 'Next document';
    nextBtn.setAttribute('aria-label', 'Next document');
    nextBtn.disabled = curIdx >= state.docs.length - 1;
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepDocRelative(1);
    });

    els.nodePill.appendChild(prevBtn);
    els.nodePill.appendChild(labelSpan);
    els.nodePill.appendChild(nextBtn);
    if (state.stepperOpen) renderStepperPopover();
  }

  async function loadDocument(docOverride = state.doc, hashOverride = state.hash, forceReload = false) {
    if (state.loading) return;
    state.loading = true;
    const prevDoc = state.doc;
    if (prevDoc) saveDraftForCurrentDoc();

    setLamp('idle');
    setPickMode(false);
    hideSelectionBar();
    clearCurrentAnchorState();
    closeCommentPopover();
    if (!els.frame.srcdoc && !els.frame.getAttribute('src')) {
      setBanner('Fetching pinned HTML-TKG document from Briskli 2.0...');
    }

    try {
      const q = queryParamsWithContext();
      if (state.pin) q.set('pin', state.pin);
      if (docOverride) q.set('doc', docOverride);
      if (hashOverride) q.set('hash', hashOverride);
      if (isBrowserPortal) q.set('metaOnly', '1');

      const data = await apiGet(`/api/doc?${q.toString()}`);
      const rootChanged = data.workspaceRoot && data.workspaceRoot !== state.workspaceRoot;
      state.port = String(data.port || state.port);
      if (data.pin && !state.pin) state.pin = String(data.pin);
      if (data.docOrigin) state.docOrigin = String(data.docOrigin);
      state.doc = data.doc;
      state.hash = data.hash || '';
      state.title = data.title || data.doc;
      state.docs = Array.isArray(data.docs) ? data.docs : [data.doc];
      state.docOutline = [];
      state.frameViewport = { scrollX: 0, scrollY: 0, innerWidth: 0, innerHeight: 0 };
      state.workspaceRoot = data.workspaceRoot || state.workspaceRoot;
      rememberLastWorkspaceRoot(state.workspaceRoot);
      state.fileUri = data.fileUri || '';
      state.sessionConversationId = data.sessionConversationId || state.sessionConversationId;
      state.portalPort = data.portalPort || state.portalPort;

      if (rootChanged) {
        state.draftsByDoc = Object.create(null);
      }
      restoreDraftForDoc(state.doc);

      els.addrPill.textContent = `127.0.0.1:${state.port}`;
      const trustTag = data.pinVerified ? 'PINNED' : data.scannerVerified ? 'CA-VERIFIED' : 'TLS';
      els.cryptoPill.textContent = `${data.kem || 'X25519MLKEM768'} · ${trustTag}`;
      const computedIdx = String(Math.max(1, state.docs.indexOf(state.doc) + 1));
      updateNodeStepperPill(data.nodeIndex || computedIdx, data.nodeTotal || String(state.docs.length));
      els.btnSource.disabled = isBrowserPortal || !state.fileUri || !window.sidecar?.ui?.toggleAuxPane;
      els.btnSource.classList.toggle('hidden', isBrowserPortal);

      if (!isBrowserPortal && els.btnOpenBrowser) {
        const bq = new URLSearchParams();
        if (state.port) bq.set('port', state.port);
        if (state.doc) bq.set('doc', state.doc);
        const conv = effectiveConvId();
        if (conv) bq.set('conv', conv);
        els.btnOpenBrowser.href = `http://127.0.0.1:${state.portalPort}/?${bq.toString()}`;
        els.btnOpenBrowser.classList.remove('hidden');
      } else if (els.btnOpenBrowser) {
        els.btnOpenBrowser.classList.add('hidden');
      }

      ensureDocOpenInTabs(state.doc);
      renderTabs();
      if (isBrowserPortal) {
        const docQ = new URLSearchParams();
        if (state.port) docQ.set('port', state.port);
        if (state.pin) docQ.set('pin', state.pin);
        if (state.doc) docQ.set('doc', state.doc);
        if (state.hash) docQ.set('hash', state.hash);
        if (state.workspaceUri || state.workspaceRoot) docQ.set('workspaceUri', state.workspaceUri || state.workspaceRoot);
        if (effectiveConvId()) docQ.set('conversationId', effectiveConvId());
        if (forceReload) docQ.set('_t', String(Date.now()));

        els.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        els.frame.removeAttribute('srcdoc');
        els.frame.src = `${state.docOrigin || ''}/__doc?${docQ.toString()}`;

        const navQ = new URLSearchParams();
        if (state.port) navQ.set('port', state.port);
        if (state.doc) navQ.set('doc', state.doc);
        if (state.hash) navQ.set('hash', state.hash);
        if (effectiveConvId()) navQ.set('conv', effectiveConvId());
        window.history.replaceState(null, '', `/?${navQ.toString()}`);

        const shortName = state.doc.split('/').pop() || 'Briskli 2.0';
        document.title = `${shortName} — Briskli 2.0`;
      } else {
        els.frame.setAttribute('sandbox', 'allow-scripts');
        els.frame.removeAttribute('src');
        els.frame.srcdoc = data.srcdoc;
        const shortName = state.doc.split('/').pop() || 'Briskli 2.0';
        window.sidecar?.ui?.setTabTitle(`Briskli · ${shortName}`);
      }

      els.frame.classList.remove('hidden');
      setBanner('');
      setLamp('ok');

      if (rootChanged || !state.notesLoaded || forceReload) {
        await loadNotesFromBackend();
      }
      if (rootChanged || !state.audit) {
        runBackendAudit();
      }
    } catch (err) {
      setLamp('err');
      els.frame.classList.add('hidden');
      setBanner(`Briskli 2.0 error: ${err.message}`, true);
    } finally {
      state.loading = false;
    }
  }

  function getOpenNoteIds() {
    return state.notes.filter((n) => itemStatus(n) === 'open').map((n) => n.id);
  }

  function getOpenQuoteIds() {
    return state.quotes.filter((q) => itemStatus(q) === 'open').map((q) => q.id);
  }

  function closeImageMenu() {
    els.imageMenuDropdown?.classList.add('hidden');
    els.btnImageMenu?.setAttribute('aria-expanded', 'false');
  }

  let dragCropCleanup = null;
  function cancelDragCrop() {
    state.dragCropActive = false;
    els.dragCropOverlay?.classList.add('hidden');
    els.dragCropRect?.classList.add('hidden');
    if (dragCropCleanup) {
      dragCropCleanup();
      dragCropCleanup = null;
    }
  }

  const studio = typeof window.createBriskliStudio === 'function'
    ? window.createBriskliStudio({
        apiGet,
        apiPost,
        showToast,
        openSendDrawer,
        loadDocument,
        getContextState: () => ({
          workspaceUri: state.workspaceUri,
          workspaceRoot: state.workspaceRoot,
          convId: effectiveConvId(),
          port: state.port
        })
      })
    : null;
  if (studio) {
    window.__briskliStudio = studio;
  }

  async function runStudioScreenshot(mode) {
    if (!studio) return;
    showToast(`Capturing ${mode} screenshot...`);
    const frameRect = els.frame.getBoundingClientRect();
    const frameW = Math.max(320, Math.round(frameRect.width || els.docWrap.clientWidth || window.innerWidth || 1440));
    const frameH = Math.max(240, Math.round(frameRect.height || els.docWrap.clientHeight || window.innerHeight || 900));
    const q = queryParamsWithContext();
    const res = await apiPost(`/api/studio/screenshot?${q.toString()}`, {
      mode: mode === 'drag' ? 'viewport' : mode,
      doc: state.doc,
      port: state.port,
      viewportWidth: Math.max(800, window.innerWidth || 1440),
      viewportHeight: Math.max(600, window.innerHeight || 900),
      frameWidth: frameW,
      frameHeight: frameH,
      scrollX: state.frameViewport?.scrollX || 0,
      scrollY: state.frameViewport?.scrollY || 0
    });
    if (mode !== 'drag') {
      await studio.loadExternalImage(res.dataUrl, {
        sourceType: `screenshot-${mode}`,
        sourceRel: state.doc,
        title: `${mode.toUpperCase()} Capture (${state.doc || 'Desktop'})`,
        focusComment: true
      });
      return;
    }
    if (!els.dragCropOverlay || !els.dragCropRect) return;
    cancelDragCrop();
    state.dragCropActive = true;
    els.dragCropOverlay.classList.remove('hidden');
    els.dragCropRect.classList.add('hidden');

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const onDown = (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      els.dragCropRect.style.left = `${startX}px`;
      els.dragCropRect.style.top = `${startY}px`;
      els.dragCropRect.style.width = '0px';
      els.dragCropRect.style.height = '0px';
      els.dragCropRect.classList.remove('hidden');
    };

    const onMove = (ev) => {
      if (!dragging) return;
      const rx = Math.min(startX, ev.clientX);
      const ry = Math.min(startY, ev.clientY);
      const rw = Math.abs(ev.clientX - startX);
      const rh = Math.abs(ev.clientY - startY);
      els.dragCropRect.style.left = `${rx}px`;
      els.dragCropRect.style.top = `${ry}px`;
      els.dragCropRect.style.width = `${rw}px`;
      els.dragCropRect.style.height = `${rh}px`;
    };

    const onUp = (ev) => {
      if (!dragging) return;
      dragging = false;
      const rx = Math.min(startX, ev.clientX);
      const ry = Math.min(startY, ev.clientY);
      const rw = Math.abs(ev.clientX - startX);
      const rh = Math.abs(ev.clientY - startY);
      cancelDragCrop();
      if (rw < 12 || rh < 12) {
        showToast('Region too small — drag a box >= 12px', true);
        return;
      }
      const curFrameRect = els.frame.getBoundingClientRect();
      const relLeft = Math.max(0, rx - curFrameRect.left);
      const relTop = Math.max(0, ry - curFrameRect.top);
      const relRight = Math.min(curFrameRect.width || frameW, (rx + rw) - curFrameRect.left);
      const relBottom = Math.min(curFrameRect.height || frameH, (ry + rh) - curFrameRect.top);
      const relW = Math.max(12, relRight - relLeft);
      const relH = Math.max(12, relBottom - relTop);
      const img = new Image();
      img.onload = async () => {
        const natW = img.naturalWidth || res.frameWidth || res.width || frameW;
        const natH = img.naturalHeight || res.frameHeight || res.height || frameH;
        const scaleX = natW / Math.max(1, curFrameRect.width || frameW);
        const scaleY = natH / Math.max(1, curFrameRect.height || frameH);
        const sx = Math.max(0, Math.min(natW - 16, Math.round(relLeft * scaleX)));
        const sy = Math.max(0, Math.min(natH - 16, Math.round(relTop * scaleY)));
        const sw = Math.max(16, Math.min(natW - sx, Math.round(relW * scaleX)));
        const sh = Math.max(16, Math.min(natH - sy, Math.round(relH * scaleY)));
        const c = document.createElement('canvas');
        c.width = sw;
        c.height = sh;
        c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        await studio.loadExternalImage(c.toDataURL('image/png'), {
          sourceType: 'screenshot-drag',
          sourceRel: state.doc,
          title: `Region Crop (${sw}x${sh})`,
          focusComment: true
        });
      };
      img.src = res.dataUrl;
    };

    els.dragCropOverlay.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dragCropCleanup = () => {
      els.dragCropOverlay?.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }

  async function handleSubmitNewComment({ stageAfter = false } = {}) {
    const rawVal = els.commentInput.value;
    const trimmed = rawVal.trim();
    if (stageAfter && !trimmed && !state.selection && state.notes.length > 0) {
      closeQuoteDrawer();
      openSendDrawer({
        text: compileStructuredPrompt(),
        label: `Review & edit feedback (${state.notes.length} comment${state.notes.length === 1 ? '' : 's'}) before sending`,
        dispatchedIds: { noteIds: getOpenNoteIds(), quoteIds: getOpenQuoteIds() }
      });
      return;
    }
    const created = addDraftComment(rawVal);
    if (!created) {
      showToast('Enter a comment first.', true);
      els.commentInput.focus();
      return;
    }
    els.commentInput.value = '';
    clearCurrentAnchorState();
    saveDraftForCurrentDoc();
    autoResizeTextarea(els.commentInput);
    closeQuoteDrawer();
    await saveNotesToBackend();
    if (stageAfter) {
      openSendDrawer({
        text: compileStructuredPrompt(),
        label: 'Saved comment — review & confirm send to Agent',
        dispatchedIds: { noteIds: [created.id, ...getOpenNoteIds()], quoteIds: getOpenQuoteIds() }
      });
    } else {
      showToast(`Added comment #${state.notes.length} to queue`);
    }
  }

  function handleGlobalEscape() {
    if (state.dragCropActive && els.dragCropOverlay && !els.dragCropOverlay.classList.contains('hidden')) {
      cancelDragCrop();
      return;
    }
    if (els.imageMenuDropdown && !els.imageMenuDropdown.classList.contains('hidden')) {
      closeImageMenu();
      els.btnImageMenu?.focus();
      return;
    }
    const closedTabsMenu = document.getElementById('closed-tabs-menu');
    if (closedTabsMenu && !closedTabsMenu.classList.contains('hidden')) {
      closedTabsMenu.classList.add('hidden');
      document.getElementById('btn-reopen-tabs')?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (els.donateBg && !els.donateBg.classList.contains('hidden')) {
      closeDonateModal({ restoreFocus: true });
      return;
    }
    if (!els.signoffBg.classList.contains('hidden')) {
      els.signoffBg.classList.add('hidden');
      els.btnSignoff.focus();
      return;
    }
    if (state.popoverEditing && state.popoverCommentId) {
      openCommentPopover(state.popoverCommentId, { startEditing: false });
      return;
    }
    if (state.editingNoteId) {
      state.editingNoteId = '';
      renderNotesPanel();
      return;
    }
    if (!els.commentPopover.classList.contains('hidden')) {
      closeCommentPopover({ restoreMarkerFocus: true });
      return;
    }
    if (!els.sendDrawer.classList.contains('hidden')) {
      closeSendDrawer({ restoreFocus: true });
      return;
    }
    if (!els.drawer.classList.contains('hidden')) {
      closeQuoteDrawer({ restoreFocus: true });
      return;
    }
    if (state.pickMode || !els.selectionBar.classList.contains('hidden')) {
      setPickMode(false);
      hideSelectionBar();
      if (state.selectionSource === 'block') {
        clearCurrentAnchorState();
      }
      return;
    }
    if (studio?.isOpen?.()) {
      studio.closeStudio();
      return;
    }
    if (state.stepperOpen) {
      state.stepperOpen = false;
      renderStepperPopover();
      els.nodePill?.focus();
      return;
    }
    if (state.auditDrawerOpen) {
      state.auditDrawerOpen = false;
      renderAuditDrawer();
      els.auditPill?.focus();
      return;
    }
    if (state.quotesOpen) {
      state.quotesOpen = false;
      els.quotesPanel.classList.add('hidden');
      els.btnQuotes.setAttribute('aria-expanded', 'false');
      els.btnQuotes.focus();
      return;
    }
    if (state.panelOpen) {
      state.panelOpen = false;
      els.notesPanel.classList.add('hidden');
      els.btnNotes.setAttribute('aria-expanded', 'false');
      els.btnNotes.focus();
    }
  }

  // Event Bindings
  attachSmartTextarea(els.commentInput, {
    onSubmit: () => handleSubmitNewComment({ stageAfter: false }),
    onCancel: () => closeQuoteDrawer({ restoreFocus: true })
  });

  els.sendInput.addEventListener('input', () => autoResizeTextarea(els.sendInput, 96, 280));
  els.sendInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSendDrawer({ restoreFocus: true });
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      confirmAndDispatchToAgent();
    }
  });
  els.sendForm.addEventListener('submit', (e) => {
    e.preventDefault();
    confirmAndDispatchToAgent();
  });
  els.btnCopySend.addEventListener('click', () => copyTextWithFallback(els.sendInput.value, 'Copied message to clipboard'));
  els.btnCancelSend.addEventListener('click', () => closeSendDrawer({ restoreFocus: true }));
  els.sendConvSelect.addEventListener('change', () => {
    if (els.sendConvSelect.value) {
      state.conversationId = els.sendConvSelect.value;
    }
  });

  els.selectionBar.addEventListener('pointerenter', armSelectionGuard);
  els.selectionBar.addEventListener('pointerdown', armSelectionGuard);
  els.selectionBar.addEventListener('mousedown', (e) => {
    armSelectionGuard();
    e.preventDefault();
  });

  els.btnSelComment.addEventListener('click', () => {
    resolveEffectiveSelection();
    openQuoteDrawer();
  });

  els.btnSelQuote.addEventListener('click', async () => {
    const eff = resolveEffectiveSelection();
    const quoteSnap = {
      quote: eff?.selection || state.selection,
      section: eff?.selectionSection || state.selectionSection,
      selector: eff?.selectionSelector || state.selectionSelector,
      textOffset: typeof eff?.selectionOffset === 'number' ? eff.selectionOffset : state.selectionOffset,
      bodyTextOffset: typeof eff?.selectionBodyOffset === 'number' ? eff.selectionBodyOffset : state.selectionBodyOffset,
      doc: state.doc
    };
    state.selectionGuardUntil = 0;
    state.latchedSelection = null;
    hideSelectionBar();
    setPickMode(false);
    clearCurrentAnchorState();
    postToFrame({ type: 'BRISKLI_CLEAR_SELECTION' });
    await addSavedQuote(quoteSnap);
  });

  function handleTogglePickMode() {
    const next = !state.pickMode;
    setPickMode(next);
    if (!next && els.drawer.classList.contains('hidden') && state.selectionSource === 'block') {
      hideSelectionBar();
      clearCurrentAnchorState();
    } else if (next) {
      showToast('Click any block to comment or quote (Esc to cancel)');
    }
  }

  els.btnPickTop.addEventListener('click', handleTogglePickMode);
  els.btnPickAnchor.addEventListener('click', handleTogglePickMode);

  els.btnComment.addEventListener('pointerenter', armSelectionGuard);
  els.btnComment.addEventListener('pointerdown', armSelectionGuard);
  els.btnComment.addEventListener('mousedown', (e) => {
    armSelectionGuard();
    e.preventDefault();
  });

  els.btnComment.addEventListener('click', () => {
    const isCurrentlyHidden = els.drawer.classList.contains('hidden');
    if (isCurrentlyHidden) {
      resolveEffectiveSelection();
      openQuoteDrawer();
    } else {
      closeQuoteDrawer({ restoreFocus: true });
    }
  });

  els.btnClearQuote.addEventListener('click', () => {
    clearCurrentAnchorState();
    saveDraftForCurrentDoc();
    updateSelectionPreview();
  });

  els.btnCancelComment.addEventListener('click', () => closeQuoteDrawer({ restoreFocus: true }));

  els.commentForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleSubmitNewComment({ stageAfter: false });
  });

  els.btnSendNow.addEventListener('click', () => {
    handleSubmitNewComment({ stageAfter: true });
  });

  els.btnNotes.addEventListener('click', () => {
    state.panelOpen = !state.panelOpen;
    if (state.panelOpen && state.quotesOpen) {
      state.quotesOpen = false;
      els.quotesPanel.classList.add('hidden');
      els.btnQuotes.setAttribute('aria-expanded', 'false');
    }
    els.notesPanel.classList.toggle('hidden', !state.panelOpen);
    els.btnNotes.setAttribute('aria-expanded', state.panelOpen ? 'true' : 'false');
    if (state.panelOpen) renderNotesPanel();
  });

  els.btnCloseNotes.addEventListener('click', () => {
    state.panelOpen = false;
    els.notesPanel.classList.add('hidden');
    els.btnNotes.setAttribute('aria-expanded', 'false');
    els.btnNotes.focus();
  });

  els.btnQuotes.addEventListener('click', () => {
    state.quotesOpen = !state.quotesOpen;
    if (state.quotesOpen && state.panelOpen) {
      state.panelOpen = false;
      els.notesPanel.classList.add('hidden');
      els.btnNotes.setAttribute('aria-expanded', 'false');
    }
    els.quotesPanel.classList.toggle('hidden', !state.quotesOpen);
    els.btnQuotes.setAttribute('aria-expanded', state.quotesOpen ? 'true' : 'false');
    if (state.quotesOpen) renderQuotesPanel();
  });

  els.btnCloseQuotes.addEventListener('click', () => {
    state.quotesOpen = false;
    els.quotesPanel.classList.add('hidden');
    els.btnQuotes.setAttribute('aria-expanded', 'false');
    els.btnQuotes.focus();
  });

  function openAllQuotesInSendDrawer() {
    if (!state.quotes.length) {
      showToast('No quotes saved yet.', true);
      return;
    }
    const openQuotes = filterByStatus(state.quotes, 'open');
    const useAll = openQuotes.length === 0;
    const list = useAll ? state.quotes : openQuotes;
    openSendDrawer({
      text: compileAllQuotesPrompt({ includeAll: useAll }),
      label: `${useAll ? 'All' : 'Open'} saved quotes (${list.length}) — read or edit before sending`,
      dispatchedIds: { quoteIds: list.map((q) => q.id) }
    });
  }

  document.querySelectorAll('[data-notes-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notesFilter = btn.dataset.notesFilter || 'open';
      renderNotesPanel();
    });
  });

  document.querySelectorAll('[data-quotes-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.quotesFilter = btn.dataset.quotesFilter || 'open';
      renderQuotesPanel();
    });
  });

  els.btnToggleTabs?.addEventListener('click', () => {
    state.tabsCollapsed = !state.tabsCollapsed;
    saveTabsUiState();
    renderTabs();
  });

  els.btnImageMenu?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = els.imageMenuDropdown?.classList.toggle('hidden');
    els.btnImageMenu.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
  });

  document.querySelectorAll('[data-studio-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.studioAction;
      closeImageMenu();
      if (!studio) return;
      if (act === 'open-studio') {
        studio.openStudio({ subtab: 'paint' });
      } else if (act === 'project-images') {
        studio.openStudio({ subtab: 'paint', inspectorTab: 'images' });
      } else if (act === 'branding') {
        studio.openStudio({ subtab: 'branding' });
      } else if (act === 'shot-drag') {
        runStudioScreenshot('drag').catch((err) => showToast(`Screenshot failed: ${err.message}`, true));
      } else if (act === 'shot-viewport') {
        runStudioScreenshot('viewport').catch((err) => showToast(`Screenshot failed: ${err.message}`, true));
      } else if (act === 'shot-fullpage') {
        runStudioScreenshot('fullpage').catch((err) => showToast(`Screenshot failed: ${err.message}`, true));
      } else if (act === 'shot-desktop') {
        runStudioScreenshot('desktop').catch((err) => showToast(`Screenshot failed: ${err.message}`, true));
      }
    });
  });

  els.btnSendQuotesTop.addEventListener('click', openAllQuotesInSendDrawer);
  els.btnSendAllQuotes.addEventListener('click', openAllQuotesInSendDrawer);
  els.btnCopyQuotes.addEventListener('click', () => copyTextWithFallback(compileAllQuotesPrompt(), 'Copied quotes to clipboard'));
  let clearQuotesConfirmTimer = null;
  els.btnClearQuotes.addEventListener('click', async () => {
    if (!state.quotes.length) {
      showToast('No quotes to clear.');
      return;
    }
    if (els.btnClearQuotes.dataset.confirmClear !== '1') {
      els.btnClearQuotes.dataset.confirmClear = '1';
      els.btnClearQuotes.textContent = 'Confirm Clear?';
      clearTimeout(clearQuotesConfirmTimer);
      clearQuotesConfirmTimer = setTimeout(() => {
        delete els.btnClearQuotes.dataset.confirmClear;
        els.btnClearQuotes.textContent = 'Clear';
      }, 4000);
      return;
    }
    clearTimeout(clearQuotesConfirmTimer);
    delete els.btnClearQuotes.dataset.confirmClear;
    els.btnClearQuotes.textContent = 'Clear';
    const prevQuotes = state.quotes.map((q) => ({ ...q }));
    state.quotes = [];
    await saveNotesToBackend();
    showToast(`Cleared ${prevQuotes.length} quote(s)`, false, {
      actionLabel: 'Undo',
      durationMs: 8000,
      onAction: async () => {
        state.quotes = prevQuotes;
        await saveNotesToBackend();
        showToast(`Restored ${prevQuotes.length} quote(s)`);
      }
    });
  });

  [els.ptabNotes, els.ptabPlaceholders].forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      state.panelTab = tabBtn.dataset.ptab;
      els.ptabNotes.classList.toggle('active', state.panelTab === 'notes');
      els.ptabNotes.setAttribute('aria-selected', state.panelTab === 'notes' ? 'true' : 'false');
      els.ptabPlaceholders.classList.toggle('active', state.panelTab === 'placeholders');
      els.ptabPlaceholders.setAttribute('aria-selected', state.panelTab === 'placeholders' ? 'true' : 'false');
      els.notesList.classList.toggle('hidden', state.panelTab !== 'notes');
      els.placeholdersList.classList.toggle('hidden', state.panelTab !== 'placeholders');
    });
  });

  els.btnSendTop.addEventListener('click', async () => {
    if (!els.sendDrawer.classList.contains('hidden')) {
      closeSendDrawer({ restoreFocus: true });
      return;
    }
    if (!els.drawer.classList.contains('hidden') && els.commentInput.value.trim()) {
      const created = addDraftComment(els.commentInput.value);
      if (created) {
        els.commentInput.value = '';
        clearCurrentAnchorState();
        saveDraftForCurrentDoc();
        autoResizeTextarea(els.commentInput);
        await saveNotesToBackend();
      }
    }
    const openNoteIds = getOpenNoteIds();
    const openQuoteIds = getOpenQuoteIds();
    const itemCount = openNoteIds.length + openQuoteIds.length + getFilledPlaceholderEntries().length;
    openSendDrawer({
      text: compileStructuredPrompt(),
      label: `Review & edit open feedback (${itemCount} item${itemCount === 1 ? '' : 's'}) before sending`,
      dispatchedIds: { noteIds: openNoteIds, quoteIds: openQuoteIds }
    });
  });

  els.btnSendAgent.addEventListener('click', () => {
    const openNoteIds = getOpenNoteIds();
    openSendDrawer({
      text: compileCommentsAndMetaPrompt(),
      label: `Review ${openNoteIds.length} open comment(s) before sending to Agent`,
      dispatchedIds: { noteIds: openNoteIds }
    });
  });

  els.btnCopyPrompt.addEventListener('click', () => copyTextWithFallback(compileStructuredPrompt(), 'Copied feedback to clipboard'));

  let clearNotesConfirmTimer = null;
  els.btnClearNotes.addEventListener('click', async () => {
    const hasAny =
      state.notes.length > 0 ||
      Object.values(state.placeholderValues || {}).some((v) => String(v || '').trim()) ||
      Boolean(state.signOff);
    if (!hasAny) {
      showToast('No comments or placeholders to clear.');
      return;
    }
    if (els.btnClearNotes.dataset.confirmClear !== '1') {
      els.btnClearNotes.dataset.confirmClear = '1';
      els.btnClearNotes.textContent = 'Confirm Clear?';
      clearTimeout(clearNotesConfirmTimer);
      clearNotesConfirmTimer = setTimeout(() => {
        delete els.btnClearNotes.dataset.confirmClear;
        els.btnClearNotes.textContent = 'Clear';
      }, 4000);
      return;
    }
    clearTimeout(clearNotesConfirmTimer);
    delete els.btnClearNotes.dataset.confirmClear;
    els.btnClearNotes.textContent = 'Clear';

    const snapshot = {
      notes: state.notes.map((n) => ({ ...n })),
      placeholderValues: { ...(state.placeholderValues || {}) },
      signOff: state.signOff ? { ...state.signOff } : null
    };
    state.notes = [];
    state.placeholderValues = {};
    state.signOff = null;
    state.editingNoteId = '';
    closeCommentPopover();
    await saveNotesToBackend();
    showToast(`Cleared ${snapshot.notes.length} comment(s)`, false, {
      actionLabel: 'Undo',
      durationMs: 8000,
      onAction: async () => {
        state.notes = snapshot.notes;
        state.placeholderValues = snapshot.placeholderValues;
        state.signOff = snapshot.signOff;
        await saveNotesToBackend();
        showToast('Restored cleared comments & answers');
      }
    });
  });

  els.btnSignoff.addEventListener('click', () => {
    els.signoffMeta.textContent = `${state.workspaceRoot || state.doc} · ${state.audit ? `v${state.audit.semver}` : 'Stage 0'}`;
    els.soNotes.value = state.signOff?.notes || '';
    if (state.signOff?.reviewer) els.soReviewer.value = state.signOff.reviewer;
    const savedStatus = state.signOff?.status || 'APPROVED_ADVANCE_STAGE';
    const matchingRadio = document.querySelector(`input[name="so_status"][value="${CSS.escape(savedStatus)}"]`);
    if (matchingRadio) matchingRadio.checked = true;
    els.signoffBg.classList.remove('hidden');
    els.soNotes.focus();
  });

  els.soCancel.addEventListener('click', () => {
    els.signoffBg.classList.add('hidden');
    els.btnSignoff.focus();
  });

  els.signoffBg.addEventListener('click', (e) => {
    if (e.target === els.signoffBg) {
      els.signoffBg.classList.add('hidden');
      els.btnSignoff.focus();
    }
  });

  els.soSubmit.addEventListener('click', async () => {
    const statusEl = document.querySelector('input[name="so_status"]:checked');
    state.signOff = {
      status: statusEl ? statusEl.value : 'APPROVED_WITH_NOTES',
      reviewer: els.soReviewer.value.trim() || 'Owner',
      notes: els.soNotes.value.trim(),
      updatedAt: new Date().toISOString()
    };
    els.signoffBg.classList.add('hidden');
    await saveNotesToBackend();
    openSendDrawer({
      text: compileStructuredPrompt(),
      label: `Stage-Gate Sign-Off (${state.signOff.status}) — review & confirm send`,
      dispatchedIds: { noteIds: getOpenNoteIds(), quoteIds: getOpenQuoteIds() }
    });
  });

  function openDonateModal() {
    if (!els.donateBg) return;
    hideSelectionBar();
    closeCommentPopover();
    setPickMode(false);
    els.donateBg.classList.remove('hidden');
    els.linkDonatePrimary?.focus();
  }

  function closeDonateModal({ restoreFocus = false } = {}) {
    if (!els.donateBg) return;
    els.donateBg.classList.add('hidden');
    if (restoreFocus) els.btnDonate?.focus();
  }

  els.btnDonate?.addEventListener('click', openDonateModal);
  els.btnCloseDonate?.addEventListener('click', () => closeDonateModal({ restoreFocus: true }));
  els.btnCopyDonate?.addEventListener('click', () => {
    copyTextWithFallback('https://pastarafian.org/#donate', 'Copied https://pastarafian.org/#donate to clipboard');
  });
  els.donateBg?.addEventListener('click', (e) => {
    if (e.target === els.donateBg) {
      closeDonateModal({ restoreFocus: true });
    }
  });

  async function waitForPortalGateway(maxAttempts = 6) {
    for (let i = 0; i < maxAttempts; i += 1) {
      try {
        const res = await fetch('/api/sessions', { method: 'GET' });
        if (res.ok) return true;
      } catch {
        // gateway restarting
      }
      await new Promise((r) => setTimeout(r, 900));
    }
    return false;
  }

  async function handleRestartServer() {
    if (state.restartingServer) return;
    state.restartingServer = true;
    if (els.btnRestartServer) {
      els.btnRestartServer.disabled = true;
      els.btnRestartServer.textContent = 'Restarting...';
    }
    setLamp('idle');
    setBanner('Restarting Briskli 2.0 loopback server...');

    try {
      const targetRoot = state.workspaceUri || state.workspaceRoot || getRememberedWorkspaceRoot();
      const payload = {
        workspaceUri: targetRoot,
        port: state.port,
        doc: state.doc,
        conversationId: effectiveConvId()
      };

      let res;
      try {
        res = await apiPost('/api/restart-server', payload);
      } catch (err) {
        if (err && /failed to fetch|networkerror|load failed/i.test(String(err.message || err))) {
          const back = await waitForPortalGateway(6);
          if (!back) {
            throw new Error('Briskli Portal gateway unreachable. Check that the Briskli sidecar is enabled.');
          }
          res = await apiPost('/api/restart-server', payload);
        } else {
          throw err;
        }
      }

      if (res.port) state.port = String(res.port);
      state.pin = res.pin ? String(res.pin) : '';
      if (res.docOrigin) state.docOrigin = String(res.docOrigin);
      if (res.workspaceRoot) {
        state.workspaceRoot = res.workspaceRoot;
        rememberLastWorkspaceRoot(state.workspaceRoot);
      }
      const nextDoc = res.doc || state.doc;
      state.loading = false;
      await loadDocument(nextDoc, state.hash, true);
      runBackendAudit();
      showToast(`Server restarted on 127.0.0.1:${state.port}`);
    } catch (err) {
      setLamp('err');
      setBanner(`Server restart failed: ${err.message}`, true);
      showToast(`Restart failed: ${err.message}`, true);
    } finally {
      state.restartingServer = false;
      if (els.btnRestartServer) {
        els.btnRestartServer.disabled = false;
        els.btnRestartServer.textContent = 'Restart Server';
      }
    }
  }

  els.btnReload.addEventListener('click', () => {
    loadDocument(state.doc, state.hash, true);
    runBackendAudit();
  });

  els.btnRestartServer?.addEventListener('click', () => {
    handleRestartServer();
  });

  els.btnSource.addEventListener('click', () => {
    if (state.fileUri && window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: state.fileUri });
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      handleGlobalEscape();
    }
  });

  els.auditPill?.setAttribute('role', 'button');
  els.auditPill?.setAttribute('tabindex', '0');
  els.auditPill?.setAttribute('aria-haspopup', 'region');
  els.auditPill?.setAttribute('aria-controls', 'audit-findings-drawer');
  els.auditPill?.setAttribute('aria-expanded', 'false');
  els.auditPill?.classList.add('meta-pill-btn');

  const toggleAuditDrawer = () => {
    state.auditDrawerOpen = !state.auditDrawerOpen;
    renderAuditDrawer();
  };
  els.auditPill?.addEventListener('click', toggleAuditDrawer);
  els.auditPill?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleAuditDrawer();
    }
  });

  const toggleStepperPopover = () => {
    state.stepperOpen = !state.stepperOpen;
    renderStepperPopover();
  };
  els.nodePill?.addEventListener('click', toggleStepperPopover);
  els.nodePill?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleStepperPopover();
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (state.stepperOpen && !e.target.closest('#node-stepper-popover') && !e.target.closest('#node-pill')) {
      state.stepperOpen = false;
      renderStepperPopover();
    }
    if (els.imageMenuDropdown && !els.imageMenuDropdown.classList.contains('hidden')) {
      if (!e.target.closest('.menu-dropdown-wrap')) {
        closeImageMenu();
      }
    }
    const closedMenu = document.getElementById('closed-tabs-menu');
    if (closedMenu && !closedMenu.classList.contains('hidden')) {
      if (!e.target.closest('.closed-tabs-wrap')) {
        closedMenu.classList.add('hidden');
        document.getElementById('btn-reopen-tabs')?.setAttribute('aria-expanded', 'false');
      }
    }
    if (els.commentPopover.classList.contains('hidden')) return;
    if (state.popoverEditing) return;
    if (
      e.target.closest('#comment-popover') ||
      e.target.closest('.marker-badge') ||
      e.target.closest('.note-card')
    ) {
      return;
    }
    closeCommentPopover();
  });

  // Global Smart Ctrl+V: image -> Studio Layer 0 + comment focus; text (outside inputs) -> Comment Drawer
  window.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const imgItem = Array.from(cd.items || []).find((it) => it.type && it.type.startsWith('image/'));
    if (imgItem && studio) {
      const file = imgItem.getAsFile();
      if (!file) return;
      e.preventDefault();
      const rd = new FileReader();
      rd.onload = async () => {
        if (typeof rd.result === 'string') {
          await studio.loadExternalImage(rd.result, {
            sourceType: 'paste',
            title: file.name || 'Pasted Image',
            focusComment: true
          });
        }
      };
      rd.readAsDataURL(file);
      return;
    }
    const activeEl = document.activeElement;
    const isTypingTarget =
      activeEl &&
      (activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'INPUT' ||
        activeEl.isContentEditable);
    if (!isTypingTarget && !studio?.isOpen?.()) {
      const pastedText = cd.getData('text/plain');
      if (pastedText && pastedText.trim()) {
        e.preventDefault();
        openQuoteDrawer();
        els.commentInput.value = pastedText.trim();
        autoResizeTextarea(els.commentInput);
        els.commentInput.focus();
      }
    }
  });

  window.addEventListener('resize', () => {
    renderMarkerBadges(state.markerPositions);
    postToFrame({ type: 'BRISKLI_QUERY_SELECTION' });
  });

  window.addEventListener('mouseup', () => {
    postToFrame({ type: 'BRISKLI_QUERY_SELECTION' });
  });

  // Two-way iframe bridge messages
  window.addEventListener('message', (event) => {
    if (event.source !== els.frame.contentWindow || !event.data || typeof event.data !== 'object') {
      return;
    }
    if (isBrowserPortal && state.docOrigin && event.origin !== state.docOrigin) {
      return;
    }
    const msg = event.data;
    if (msg.type === 'BRISKLI_NAV') {
      const { doc, hash } = resolveRelativeDoc(state.doc, msg.href);
      if (doc === state.doc && hash) {
        state.hash = hash;
        postToFrame({ type: 'BRISKLI_SCROLL_HASH', hash });
      } else if (doc) {
        loadDocument(doc, hash);
      }
    } else if (msg.type === 'BRISKLI_DOC_READY') {
      if (Array.isArray(msg.placeholders)) {
        state.placeholders = msg.placeholders;
        renderNotesPanel();
      }
      if (Array.isArray(msg.outline)) {
        state.docOutline = msg.outline;
        if (state.stepperOpen) renderStepperPopover();
      }
      if (typeof msg.scrollX === 'number' || typeof msg.scrollY === 'number') {
        state.frameViewport = {
          scrollX: msg.scrollX || 0,
          scrollY: msg.scrollY || 0,
          innerWidth: msg.innerWidth || 0,
          innerHeight: msg.innerHeight || 0
        };
      }
      syncCommentsToIframe();
      if (state.pickMode) {
        postToFrame({ type: 'BRISKLI_SET_PICK_MODE', enabled: true });
      }
      if (state.pendingJump && (!state.pendingJump.targetDoc || state.pendingJump.targetDoc === state.doc)) {
        const pending = state.pendingJump;
        state.pendingJump = null;
        dispatchPendingJumpToFrame(pending);
      }
    } else if (msg.type === 'BRISKLI_SCROLL') {
      if (typeof msg.scrollX === 'number' || typeof msg.scrollY === 'number') {
        state.frameViewport = {
          scrollX: msg.scrollX || 0,
          scrollY: msg.scrollY || 0,
          innerWidth: msg.innerWidth || 0,
          innerHeight: msg.innerHeight || 0
        };
      }
      if (state.selectionSource !== 'block') {
        hideSelectionBar();
      }
    } else if (msg.type === 'BRISKLI_SELECTION_RECT') {
      if (typeof msg.scrollX === 'number' || typeof msg.scrollY === 'number') {
        state.frameViewport = {
          scrollX: msg.scrollX || 0,
          scrollY: msg.scrollY || 0,
          innerWidth: msg.innerWidth || 0,
          innerHeight: msg.innerHeight || 0
        };
      }
      if (state.selection && els.drawer.classList.contains('hidden')) {
        if (msg.rect) {
          positionSelectionBar(msg.rect);
        } else {
          hideSelectionBar();
        }
      }
    } else if (msg.type === 'BRISKLI_ESCAPE') {
      handleGlobalEscape();
    } else if (msg.type === 'BRISKLI_IFRAME_POINTERDOWN') {
      if (!els.commentPopover.classList.contains('hidden') && !state.popoverEditing) {
        closeCommentPopover();
      }
      if (!state.pickMode && els.drawer.classList.contains('hidden') && state.selectionSource === 'block') {
        hideSelectionBar();
        clearCurrentAnchorState();
      }
    } else if (msg.type === 'BRISKLI_MARKER_POSITIONS') {
      renderMarkerBadges(msg.positions);
    } else if (msg.type === 'BRISKLI_BLOCK_PICKED') {
      state.selection = typeof msg.text === 'string' && msg.text ? msg.text : (typeof msg.preview === 'string' ? msg.preview : '');
      state.selectionSource = 'block';
      state.selectionSection = typeof msg.section === 'string' ? msg.section : '';
      state.selectionSelector = typeof msg.selector === 'string' ? msg.selector : '';
      state.selectionOffset = -1;
      state.selectionBodyOffset = -1;
      latchCurrentSelection();
      if (!els.drawer.classList.contains('hidden')) {
        setPickMode(false);
        updateSelectionPreview();
        els.commentInput.focus();
      } else if (state.selection && msg.rect) {
        positionSelectionBar(msg.rect);
      }
    } else if (msg.type === 'BRISKLI_SELECTION') {
      const nextText = typeof msg.text === 'string' ? msg.text : '';
      if (!nextText && Date.now() < state.selectionGuardUntil) {
        return;
      }
      if (!nextText && !els.drawer.classList.contains('hidden') && state.selection) {
        // Keep existing draft selection while user is typing in the drawer
        return;
      }
      if (!nextText && state.selectionSource === 'block') {
        return;
      }
      state.selection = nextText;
      state.selectionSource = nextText ? 'text' : '';
      state.selectionSection = typeof msg.section === 'string' ? msg.section : '';
      state.selectionSelector = typeof msg.selector === 'string' ? msg.selector : '';
      state.selectionOffset = typeof msg.textOffset === 'number' ? msg.textOffset : -1;
      state.selectionBodyOffset = typeof msg.bodyTextOffset === 'number' ? msg.bodyTextOffset : -1;
      if (nextText) {
        latchCurrentSelection();
        postToFrame({ type: 'BRISKLI_CLEAR_PICKED_BLOCK' });
      }
      if (!els.drawer.classList.contains('hidden')) {
        updateSelectionPreview();
      } else if (state.selection && msg.rect) {
        positionSelectionBar(msg.rect);
      } else {
        hideSelectionBar();
      }
    }
  });

  async function boot() {
    if (!isBrowserPortal && window.sidecar?.onWorkspaceChange) {
      window.sidecar.onWorkspaceChange((uris) => {
        const nextUri = Array.isArray(uris) && uris.length > 0 ? uris[0] : '';
        if (nextUri && nextUri !== state.workspaceUri && !initParams.get('port')) {
          state.workspaceUri = nextUri;
          state.doc = initParams.get('doc') || '';
          loadDocument(state.doc, '');
        }
      });
    }
    if (!isBrowserPortal && !state.workspaceUri && window.sidecar?.getWorkspaceUris) {
      try {
        const uris = await Promise.race([
          window.sidecar.getWorkspaceUris(),
          new Promise((resolve) => setTimeout(() => resolve([]), 350))
        ]);
        if (Array.isArray(uris) && uris.length > 0) {
          state.workspaceUri = uris[0];
        }
      } catch {
        // ignore
      }
    }
    loadDocument(state.doc, state.hash);
  }

  boot();
})();
