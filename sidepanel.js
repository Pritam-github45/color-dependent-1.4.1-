/**
 * sidepanel.js
 * Drives the WAVE-style side panel: triggers scans/crawls, renders the
 * report, syncs hover/click state with the on-page overlay, and exports.
 */
(function () {
  const state = {
    mode: 'current',            // 'current' | 'site'
    activeTab: 'errors',        // errors | warnings | passed | structure | details
    findings: [],                // flattened, each has pageUrl/pageTitle
    pages: {},                   // url -> { title, summary, findings, screenshot }
    siteUrl: '',
    tabId: null,
    tabUrl: '',
    search: '',
    pageFilter: '',
    overlaysEnabled: true,
    crawlRunning: false,
    navigating: false,
    currentActiveTabUrl: ''
  };

  const el = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------------------------- Tab helpers ---------------------------- */

  function getActiveTab() {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs[0]));
    });
  }

  function sendToTab(tabId, message) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) { resolve(null); return; }
        resolve(response);
      });
    });
  }

  /* ---------------------------- Scan: current page ---------------------------- */

  async function scanCurrentPage() {
    const tab = await getActiveTab();
    if (!tab) return;
    state.tabId = tab.id;
    state.tabUrl = tab.url;
    setScanning(true);
    const response = await sendToTab(tab.id, { type: 'WCAG141_SCAN_PAGE' });
    setScanning(false);
    if (!response) {
      alert('Could not scan this page. Some pages (chrome:// URLs, the Chrome Web Store, etc.) cannot be scanned.');
      return;
    }
    state.pages = { [tab.url]: { title: response.title, summary: response.summary, findings: response.findings } };
    rebuildFlatFindings();
    render();
  }

  /* ---------------------------- Scan: entire site ---------------------------- */

  function readCrawlOptions() {
    return {
      maxDepth: parseInt(el('maxDepth').value, 10) || 2,
      maxPages: parseInt(el('maxPages').value, 10) || 50,
      includePatterns: el('includePatterns').value.split(',').map(s => s.trim()).filter(Boolean),
      excludePatterns: el('excludePatterns').value.split(',').map(s => s.trim()).filter(Boolean)
    };
  }

  async function startCrawl() {
    const tab = await getActiveTab();
    if (!tab || !/^https?:/.test(tab.url)) {
      alert('Please navigate to the website you want to crawl, then start the scan.');
      return;
    }
    state.siteUrl = tab.url;
    state.crawlRunning = true;
    state.pages = {};
    state.findings = [];
    el('scanBtn').classList.add('hidden');
    el('stopBtn').classList.remove('hidden');
    el('crawlProgress').classList.remove('hidden');
    el('summaryPages').classList.remove('hidden');

    const options = { startUrl: tab.url, ...readCrawlOptions() };
    chrome.runtime.sendMessage({ type: 'WCAG141_START_CRAWL', options }, (resp) => {
      if (resp && resp.error) {
        alert(resp.error);
        state.crawlRunning = false;
        el('scanBtn').classList.remove('hidden');
        el('stopBtn').classList.add('hidden');
      }
    });
  }

  function stopCrawl() {
    chrome.runtime.sendMessage({ type: 'WCAG141_STOP_CRAWL' });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'WCAG141_CRAWL_PROGRESS') {
      updateCrawlProgress(msg.progress);
    } else if (msg.type === 'WCAG141_CRAWL_COMPLETE') {
      finishCrawl(msg.result);
    } else if (msg.type === 'WCAG141_CRAWL_ERROR') {
      alert('Crawl error: ' + msg.error);
      resetCrawlUI();
    } else if (msg.type === 'WCAG141_BADGE_HOVER') {
      highlightCardByFinding(msg.findingId, false);
    } else if (msg.type === 'WCAG141_BADGE_CLICK') {
      highlightCardByFinding(msg.findingId, true);
    } else if (msg.type === 'WCAG141_PAGE_RESULTS' && state.mode === 'current') {
      state.pages[msg.url] = { title: msg.title, summary: msg.summary, findings: msg.findings };
      rebuildFlatFindings();
      render();
    }
  });

  function updateCrawlProgress(progress) {
    const pct = progress.total ? Math.min(100, Math.round((progress.scanned / progress.total) * 100)) : 0;
    el('progressFill').style.width = pct + '%';
    el('progressText').textContent = `Pages Scanned: ${progress.scanned}/${progress.total}`;
    el('progressUrl').textContent = progress.currentUrl || '—';

    if (progress.pageResult) {
      state.pages[progress.pageResult.url] = progress.pageResult;
      rebuildFlatFindings();
      render();
    }
  }

  function finishCrawl(result) {
    state.crawlRunning = false;
    Object.values(result.pages).forEach(p => { state.pages[p.url] = p; });
    rebuildFlatFindings();
    resetCrawlUI();
    render();
  }

  function resetCrawlUI() {
    el('scanBtn').classList.remove('hidden');
    el('stopBtn').classList.add('hidden');
    el('rescanBtn').classList.remove('hidden');
  }

  /* ---------------------------- Data shaping ---------------------------- */

  function rebuildFlatFindings() {
    const flat = [];
    Object.entries(state.pages).forEach(([url, page]) => {
      (page.findings || []).forEach(f => flat.push({ ...f, pageUrl: url, pageTitle: page.title }));
    });
    state.findings = flat;
    populatePageFilter();
  }

  function populatePageFilter() {
    const select = el('pageFilter');
    const urls = Object.keys(state.pages);
    if (urls.length <= 1) { select.classList.add('hidden'); return; }
    select.classList.remove('hidden');
    const current = select.value;
    select.innerHTML = '<option value="">All pages</option>' +
      urls.map(u => `<option value="${u}">${(state.pages[u].title || u).slice(0, 60)}</option>`).join('');
    select.value = urls.includes(current) ? current : '';
  }

  function aggregateSummary() {
    const totals = { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0 };
    Object.values(state.pages).forEach(p => {
      totals.FAIL += p.summary?.FAIL || 0;
      totals.WARNING += p.summary?.WARNING || 0;
      totals.PASS += p.summary?.PASS || 0;
      totals.INFO += p.summary?.INFO || 0;
    });
    const scored = totals.FAIL + totals.WARNING + totals.PASS;
    const complianceScore = scored === 0 ? 100 : Math.round((totals.PASS / scored) * 100);
    return { ...totals, complianceScore };
  }

  /* ---------------------------- Filtering ---------------------------- */

  const TAB_SEVERITY = { errors: ['FAIL'], warnings: ['WARNING'], passed: ['PASS'], details: ['FAIL', 'WARNING', 'PASS', 'INFO'] };

  function getFilteredFindings() {
    let list = state.findings;
    if (state.activeTab !== 'structure' && state.activeTab !== 'details') {
      list = list.filter(f => TAB_SEVERITY[state.activeTab].includes(f.severity));
    } else if (state.activeTab === 'details') {
      // all severities
    }
    if (state.pageFilter) list = list.filter(f => f.pageUrl === state.pageFilter);
    if (state.search) {
      const q = state.search.toLowerCase();
      list = list.filter(f =>
        (f.category || '').toLowerCase().includes(q) ||
        (f.pageUrl || '').toLowerCase().includes(q) ||
        (f.description || '').toLowerCase().includes(q)
      );
    }
    return list;
  }

  /* ---------------------------- Rendering ---------------------------- */

  function setScanning(isScanning) {
    el('scanBtn').textContent = isScanning ? 'Scanning…' : 'Start Scan';
    el('scanBtn').disabled = isScanning;
  }

  function render() {
    const hasData = state.findings.length > 0 || Object.keys(state.pages).length > 0;
    el('emptyState').classList.toggle('hidden', hasData);
    el('summary').classList.toggle('hidden', !hasData);
    el('reportTabs').classList.toggle('hidden', !hasData);
    el('filters').classList.toggle('hidden', !hasData);
    el('findingsList').classList.toggle('hidden', !hasData);
    el('exportBar').classList.toggle('hidden', !hasData);
    if (!hasData) return;

    const stats = aggregateSummary();
    el('countFail').textContent = stats.FAIL;
    el('countWarning').textContent = stats.WARNING;
    el('countPass').textContent = stats.PASS;
    el('countInfo').textContent = stats.INFO;
    el('scoreValue').textContent = stats.complianceScore;
    el('scoreCircle').style.setProperty('--score', stats.complianceScore);

    const pageCount = Object.keys(state.pages).length;
    if (pageCount > 1) {
      el('summaryPages').classList.remove('hidden');
      el('pagesScannedCount').textContent = pageCount;
      el('totalFindingsCount').textContent = state.findings.length;
    }

    renderFindingsList();
    pushOverlayUpdate();
  }

  function renderFindingsList() {
    const container = el('findingsList');
    container.innerHTML = '';
    const template = el('findingTemplate');

    if (state.activeTab === 'structure') {
      renderPageStructure(container);
      return;
    }

    const list = getFilteredFindings();
    if (!list.length) {
      container.innerHTML = '<p class="empty-inline">No findings in this category.</p>';
      return;
    }

    list.forEach(f => {
      const node = template.content.cloneNode(true);
      const card = node.querySelector('.finding-card');
      card.dataset.severity = f.severity;
      card.dataset.findingId = f.id;
      card.dataset.pageUrl = f.pageUrl;

      node.querySelector('.finding-severity').textContent = f.severity;
      node.querySelector('.finding-guideline').textContent = 'WCAG ' + f.guideline;
      node.querySelector('.finding-category').textContent = f.category;
      node.querySelector('.finding-description').textContent = f.description;
      node.querySelector('.finding-elementType').textContent = f.elementType + (f.elementId ? `#${f.elementId}` : '');
      node.querySelector('.finding-selector').textContent = f.selector;
      node.querySelector('.finding-recommendation').textContent = f.recommendation;
      node.querySelector('.finding-xpath code').textContent = f.xpath;
      node.querySelector('.finding-id code').textContent = f.id;

      if (Object.keys(state.pages).length > 1) {
        const pageRow = node.querySelector('.finding-page');
        pageRow.classList.remove('hidden');
        const urlSpan = node.querySelector('.finding-url');
        urlSpan.textContent = f.pageUrl;
        if (normalizeUrl(f.pageUrl) !== normalizeUrl(state.currentActiveTabUrl)) {
          const hint = document.createElement('span');
          hint.className = 'finding-page-hint';
          hint.textContent = ' ↗ click to open this page';
          urlSpan.after(hint);
        }
      }

      card.addEventListener('mouseenter', () => highlightOnPage(f, false));
      card.addEventListener('click', () => highlightOnPage(f, true));
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') highlightOnPage(f, true); });

      container.appendChild(node);
    });
  }

  function renderPageStructure(container) {
    const urls = Object.keys(state.pages);
    if (!urls.length) { container.innerHTML = '<p class="empty-inline">No pages scanned yet.</p>'; return; }
    urls.forEach(url => {
      const page = state.pages[url];
      const div = document.createElement('div');
      div.className = 'finding-card';

      if (page.skipped) {
        div.dataset.severity = 'INFO';
        div.innerHTML = `
          <div class="finding-header"><span class="finding-severity">SKIPPED</span><span class="finding-category">${page.title || url}</span></div>
          <div class="finding-meta"><div>${url}</div></div>
          <p class="finding-description">${page.error || 'Skipped: outside the target website.'}</p>`;
        container.appendChild(div);
        return;
      }
      if (page.error) {
        div.dataset.severity = 'WARNING';
        div.innerHTML = `
          <div class="finding-header"><span class="finding-severity">ERROR</span><span class="finding-category">${page.title || url}</span></div>
          <div class="finding-meta"><div>${url}</div></div>
          <p class="finding-description">${page.error}</p>`;
        container.appendChild(div);
        return;
      }

      const byCategory = {};
      (page.findings || []).forEach(f => {
        byCategory[f.category] = byCategory[f.category] || { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0 };
        byCategory[f.category][f.severity]++;
      });
      div.dataset.severity = (page.summary.FAIL > 0) ? 'FAIL' : (page.summary.WARNING > 0 ? 'WARNING' : 'PASS');
      div.innerHTML = `
        <div class="finding-header"><span class="finding-category">${page.title || url}</span></div>
        <div class="finding-meta"><div>${url}</div></div>
        <div class="finding-meta">
          ${Object.entries(byCategory).map(([cat, counts]) =>
            `<div><b>${cat}:</b> ${counts.FAIL} fail · ${counts.WARNING} warn · ${counts.PASS} pass</div>`
          ).join('')}
        </div>`;
      container.appendChild(div);
    });
  }

  /* ---------------------------- Bidirectional highlighting ---------------------------- */

  async function highlightOnPage(finding, focus) {
    // Style the row immediately (no scroll — the user's cursor is already
    // on it).
    setCardHovered(finding.id);

    const tab = await getActiveTab();
    if (!tab) return;

    // Current-page mode, on the exact tab/page load that was scanned: the
    // finding's ID is valid because that scan populated *this* page's live
    // element registry directly. This is the fast, exact path.
    if (state.mode === 'current' && normalizeUrl(tab.url) === normalizeUrl(finding.pageUrl)) {
      await sendToTab(tab.id, { type: focus ? 'WCAG141_FOCUS' : 'WCAG141_HIGHLIGHT', findingId: finding.id });
      return;
    }

    // Site-crawl findings (or any other mismatch): the finding's ID belongs
    // to a scan that ran in a different page load (the crawler's now-closed
    // working tab), so IDs never resolve on this tab — not on the first
    // click, and not on any click after it. Always re-locate the element by
    // CSS selector (falling back to XPath) instead. This runs on *every*
    // hover/click for these findings, so highlighting keeps working no
    // matter how many rows on the same page you click through.
    const sameTabUrl = normalizeUrl(tab.url) === normalizeUrl(finding.pageUrl);

    if (!sameTabUrl) {
      // Only redirect the tab on an explicit click — never on hover, since
      // navigating just because the cursor passed over a row would be
      // disruptive.
      if (!focus) return;
      if (state.navigating) return;
      state.navigating = true;
      showStatus(`Opening ${finding.pageUrl} …`);
      try {
        const loaded = await navigateTabTo(tab.id, finding.pageUrl);
        if (!loaded) {
          showStatus(`Could not open ${finding.pageUrl}.`, true);
          return;
        }
        state.currentActiveTabUrl = finding.pageUrl;
      } finally {
        state.navigating = false;
      }
    }

    const result = await sendToTab(tab.id, {
      type: 'WCAG141_HIGHLIGHT_SELECTOR',
      selector: finding.selector,
      xpath: finding.xpath,
      focus: !!focus
    });
    if (focus) {
      if (!result || !result.ok) {
        showStatus('The element could not be located on the page (its position or content may have changed since the scan).', true);
      } else {
        clearStatus();
      }
    }
  }

  function navigateTabTo(tabId, url) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(false);
      }, 15000);

      function listener(updatedTabId, info) {
        if (updatedTabId !== tabId || info.status !== 'complete') return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        // Give content scripts a moment to finish registering before we
        // message them.
        setTimeout(() => resolve(true), 500);
      }
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.update(tabId, { url });
    });
  }

  function normalizeUrl(u) {
    if (!u) return '';
    try {
      const x = new URL(u);
      x.hash = '';
      return x.href.replace(/\/+$/, '');
    } catch (e) { return u; }
  }

  function showStatus(msg, isError) {
    const bar = el('navStatusBar');
    if (!bar) return;
    bar.textContent = msg;
    bar.classList.toggle('nav-status-error', !!isError);
    bar.classList.remove('hidden');
    if (isError) setTimeout(clearStatus, 4000);
  }

  function clearStatus() {
    const bar = el('navStatusBar');
    if (bar) bar.classList.add('hidden');
  }

  function refreshActiveTabUrl() {
    getActiveTab().then((tab) => {
      if (!tab) return;
      const changed = state.currentActiveTabUrl !== tab.url;
      state.currentActiveTabUrl = tab.url;
      if (changed && Object.keys(state.pages).length > 1) renderFindingsList();
    });
  }

  // Marks a card as "hovered" for styling only — never scrolls. Used when the
  // hover originates from the sidebar itself (the user's cursor is already
  // on the card, so moving it would just chase the mouse and cause the list
  // to scroll continuously toward whichever edge the cursor is nearer to).
  function setCardHovered(findingId) {
    $$('.finding-card').forEach(c => c.classList.remove('hovered'));
    const card = document.querySelector(`.finding-card[data-finding-id="${CSS.escape(findingId)}"]`);
    if (card) card.classList.add('hovered');
    return card;
  }

  function isFullyVisible(el, container) {
    const elRect = el.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    return elRect.top >= cRect.top && elRect.bottom <= cRect.bottom;
  }

  // Marks a card as hovered AND scrolls it into view. Only used when the
  // hover/click originates from OUTSIDE the sidebar (an on-page badge), and
  // only scrolls if the card isn't already fully visible, so it can't
  // re-trigger its own scroll loop.
  function highlightCard(findingId) {
    const card = setCardHovered(findingId);
    if (!card) return;
    const container = el('findingsList');
    if (!isFullyVisible(card, container)) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function highlightCardByFinding(findingId, expand) {
    const finding = state.findings.find(f => f.id === findingId);
    if (!finding) return;
    // Switch to the tab that contains this severity if needed.
    const tabKey = Object.keys(TAB_SEVERITY).find(k => k !== 'details' && TAB_SEVERITY[k].includes(finding.severity));
    if (tabKey && state.activeTab !== tabKey && state.activeTab !== 'details') {
      setActiveTab(tabKey);
    }
    highlightCard(findingId);
    if (expand) {
      const card = document.querySelector(`.finding-card[data-finding-id="${CSS.escape(findingId)}"]`);
      const details = card?.querySelector('.finding-details');
      if (details) details.open = true;
    }
  }

  async function pushOverlayUpdate() {
    if (state.mode !== 'current') return;
    const tab = await getActiveTab();
    if (!tab) return;
    sendToTab(tab.id, { type: 'WCAG141_TOGGLE_OVERLAYS', enabled: state.overlaysEnabled });
  }

  /* ---------------------------- UI wiring ---------------------------- */

  function setActiveTab(tabName) {
    state.activeTab = tabName;
    $$('.report-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
    renderFindingsList();
  }

  function setMode(mode) {
    state.mode = mode;
    el('modeCurrentBtn').classList.toggle('active', mode === 'current');
    el('modeCurrentBtn').setAttribute('aria-selected', mode === 'current');
    el('modeSiteBtn').classList.toggle('active', mode === 'site');
    el('modeSiteBtn').setAttribute('aria-selected', mode === 'site');
    el('crawlSettings').classList.toggle('hidden', mode !== 'site');
  }

  function buildReportForExport() {
    return {
      siteUrl: state.mode === 'site' ? state.siteUrl : state.tabUrl,
      auditDate: new Date().toISOString(),
      pages: Object.entries(state.pages).map(([url, p]) => ({
        url,
        title: p.title,
        summary: p.summary,
        findings: p.findings,
        screenshot: p.screenshot || null
      }))
    };
  }

  async function captureScreenshotsForExport(report, formatNeedsShots) {
    if (!formatNeedsShots || state.mode !== 'current') return report;
    const tab = await getActiveTab();
    if (!tab) return report;
    const page = report.pages[0];
    if (!page) return report;
    const targets = page.findings.filter(f => f.severity === 'FAIL' || f.severity === 'WARNING').slice(0, 15);
    for (const f of targets) {
      try {
        await sendToTab(tab.id, { type: 'WCAG141_HIGHLIGHT', findingId: f.id });
        await new Promise(r => setTimeout(r, 350));
        const rectResp = await sendToTab(tab.id, { type: 'WCAG141_GET_RECT', findingId: f.id });
        if (!rectResp || !rectResp.ok) continue;
        const shot = await new Promise(resolve => {
          chrome.runtime.sendMessage({ type: 'WCAG141_CAPTURE_SCREENSHOT', windowId: tab.windowId }, resolve);
        });
        if (shot && shot.ok) {
          f.screenshot = await cropScreenshot(shot.dataUrl, rectResp.rect, rectResp.devicePixelRatio);
        }
      } catch (e) { /* best-effort */ }
    }
    return report;
  }

  function cropScreenshot(dataUrl, rect, dpr) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const w = Math.max(1, rect.width * dpr);
        const h = Math.max(1, rect.height * dpr);
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, rect.x * dpr, rect.y * dpr, w, h, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function handleExport(format) {
    let report = buildReportForExport();
    if (format === 'pdf' || format === 'html') {
      report = await captureScreenshotsForExport(report, true);
    }
    window.WCAG141Exporter.exportReport(format, report);
  }

  function wireEvents() {
    el('modeCurrentBtn').addEventListener('click', () => setMode('current'));
    el('modeSiteBtn').addEventListener('click', () => setMode('site'));

    el('scanBtn').addEventListener('click', () => {
      if (state.mode === 'current') scanCurrentPage();
      else startCrawl();
    });
    el('rescanBtn').addEventListener('click', () => {
      if (state.mode === 'current') scanCurrentPage();
      else startCrawl();
    });
    el('stopBtn').addEventListener('click', stopCrawl);

    $$('.report-tab').forEach(tab => tab.addEventListener('click', () => setActiveTab(tab.dataset.tab)));
    $$('.count-chip').forEach(chip => chip.addEventListener('click', () => {
      const map = { FAIL: 'errors', WARNING: 'warnings', PASS: 'passed', INFO: 'details' };
      setActiveTab(map[chip.dataset.filter]);
    }));

    el('searchFilter').addEventListener('input', (e) => { state.search = e.target.value; renderFindingsList(); });
    el('pageFilter').addEventListener('change', (e) => { state.pageFilter = e.target.value; renderFindingsList(); });
    el('overlayToggle').addEventListener('change', (e) => {
      state.overlaysEnabled = e.target.checked;
      pushOverlayUpdate();
    });

    $$('.export-btn').forEach(btn => btn.addEventListener('click', () => handleExport(btn.dataset.format)));
  }

  wireEvents();
  setMode('current');
  refreshActiveTabUrl();
  chrome.tabs.onActivated.addListener(refreshActiveTabUrl);
  chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'complete') refreshActiveTabUrl(); });
})();
