/**
 * overlay.js
 * Injects WAVE-style overlay badges + colored borders onto the live page,
 * and provides bidirectional highlight/scroll helpers used by content.js.
 */
(function () {
  if (window.__WCAG141_OVERLAY_LOADED__) return;
  window.__WCAG141_OVERLAY_LOADED__ = true;

  let container = null;
  let currentFindings = [];
  let rafPending = false;
  let visible = true;

  const SEVERITY_META = {
    FAIL: { color: '#D32F2F', icon: '✕', label: 'FAIL' },
    WARNING: { color: '#F5A623', icon: '!', label: 'WARNING' },
    PASS: { color: '#2E9E4A', icon: '✓', label: 'PASS' },
    INFO: { color: '#1E88E5', icon: 'i', label: 'INFO' }
  };

  function ensureContainer() {
    if (container && document.body.contains(container)) return container;
    container = document.createElement('div');
    container.id = 'wcag141-overlay-root';
    container.setAttribute('aria-hidden', 'true');
    document.documentElement.appendChild(container);
    return container;
  }

  function clearOverlays() {
    if (container) container.innerHTML = '';
    document.querySelectorAll('.wcag141-outline-fail, .wcag141-outline-warning, .wcag141-outline-pass, .wcag141-outline-info')
      .forEach(el => el.classList.remove('wcag141-outline-fail', 'wcag141-outline-warning', 'wcag141-outline-pass', 'wcag141-outline-info'));
  }

  function outlineClassFor(severity) {
    return {
      FAIL: 'wcag141-outline-fail',
      WARNING: 'wcag141-outline-warning',
      PASS: 'wcag141-outline-pass',
      INFO: 'wcag141-outline-info'
    }[severity] || '';
  }

  function positionBadge(badge, el) {
    const rect = el.getBoundingClientRect();
    const top = window.scrollY + rect.top - 10;
    const left = window.scrollX + rect.left - 10;
    badge.style.top = `${Math.max(0, top)}px`;
    badge.style.left = `${Math.max(0, left)}px`;
  }

  function renderOverlays(findings, opts) {
    opts = opts || {};
    currentFindings = findings;
    ensureContainer();
    clearOverlays();
    if (!visible) return;

    findings.forEach(finding => {
      const el = window.__WCAG141.getElement(finding.id);
      if (!el) return;
      if (opts.severities && !opts.severities.includes(finding.severity)) return;

      if (finding.severity === 'FAIL' || finding.severity === 'WARNING' || finding.severity === 'PASS') {
        el.classList.add(outlineClassFor(finding.severity));
      }

      const meta = SEVERITY_META[finding.severity] || SEVERITY_META.INFO;
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = `wcag141-badge wcag141-badge-${finding.severity.toLowerCase()}`;
      badge.dataset.findingId = finding.id;
      badge.innerHTML = `<span class="wcag141-badge-icon">${meta.icon}</span>`;
      badge.title = `${meta.label} • ${finding.guideline} • ${finding.category}`;
      positionBadge(badge, el);

      const tooltip = document.createElement('div');
      tooltip.className = 'wcag141-tooltip';
      tooltip.innerHTML = `
        <div class="wcag141-tooltip-severity wcag141-tooltip-${finding.severity.toLowerCase()}">${meta.label}</div>
        <div class="wcag141-tooltip-guideline">WCAG ${finding.guideline}</div>
        <div class="wcag141-tooltip-desc">${finding.category}</div>
      `;
      badge.appendChild(tooltip);

      badge.addEventListener('mouseenter', () => {
        document.dispatchEvent(new CustomEvent('wcag141:badgeHover', { detail: { findingId: finding.id } }));
      });
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        document.dispatchEvent(new CustomEvent('wcag141:badgeClick', { detail: { findingId: finding.id } }));
        flashElement(el);
      });

      container.appendChild(badge);
    });

    scheduleReposition();
  }

  function scheduleReposition() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (!container) return;
      container.querySelectorAll('.wcag141-badge').forEach(badge => {
        const finding = currentFindings.find(f => f.id === badge.dataset.findingId);
        if (!finding) return;
        const el = window.__WCAG141.getElement(finding.id);
        if (el) positionBadge(badge, el);
      });
    });
  }

  function flashElement(el) {
    if (!el) return;
    el.classList.add('wcag141-flash');
    setTimeout(() => el.classList.remove('wcag141-flash'), 2000);
  }

  function highlightAndScroll(findingId) {
    const el = window.__WCAG141.getElement(findingId);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashElement(el);
    return true;
  }

  function focusElement(findingId) {
    const el = window.__WCAG141.getElement(findingId);
    if (!el) return false;
    try {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    } catch (e) { /* not focusable */ }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashElement(el);
    return true;
  }

  function setVisible(v) {
    visible = v;
    if (!v) clearOverlays();
    else renderOverlays(currentFindings);
  }

  window.addEventListener('scroll', scheduleReposition, { passive: true });
  window.addEventListener('resize', scheduleReposition, { passive: true });

  window.__WCAG141_OVERLAY = {
    renderOverlays,
    clearOverlays,
    highlightAndScroll,
    focusElement,
    flashElement,
    setVisible
  };
})();
