/**
 * crawler.js (ES module, imported by background.js)
 * Performs a same-domain breadth-first crawl using a single hidden working
 * tab: navigate -> wait for load -> ask content script to scan + return
 * internal links -> enqueue new links -> repeat.
 */

let stopRequested = false;

export function requestStop() {
  stopRequested = true;
}

function wildcardToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function matchesPatterns(url, patterns) {
  if (!patterns || !patterns.length) return true;
  return patterns.some(p => {
    if (!p) return false;
    try { return wildcardToRegExp(p.trim()).test(url) || url.includes(p.trim()); }
    catch (e) { return url.includes(p.trim()); }
  });
}

function isExcluded(url, excludePatterns) {
  if (!excludePatterns || !excludePatterns.length) return false;
  return excludePatterns.some(p => {
    if (!p.trim()) return false;
    try { return wildcardToRegExp(p.trim()).test(url) || url.includes(p.trim()); }
    catch (e) { return url.includes(p.trim()); }
  });
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(false);
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(true);
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function sendMessageToTab(tabId, message, retries = 3) {
  return new Promise((resolve) => {
    const attempt = (n) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError || !response) {
          if (n > 0) {
            setTimeout(() => attempt(n - 1), 600);
          } else {
            resolve(null);
          }
        } else {
          resolve(response);
        }
      });
    };
    attempt(retries);
  });
}

function blobToDataUrl(blob) {
  return blob.arrayBuffer().then((buffer) => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${blob.type};base64,${btoa(binary)}`;
  });
}

// Crops a full-viewport screenshot down to a single element's bounding box.
// Runs inside the MV3 service worker (no DOM), so it uses OffscreenCanvas
// instead of a <canvas> element.
async function cropScreenshot(dataUrl, rect, dpr) {
  try {
    const res = await fetch(dataUrl);
    const srcBlob = await res.blob();
    const bitmap = await createImageBitmap(srcBlob);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, rect.x * dpr, rect.y * dpr, w, h, 0, 0, w, h);
    const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    return await blobToDataUrl(outBlob);
  } catch (e) {
    return null;
  }
}

const SCREENSHOTS_PER_PAGE = 8; // cap per-finding crops so a large page doesn't stall the crawl

/**
 * @param {Object} options
 * @param {string} options.startUrl
 * @param {number} options.maxDepth
 * @param {number} options.maxPages
 * @param {string[]} options.includePatterns
 * @param {string[]} options.excludePatterns
 * @param {(progress: Object) => void} onProgress
 */
export async function crawlSite(options, onProgress) {
  stopRequested = false;
  const { startUrl, maxDepth = 2, maxPages = 50, includePatterns = [], excludePatterns = [] } = options;
  const startOrigin = new URL(startUrl).origin;

  const visited = new Set();
  const queued = new Set([startUrl]);
  const queue = [{ url: startUrl, depth: 0 }];
  const pages = {};

  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });

  try {
    while (queue.length && visited.size < maxPages && !stopRequested) {
      const { url, depth } = queue.shift();
      if (visited.has(url)) continue;

      onProgress({ phase: 'navigating', scanned: visited.size, total: maxPages, currentUrl: url });

      await chrome.tabs.update(tab.id, { url });
      await waitForTabComplete(tab.id);
      await new Promise(r => setTimeout(r, 700)); // allow late content-script/JS render

      // Domain lock: verify the tab didn't get redirected off the target
      // website (e.g. a login page bouncing to an external SSO domain, or a
      // link that 301s to a different host). If it did, skip this page
      // entirely — don't scan it and don't follow any of its links.
      let finalOrigin = null;
      try {
        const tabInfo = await chrome.tabs.get(tab.id);
        finalOrigin = new URL(tabInfo.url).origin;
      } catch (e) { /* ignore, handled below */ }

      if (finalOrigin && finalOrigin !== startOrigin) {
        visited.add(url);
        pages[url] = {
          url,
          title: url,
          findings: [],
          summary: { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0, total: 0, complianceScore: 100 },
          depth,
          skipped: true,
          error: `Skipped: this URL redirected outside ${startOrigin} (landed on ${finalOrigin}). Only pages on the target website are audited.`
        };
        onProgress({ phase: 'skipped', scanned: visited.size, total: maxPages, currentUrl: url, pageResult: pages[url] });
        continue;
      }

      const response = await sendMessageToTab(tab.id, { type: 'WCAG141_CRAWL_SCAN_PAGE' });

      visited.add(url);

      if (response) {
        // Capture a cropped screenshot of each FAIL/WARNING element (capped)
        // so the exported report shows the actual failing element, not just
        // whatever happened to be in the top-of-page viewport.
        const shotTargets = response.findings
          .filter(f => f.severity === 'FAIL' || f.severity === 'WARNING')
          .slice(0, SCREENSHOTS_PER_PAGE);

        for (const f of shotTargets) {
          if (stopRequested) break;
          try {
            await sendMessageToTab(tab.id, { type: 'WCAG141_HIGHLIGHT', findingId: f.id }, 1);
            await new Promise(r => setTimeout(r, 300));
            const rectResp = await sendMessageToTab(tab.id, { type: 'WCAG141_GET_RECT', findingId: f.id }, 1);
            if (!rectResp || !rectResp.ok) continue;
            const shotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });
            const cropped = await cropScreenshot(shotDataUrl, rectResp.rect, rectResp.devicePixelRatio);
            if (cropped) f.screenshot = cropped;
          } catch (e) { /* best-effort; a missing screenshot doesn't fail the audit */ }
        }

        let pageScreenshot = null;
        try {
          pageScreenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 });
        } catch (e) { /* screenshot capture is best-effort */ }

        pages[url] = {
          url,
          title: response.title,
          findings: response.findings,
          summary: response.summary,
          screenshot: pageScreenshot,
          depth
        };

        onProgress({
          phase: 'scanned',
          scanned: visited.size,
          total: maxPages,
          currentUrl: url,
          pageResult: pages[url]
        });

        if (depth < maxDepth) {
          (response.links || []).forEach(link => {
            let u;
            try { u = new URL(link); } catch (e) { return; }
            if (u.origin !== startOrigin) return;
            u.hash = '';
            const clean = u.href;
            if (visited.has(clean) || queued.has(clean)) return;
            if (!matchesPatterns(clean, includePatterns)) return;
            if (isExcluded(clean, excludePatterns)) return;
            queued.add(clean);
            queue.push({ url: clean, depth: depth + 1 });
          });
        }
      } else {
        pages[url] = { url, title: url, findings: [], summary: { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0, total: 0, complianceScore: 100 }, depth, error: 'Could not scan page (navigation or messaging failed).' };
        onProgress({ phase: 'error', scanned: visited.size, total: maxPages, currentUrl: url });
      }
    }
  } finally {
    try { await chrome.tabs.remove(tab.id); } catch (e) { /* tab may already be closed */ }
  }

  return { pages, visitedCount: visited.size, stopped: stopRequested };
}
