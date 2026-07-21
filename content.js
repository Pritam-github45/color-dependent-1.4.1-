/**
 * content.js
 * Orchestrates scanning, overlay rendering, live re-scans (MutationObserver),
 * and message passing between the page, the side panel, and the background
 * service worker (used during full-site crawls).
 */
(function () {
  if (window.__WCAG141_CONTENT_LOADED__) return;
  window.__WCAG141_CONTENT_LOADED__ = true;

  let lastFindings = [];
  let observer = null;
  let debounceTimer = null;
  let overlaysEnabled = true;

  function resolveElement(selector, xpath) {
    let found = null;
    if (selector) {
      try { found = document.querySelector(selector); } catch (e) { /* invalid selector */ }
    }
    if (!found && xpath) {
      try {
        const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        found = result.singleNodeValue;
      } catch (e) { /* invalid xpath */ }
    }
    return found;
  }

  function stripElementRefs(findings) {
    // findings are already plain-serializable objects (no element refs), but
    // guard against any stray DOM references before sending across contexts.
    return findings.map(f => ({ ...f }));
  }

  function runScan(reason) {
    const findings = window.__WCAG141.scan();
    lastFindings = findings;
    if (overlaysEnabled) window.__WCAG141_OVERLAY.renderOverlays(findings);
    return findings;
  }

  function summarize(findings) {
    const summary = { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0 };
    findings.forEach(f => { summary[f.severity] = (summary[f.severity] || 0) + 1; });
    const scored = summary.FAIL + summary.WARNING + summary.PASS;
    const complianceScore = scored === 0 ? 100 : Math.round((summary.PASS / scored) * 100);
    return { ...summary, total: findings.length, complianceScore };
  }

  function broadcastUpdate(findings, meta) {
    chrome.runtime.sendMessage({
      type: 'WCAG141_PAGE_RESULTS',
      url: window.location.href,
      title: document.title,
      findings: stripElementRefs(findings),
      summary: summarize(findings),
      meta: meta || {}
    }).catch(() => { /* no listener yet (side panel closed) - ignore */ });
  }

  /* ---------------------------- MutationObserver ---------------------------- */

  function setupObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      const relevant = mutations.some(m =>
        m.addedNodes.length || m.removedNodes.length ||
        (m.type === 'attributes' && ['class', 'style', 'aria-selected', 'aria-current', 'required', 'aria-required'].includes(m.attributeName))
      );
      if (!relevant) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const findings = runScan('mutation');
        broadcastUpdate(findings, { incremental: true });
      }, 800);
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'aria-selected', 'aria-current', 'required', 'aria-required']
    });
  }

  /* ---------------------------- Message routing ---------------------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.type) {
      case 'WCAG141_SCAN_PAGE': {
        const findings = runScan('manual');
        setupObserver();
        const payload = { findings: stripElementRefs(findings), summary: summarize(findings), url: window.location.href, title: document.title };
        sendResponse(payload);
        return true;
      }
      case 'WCAG141_CRAWL_SCAN_PAGE': {
        // Used by the background crawler when it navigates a working tab.
        const findings = runScan('crawl');
        const links = window.__WCAG141.getInternalLinks();
        sendResponse({
          findings: stripElementRefs(findings),
          summary: summarize(findings),
          links,
          url: window.location.href,
          title: document.title
        });
        return true;
      }
      case 'WCAG141_HIGHLIGHT': {
        const ok = window.__WCAG141_OVERLAY.highlightAndScroll(msg.findingId);
        sendResponse({ ok });
        return true;
      }
      case 'WCAG141_FOCUS': {
        const ok = window.__WCAG141_OVERLAY.focusElement(msg.findingId);
        sendResponse({ ok });
        return true;
      }
      case 'WCAG141_HIGHLIGHT_SELECTOR': {
        // Used after navigating the tab to a different page (e.g. a report
        // entry from a full-site crawl): the original finding ID belonged to
        // a scan run in a different page load, so we re-locate the element
        // by CSS selector (falling back to XPath) instead.
        const target = resolveElement(msg.selector, msg.xpath);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          window.__WCAG141_OVERLAY.flashElement(target);
          if (msg.focus) {
            try { if (typeof target.focus === 'function') target.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
          }
        }
        sendResponse({ ok: !!target });
        return true;
      }
      case 'WCAG141_TOGGLE_OVERLAYS': {
        overlaysEnabled = msg.enabled;
        window.__WCAG141_OVERLAY.setVisible(msg.enabled);
        sendResponse({ ok: true });
        return true;
      }
      case 'WCAG141_FILTER_OVERLAYS': {
        window.__WCAG141_OVERLAY.renderOverlays(lastFindings, { severities: msg.severities });
        sendResponse({ ok: true });
        return true;
      }
      case 'WCAG141_GET_RECT': {
        const el = window.__WCAG141.getElement(msg.findingId);
        if (!el) { sendResponse({ ok: false }); return true; }
        const rect = el.getBoundingClientRect();
        sendResponse({
          ok: true,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          devicePixelRatio: window.devicePixelRatio || 1
        });
        return true;
      }
      case 'WCAG141_GET_LAST_RESULTS': {
        sendResponse({ findings: stripElementRefs(lastFindings), summary: summarize(lastFindings), url: window.location.href, title: document.title });
        return true;
      }
      default:
        return false;
    }
  });

  document.addEventListener('wcag141:badgeHover', (e) => {
    chrome.runtime.sendMessage({ type: 'WCAG141_BADGE_HOVER', findingId: e.detail.findingId }).catch(() => {});
  });
  document.addEventListener('wcag141:badgeClick', (e) => {
    chrome.runtime.sendMessage({ type: 'WCAG141_BADGE_CLICK', findingId: e.detail.findingId }).catch(() => {});
  });
})();
