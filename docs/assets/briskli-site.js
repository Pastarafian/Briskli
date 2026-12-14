(() => {
  const root = document.documentElement;
  const themeSelect = document.getElementById('brk-theme-select');
  const cvdSelect = document.getElementById('brk-cvd-select');
  const tabsWrap = document.getElementById('brk-sim-tabs');
  const drawerSlot = document.getElementById('brk-sim-drawer');
  const logSlot = document.getElementById('brk-sim-logs');
  const deadmanBox = document.getElementById('brk-sim-deadman');
  const deadmanCodeEl = document.getElementById('brk-deadman-code');
  const deadmanInput = document.getElementById('brk-deadman-input');
  const deadmanResumeBtn = document.getElementById('brk-deadman-resume');
  const deadmanCloseBtn = document.getElementById('brk-deadman-close');
  const donateModal = document.getElementById('brk-donate-modal');
  const openDonateBtns = document.querySelectorAll('[data-open-donate]');
  const closeDonateBtn = document.getElementById('brk-donate-close');
  const copyDonateBtn = document.getElementById('brk-donate-copy');
  const donatePrimaryLink = document.getElementById('brk-donate-primary');
  const toastEl = document.getElementById('brk-toast');

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.remove('brk-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('brk-hidden'), 2600);
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch {
      showToast(`Copy link: ${text}`);
    }
  }

  // Theme & CVD switching (zero external calls, 100% client-side)
  themeSelect?.addEventListener('change', () => {
    const val = themeSelect.value || 'obsidian';
    root.setAttribute('data-brk-theme', val);
    root.setAttribute('data-brk-scheme', val === 'slate-light' ? 'light' : 'dark');
  });

  cvdSelect?.addEventListener('change', () => {
    root.setAttribute('data-brk-cvd', cvdSelect.value || 'standard');
  });

  // Interactive 7-Rainbow Pillbar + Shamir Repair + Deadman Switch Simulator
  const tabSlots = [
    { id: 1, color: 'Red', port: 54101, suite: '0x01 AGILE_HYBRID_PQC (X25519MLKEM768)', doc: 'stage0_brief.html', node: '[1/7]', status: 'ACTIVE', repairs: 0, deadman: false },
    { id: 2, color: 'Yellow', port: 54102, suite: '0x02 CNSA2_STRICT_PQC (ML-KEM-1024)', doc: 'architecture_plan.html', node: '[2/7]', status: 'ACTIVE', repairs: 0, deadman: false },
    { id: 3, color: 'Green', port: 54103, suite: '0x01 AGILE_HYBRID_PQC (X25519MLKEM768)', doc: '04_audit_report.html', node: '[3/7]', status: 'IDLE', repairs: 1, deadman: false },
    { id: 4, color: 'Blue', port: 54104, suite: '0x01 AGILE_HYBRID_PQC (X25519MLKEM768)', doc: '05_log_stream_and_magnet_proxy.html', node: '[4/7]', status: 'ACTIVE', repairs: 0, deadman: false },
    { id: 5, color: 'Indigo', port: 54105, suite: '0x02 CNSA2_STRICT_PQC (ML-KEM-1024)', doc: 'dist-hero/hero.html', node: '[5/7]', status: 'IDLE', repairs: 0, deadman: false },
    { id: 6, color: 'Orange', port: 54106, suite: '0x01 AGILE_HYBRID_PQC (X25519MLKEM768)', doc: 'boilerplates/01_planning_architecture_dag.html', node: '[6/7]', status: 'OFF', repairs: 0, deadman: false },
    { id: 7, color: 'Violet', port: 54107, suite: '0x01 AGILE_HYBRID_PQC (X25519MLKEM768)', doc: 'dist-dev/index.html', node: '[7/7]', status: 'IDLE', repairs: 0, deadman: false }
  ];

  let activeTabId = 1;
  let deadmanToken = 'K7M9Q';
  const simLogs = [
    '[200] TAB 1 https://127.0.0.1:54101/stage0_brief.html :: X25519MLKEM768 :: +R READ-ONLY LOCKED',
    '[200] TAB 3 SHA-384 VERIFIED :: magnet:?xt=urn:sha384:4f91e0... :: ETag 304 OK',
    '[423] TAB 3 AUTO_REPAIR :: Unsigned write blocked -> Shamir 3-of-5 GF(2^8) restored canonical node + +R'
  ];

  function nextShortCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 5; i += 1) {
      out += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return out;
  }

  function renderSimulator() {
    if (!tabsWrap || !drawerSlot || !logSlot) return;

    tabsWrap.innerHTML = '';
    for (const tab of tabSlots) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `brk-pill-tab tab-${tab.id}${tab.id === activeTabId ? ' is-active' : ''}`;
      btn.setAttribute('aria-pressed', tab.id === activeTabId ? 'true' : 'false');

      const badge = tab.deadman
        ? `HOLD [${deadmanToken}]`
        : tab.status === 'ACTIVE'
          ? `${tab.node} ACTIVE`
          : tab.status === 'OFF'
            ? `${tab.color} [OFF]`
            : `${tab.node} ${tab.repairs > 0 ? 'REPAIRED' : 'IDLE'}`;
      btn.textContent = `${tab.id}: ${badge}`;
      btn.addEventListener('click', () => {
        activeTabId = tab.id;
        renderSimulator();
      });
      tabsWrap.appendChild(btn);
    }

    const cur = tabSlots.find((t) => t.id === activeTabId) || tabSlots[0];
    const indicatorHtml = cur.deadman
      ? `<span class="brk-tag brk-tag-warn">DEADMAN HOLD [${deadmanToken}]</span>`
      : cur.status === 'ACTIVE'
        ? `<span class="brk-lamp-active">200 ${cur.node} 500ms G/B</span>`
        : cur.status === 'OFF'
          ? `<span class="brk-lamp-error">OFF / IDLE CLOSED</span>`
          : `<span class="brk-tag brk-tag-ok">${cur.repairs > 0 ? 'REPAIRED (3-of-5)' : 'IDLE LOCKED'}</span>`;

    drawerSlot.innerHTML = `
      <div><strong>TAB ${cur.id} (${cur.color} Frame)</strong> &mdash; ${indicatorHtml}</div>
      <div style="margin-top:6px;">Origin: <code>https://127.0.0.1:${cur.port}/${cur.doc}</code></div>
      <div>Crypto Suite: <code>${cur.suite}</code></div>
      <div>Shamir 3-of-5 Repairs: <strong>${cur.repairs}</strong> &middot; Custody: <code>+R / 0o444</code></div>
      <div class="brk-wb-controls">
        <button id="brk-sim-heal" type="button" class="brk-btn">Simulate Tamper &amp; 3-of-5 Auto-Repair</button>
        <button id="brk-sim-hold" type="button" class="brk-btn">Trigger Deadman Switch</button>
      </div>
    `;

    document.getElementById('brk-sim-heal')?.addEventListener('click', () => {
      cur.repairs += 1;
      cur.deadman = false;
      cur.status = 'IDLE';
      simLogs.unshift(`[423->200] TAB ${cur.id} BREACH_ALERT -> Shamir 3-of-5 + Magnet restored ${cur.doc} & re-armed +R`);
      if (simLogs.length > 6) simLogs.length = 6;
      renderSimulator();
      showToast(`Tab ${cur.id}: Shamir 3-of-5 restored ${cur.doc} and re-armed +R lock.`);
    });

    document.getElementById('brk-sim-hold')?.addEventListener('click', () => {
      cur.deadman = true;
      deadmanToken = nextShortCode();
      simLogs.unshift(`[HOLD] TAB ${cur.id} Inactivity Deadman Switch active :: Challenge [${deadmanToken}]`);
      if (simLogs.length > 6) simLogs.length = 6;
      renderSimulator();
    });

    if (deadmanBox && deadmanCodeEl) {
      deadmanBox.classList.toggle('brk-hidden', !cur.deadman);
      deadmanCodeEl.textContent = deadmanToken;
    }

    logSlot.innerHTML = simLogs
      .map((line) => `<div style="padding:3px 0;border-bottom:1px solid rgb(40,48,64);"><code>${line}</code></div>`)
      .join('');
  }

  deadmanResumeBtn?.addEventListener('click', () => {
    const cur = tabSlots.find((t) => t.id === activeTabId);
    if (!cur) return;
    const val = (deadmanInput?.value || '').trim().toUpperCase();
    if (val === `${deadmanToken} YES`) {
      cur.deadman = false;
      cur.status = 'ACTIVE';
      if (deadmanInput) deadmanInput.value = '';
      simLogs.unshift(`[200] TAB ${cur.id} Deadman challenge passed -> Port 127.0.0.1:${cur.port} resumed`);
      renderSimulator();
      showToast(`Tab ${cur.id} unlocked cleanly.`);
    } else {
      deadmanToken = nextShortCode();
      if (deadmanCodeEl) deadmanCodeEl.textContent = deadmanToken;
      simLogs.unshift(`[HOLD] Wrong Deadman challenge -> rotated short code to [${deadmanToken}]`);
      renderSimulator();
      showToast(`Incorrect code — short code rotated to ${deadmanToken}`);
    }
  });

  deadmanCloseBtn?.addEventListener('click', () => {
    const cur = tabSlots.find((t) => t.id === activeTabId);
    if (!cur) return;
    cur.deadman = false;
    cur.status = 'OFF';
    simLogs.unshift(`[CLOSE] TAB ${cur.id} Loopback port 127.0.0.1:${cur.port} closed & +R released`);
    renderSimulator();
    showToast(`Tab ${cur.id} closed on 127.0.0.1.`);
  });

  // Copyable CLI blocks
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-copy-target');
      const el = targetId ? document.getElementById(targetId) : null;
      if (el) copyText(el.textContent.trim(), 'Command copied to clipboard');
    });
  });

  // Donate Modal
  function openDonate() {
    if (!donateModal) return;
    donateModal.classList.remove('brk-hidden');
    donatePrimaryLink?.focus();
  }

  function closeDonate() {
    if (!donateModal) return;
    donateModal.classList.add('brk-hidden');
  }

  openDonateBtns.forEach((btn) => btn.addEventListener('click', openDonate));
  closeDonateBtn?.addEventListener('click', closeDonate);
  copyDonateBtn?.addEventListener('click', () => copyText('https://pastarafian.org/#donate', 'Copied https://pastarafian.org/#donate'));
  donateModal?.addEventListener('click', (e) => {
    if (e.target === donateModal) closeDonate();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && donateModal && !donateModal.classList.contains('brk-hidden')) {
      closeDonate();
    }
  });

  renderSimulator();
})();
