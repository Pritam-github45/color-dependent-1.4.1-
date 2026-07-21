# WCAG 1.4.1 Color Auditor

A WAVE-style Chrome Extension (Manifest V3) focused exclusively on **WCAG 2.1
Success Criterion 1.4.1 — Use of Color**. It scans a single page or crawls an
entire same-domain website, overlays WAVE-style icons and colored borders on
the live page, and produces exportable audit reports (CSV, XLSX, PDF, HTML,
JSON).

Built for accessibility auditors, government accessibility teams, QA
engineers, compliance teams, and developers.

---

## 1. Folder structure

```
wcag141-extension/
├── manifest.json          Manifest V3 configuration
├── background.js           Service worker: side panel, crawl orchestration, screenshots
├── crawler.js               Same-domain BFS crawler (ES module, imported by background.js)
├── content.js                Message router + MutationObserver, glues scanner/overlay together
├── scanner.js               WCAG 1.4.1 detection engine (10 rule families)
├── overlay.js                WAVE-style badges, colored outlines, flash/scroll highlighting
├── sidepanel.html          Side panel UI shell
├── sidepanel.js              Side panel application logic
├── exporter.js               CSV / XLSX / PDF / HTML / JSON report generation
├── styles.css                 Shared styles for the side panel AND the in-page overlay
├── icons/                      16 / 32 / 48 / 128 px extension icons
└── libs/                        Optional vendor libs for enhanced XLSX/PDF export (see libs/README.md)
```

---

## 2. What it detects (WCAG 2.1 SC 1.4.1)

| # | Rule | Typical result |
|---|------|-----------------|
| 1 | Required form fields indicated only by color | FAIL / PASS / WARNING |
| 2–4 | Error / success / warning status messages relying on color alone | FAIL / PASS |
| 5 | Hyperlinks distinguished from body text by color alone | FAIL / PASS |
| 6 | Active tabs relying only on color | FAIL / PASS |
| 7 | Selected menu items relying only on color | FAIL / PASS |
| 8 | Color-based instructional text ("click the green button", "fields in red are mandatory") | FAIL |
| 9 | Charts/graphs that may rely on color-only legends | WARNING (manual review) |
| 10 | Images that may encode information via color alone | WARNING / INFO (manual review) |

Findings are classified **PASS / FAIL / WARNING / INFO**, exactly like the
WAVE tool's error/alert/feature/structure categories, but scoped to 1.4.1.

---

## 3. Installation (load unpacked, for development / audits)

1. Download or clone this folder to your machine.
2. Open Chrome (or any Chromium browser: Edge, Brave) and go to
   `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `wcag141-extension/` folder.
5. Pin the extension from the puzzle-piece menu for quick access.
6. Click the extension icon to open the **side panel** (Chrome's Side Panel
   API — the panel stays open as you navigate).

No build step is required to run the extension — it is plain JS/HTML/CSS.

---

## 4. Optional: enable enhanced XLSX/PDF export

By default, XLSX exports as an Excel-compatible `.xls` and PDF export opens
the browser print dialog — both work with zero setup. To get a native
`.xlsx` workbook and a directly-generated `.pdf` with embedded screenshots,
follow `libs/README.md` to bundle SheetJS, jsPDF, html2canvas, and PapaParse
locally (Manifest V3 does not allow loading these from a CDN).

---

## 5. Using the tool

### Scan Current Page
1. Open the side panel on the page you want to audit.
2. Leave **Current Page** selected and click **Start Scan**.
3. Review the Summary (compliance score + Errors/Warnings/Passed/Info
   counts), then browse the **Errors / Warnings / Passed / Page Structure /
   Details** tabs.
4. Hover or click a finding card to scroll to, highlight (2-second flash),
   and (on click) focus the corresponding element on the page.
5. Hover or click an on-page badge (red = FAIL, yellow = WARNING, green =
   PASS, blue = INFO) to sync the sidebar back to that finding.
6. Use the search box, per-page dropdown, and the overlay toggle to refine
   what's shown.
7. Export the report in any of five formats from the footer bar.

The page is watched with a `MutationObserver`, so dynamically-loaded content
(SPAs, AJAX-injected forms, modals) is automatically re-scanned and the
overlay updates in real time.

### Scan Entire Website
1. Switch to **Entire Website**.
2. Set **Max Crawl Depth** (default 2), **Maximum Pages** (default 50), and
   optional **Include/Exclude URL Patterns** (comma-separated, `*` wildcard
   supported, e.g. `/blog/*`, `*.pdf`).
3. Click **Start Scan**. A hidden background tab crawls same-domain links
   breadth-first — external domains, `mailto:`, `tel:`, `javascript:` links,
   and downloadable files (PDF, ZIP, DOC, etc.) are skipped automatically,
   and visited URLs are de-duplicated to prevent infinite loops.
4. Watch live progress ("Pages Scanned: 24/50" + current URL).
5. When finished, findings are aggregated across all pages; use **Page
   Structure** to see a per-page rollup, or the page filter dropdown to
   isolate one page.
6. Export a consolidated multi-page report (each export format includes a
   Website URL, Audit Date, Total Pages Scanned, Total Findings, Compliance
   Score, summary statistics, and detailed per-page findings).

---

## 6. Architecture notes

- **Manifest V3** service worker (`background.js`) owns the crawl lifecycle
  and screenshot capture (`chrome.tabs.captureVisibleTab`), since content
  scripts cannot capture screenshots directly.
- **Content scripts** (`scanner.js`, `overlay.js`, `content.js`) run in the
  audited page and never send live DOM element references across the
  extension boundary — only serializable finding data crosses into the side
  panel, keeping the message-passing model MV3-compliant.
- **Chrome Side Panel API** (`sidepanel.html`/`sidepanel.js`) provides the
  persistent WAVE-style report UI, wired to the active tab via
  `chrome.tabs.sendMessage`.
- **Bidirectional highlighting** uses custom DOM events
  (`wcag141:badgeHover` / `wcag141:badgeClick`) dispatched by `overlay.js`,
  relayed through `content.js` via `chrome.runtime.sendMessage`, and picked
  up by `sidepanel.js`'s `chrome.runtime.onMessage` listener — and the
  reverse path uses direct `chrome.tabs.sendMessage` calls from the side
  panel to the content script.
- **Crawling** reuses a single hidden tab (`chrome.tabs.create({active:
  false})`), navigating sequentially and messaging the content script after
  each `chrome.tabs.onUpdated` "complete" event, so the same detection
  engine used for single-page scans powers full-site crawls.

---

## 7. Known limitations (heuristic engine, like WAVE's own automated checks)

- Detection uses computed-style heuristics (hue classification, sibling
  comparison, text-pattern matching). It flags high-confidence patterns as
  FAIL/PASS and surfaces genuinely ambiguous cases (charts, color-referencing
  images) as WARNING/INFO for manual review — consistent with how WAVE
  itself flags many checks as requiring human judgment.
- Screenshot capture: in **Entire Website** mode, the crawler captures a
  cropped screenshot of each FAIL/WARNING element (up to 8 per page) as it
  scans, plus one full-viewport page screenshot for context — so the report
  shows the actual failing element, not just whatever was visible at the top
  of the page. In **Current Page** mode, the same per-element cropping
  happens on demand right before an HTML/PDF export.
- **Domain lock**: the crawler only follows same-origin links to begin with
  (`getInternalLinks()` in `scanner.js`), and additionally verifies the
  tab's *actual* URL after every navigation before scanning it. If a link
  redirects off the target website (e.g. an SSO login bouncing to another
  domain), that page is marked **SKIPPED** in the report (visible in the
  "Page Structure" tab and in exports) instead of being silently scanned or
  crawled further — the audit never leaves the site you asked it to check.
- Only `http(s)` pages can be scanned; `chrome://`, the Chrome Web Store, and
  other restricted pages are not accessible to content scripts.

---

## 8. "Build" instructions

There is no bundler/transpiler in this project — it ships as native
ES2019+ JavaScript, HTML, and CSS that Chrome can load directly. To
"build" a distributable ZIP for sharing:

```bash
cd wcag141-extension
zip -r ../wcag141-extension.zip . -x "*.DS_Store"
```

Then distribute the ZIP, or upload it to the Chrome Web Store developer
dashboard (Package → Upload new package) if you want to publish it.
