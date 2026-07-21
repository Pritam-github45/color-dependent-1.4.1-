/**
 * scanner.js
 * WCAG 2.1 SC 1.4.1 (Use of Color) Detection Engine
 * Runs inside the page as a content script. Exposes window.__WCAG141.scan()
 * Findings are kept in an in-page registry (element references never leave
 * the content-script world); only serializable data is messaged out.
 */
(function () {
  if (window.__WCAG141_SCANNER_LOADED__) return;
  window.__WCAG141_SCANNER_LOADED__ = true;

  const GUIDELINE = '1.4.1';
  const REGISTRY = new Map(); // findingId -> element
  let counter = 0;

  const COLOR_WORDS = ['red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'gray', 'grey'];
  const INSTRUCTION_PATTERNS = [
    /\bclick\s+(?:the\s+|on\s+the\s+|on\s+)?(red|green|blue|yellow|orange|purple|pink)\b/i,
    /\b(red|green|blue|yellow|orange|purple|pink)\s+(button|field|box|icon|link|item|tab|option|checkbox)\b/i,
    /\bfields?\s+(?:marked|shown|highlighted)?\s*in\s+(red|green|blue|yellow|orange|purple|pink)\b/i,
    /\bselect\s+(?:the\s+)?(red|green|blue|yellow|orange|purple|pink)\b/i,
    /\bitems?\s+(?:in|marked)\s+(red|green|blue|yellow|orange|purple|pink)\b/i,
    /\b(red|green|blue|yellow|orange|purple|pink)\s+(?:ones?|indicates?|means?)\b/i,
    /\bmandatory\s+fields?\s+are\s+(?:shown|marked)?\s*in\s+(red|green|blue|yellow|orange)\b/i
  ];

  /* ---------------------------- Utilities ---------------------------- */

  function nextId() {
    counter += 1;
    return `wcag141-${Date.now().toString(36)}-${counter}`;
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function cssEscape(str) {
    return (window.CSS && CSS.escape) ? CSS.escape(str) : str.replace(/([^\w-])/g, '\\$1');
  }

  function generateSelector(el) {
    if (!(el instanceof Element)) return '';
    if (el.id) return `#${cssEscape(el.id)}`;
    const parts = [];
    let node = el;
    while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 6) {
      let part = node.tagName.toLowerCase();
      if (node.classList && node.classList.length) {
        part += '.' + Array.from(node.classList).slice(0, 2).map(cssEscape).join('.');
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === node.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(node) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }
      parts.unshift(part);
      if (node.id) break;
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function getXPath(el) {
    if (!(el instanceof Element)) return '';
    if (el.id) return `//*[@id="${el.id}"]`;
    const parts = [];
    let node = el;
    while (node && node.nodeType === Node.ELEMENT_NODE) {
      let index = 1;
      let sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === node.tagName) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${node.tagName.toLowerCase()}[${index}]`);
      node = node.parentElement;
    }
    return '/' + parts.join('/');
  }

  function parseRGB(colorStr) {
    if (!colorStr) return null;
    const m = colorStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? parseFloat(m[4]) : 1 };
  }

  // Rough hue-family classifier for heuristic "color only" detection.
  // Deliberately conservative: near-transparent or barely-saturated colors
  // (common CSS artifacts, not intentional color cues) are treated as
  // neutral so they don't produce false-positive findings.
  function classifyColor(colorStr) {
    const rgb = parseRGB(colorStr);
    if (!rgb) return 'unknown';
    const { r, g, b, a } = rgb;
    if (a < 0.35) return 'neutral'; // effectively invisible / not a perceivable cue
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat < 0.25 || (max - min) < 30) return 'neutral'; // grayscale-ish or too faint to register as a color
    if (r > g && r > b && r > 120) return g > b ? 'orange' : 'red';
    if (g > r && g > b) return 'green';
    if (b > r && b > g) return 'blue';
    if (r > 150 && g > 150 && b < 120) return 'yellow';
    return 'other';
  }

  function hasPseudoContent(el, pseudo) {
    try {
      const style = window.getComputedStyle(el, pseudo);
      const content = style.content;
      return content && content !== 'none' && content !== '""' && content !== "''";
    } catch (e) { return false; }
  }

  function hasIconChild(el) {
    if (!el) return false;
    const iconSelectors = 'svg, img, i[class*="icon"], i[class*="fa-"], [class*="icon-"], [class*="glyphicon"], span[class*="icon"]';
    if (el.querySelector && el.querySelector(iconSelectors)) return true;
    return hasPseudoContent(el, '::before') || hasPseudoContent(el, '::after');
  }

  function getLabelText(field) {
    const textParts = [];
    const visitedElements = new Set();

    function extractFromElement(el) {
      if (!el || !(el instanceof Element) || visitedElements.has(el)) return;
      visitedElements.add(el);

      // Direct text content
      if (el.textContent) {
        textParts.push(el.textContent);
      }

      // Attributes that could hold labels, titles, or indicator cues
      ['aria-label', 'aria-description', 'title', 'alt', 'placeholder', 'data-original-title'].forEach(attr => {
        const val = el.getAttribute(attr);
        if (val) textParts.push(val);
      });

      // CSS Pseudo-elements (::after and ::before) which frequently render visual asterisks
      try {
        const afterContent = window.getComputedStyle(el, '::after').content;
        if (afterContent && afterContent !== 'none' && afterContent !== 'normal') {
          const cleaned = afterContent.replace(/^["']|["']$/g, '');
          if (cleaned) textParts.push(cleaned);
        }
        const beforeContent = window.getComputedStyle(el, '::before').content;
        if (beforeContent && beforeContent !== 'none' && beforeContent !== 'normal') {
          const cleaned = beforeContent.replace(/^["']|["']$/g, '');
          if (cleaned) textParts.push(cleaned);
        }
      } catch (e) {}
    }

    function extractTree(el) {
      if (!el || !(el instanceof Element)) return;
      extractFromElement(el);
      const subNodes = el.querySelectorAll('*');
      subNodes.forEach(sub => extractFromElement(sub));
    }

    // 1. Associated labels via HTML field.labels
    if (field.labels && field.labels.length) {
      Array.from(field.labels).forEach(extractTree);
    }

    // 2. Explicit <label for="id"> if field has an id
    if (field.id) {
      try {
        const labelsFor = document.querySelectorAll(`label[for="${cssEscape(field.id)}"]`);
        labelsFor.forEach(extractTree);
      } catch (e) {}
    }

    // 3. aria-labelledby
    const labelledBy = field.getAttribute('aria-labelledby');
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach(id => {
        if (id) {
          const el = document.getElementById(id);
          extractTree(el);
        }
      });
    }

    // 4. aria-describedby
    const describedBy = field.getAttribute('aria-describedby');
    if (describedBy) {
      describedBy.split(/\s+/).forEach(id => {
        if (id) {
          const el = document.getElementById(id);
          extractTree(el);
        }
      });
    }

    // 5. The input field itself
    extractTree(field);

    // 6. Closest wrapping label
    const wrapLabel = field.closest('label');
    if (wrapLabel) extractTree(wrapLabel);

    // 7. Form item / field container (e.g. .form-item in Drupal, .form-group in Bootstrap)
    const container = field.closest('.form-item, .form-group, .form-field, .form-row, .field, [class*="form-item"], [class*="form-group"], td, tr, li, fieldset');
    if (container) {
      const labelsInContainer = container.querySelectorAll('label, .label, legend, [class*="required"], [class*="label"], .marker');
      labelsInContainer.forEach(extractTree);
    } else if (field.parentElement) {
      const siblingLabels = field.parentElement.querySelectorAll('label, span, p, div');
      siblingLabels.forEach(el => {
        if (el !== field && !el.contains(field)) {
          extractTree(el);
        }
      });
    }

    // 8. Fieldset legend if inside a fieldset
    const fieldset = field.closest('fieldset');
    if (fieldset) {
      const legend = fieldset.querySelector('legend');
      if (legend) extractTree(legend);
    }

    return textParts.join(' ').trim();
  }

  function hasIconOrSymbolIndicator(field) {
    const targets = [];
    if (field.labels && field.labels.length) targets.push(...Array.from(field.labels));
    const wrap = field.closest('label');
    if (wrap) targets.push(wrap);
    const container = field.closest('.form-item, .form-group, .form-field, .form-row, .field, [class*="form-item"], [class*="form-group"], td, tr, li, fieldset');
    if (container) targets.push(container);
    if (field.parentElement) targets.push(field.parentElement);

    for (const t of targets) {
      if (hasIconChild(t)) return true;
    }
    return false;
  }

  function textSnippet(text, len = 90) {
    const t = (text || '').replace(/\s+/g, ' ').trim();
    return t.length > len ? t.slice(0, len) + '…' : t;
  }

  /* ---------------------------- Finding factory ---------------------------- */

  function makeFinding(el, { category, severity, description, recommendation, extra }) {
    const id = nextId();
    REGISTRY.set(id, el);
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return {
      id,
      guideline: GUIDELINE,
      category,
      severity, // FAIL | WARNING | PASS | INFO
      url: window.location.href,
      elementType: el.tagName ? el.tagName.toLowerCase() : 'unknown',
      elementId: el.id || '',
      selector: generateSelector(el),
      xpath: getXPath(el),
      description,
      recommendation,
      snippet: textSnippet(el.outerHTML ? el.outerHTML.replace(/\s+/g, ' ') : '', 160),
      rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, left: rect.left } : null,
      extra: extra || null,
      timestamp: new Date().toISOString()
    };
  }

  /* ---------------------------- Rule 1: Required fields ---------------------------- */

  function ruleRequiredFields(results) {
    const fields = document.querySelectorAll('input, select, textarea');
    fields.forEach(field => {
      if (!isVisible(field)) return;
      const isRequired = field.required ||
        field.hasAttribute('required') ||
        field.getAttribute('aria-required') === 'true' ||
        field.classList.contains('required') ||
        field.classList.contains('form-required');
      if (!isRequired) return;
      if (['hidden', 'submit', 'button', 'reset'].includes(field.type)) return;

      const labelText = getLabelText(field);
      const hasIcon = hasIconOrSymbolIndicator(field);
      const hasTextIndicator = hasIcon || /\*|\u2731|\u2732|\u2733|\u2605|\u2606|required|mandatory|compulsory|essential|obligatory/i.test(labelText);

      const style = window.getComputedStyle(field);
      const borderColorClass = classifyColor(style.borderColor);
      const outlineColorClass = classifyColor(style.outlineColor);
      const bgColorClass = classifyColor(style.backgroundColor);
      const hasColorStyling = ['red', 'orange'].includes(borderColorClass) ||
        ['red', 'orange'].includes(outlineColorClass) || ['red', 'orange'].includes(bgColorClass);

      if (hasTextIndicator) {
        results.push(makeFinding(field, {
          category: 'Required Field',
          severity: 'PASS',
          description: 'Required field is indicated with a text/symbol cue (e.g., an asterisk "*" or "required" text) in addition to any styling.',
          recommendation: 'No action needed. Continue pairing required-field styling with non-color text/symbol cues.'
        }));
      } else if (hasColorStyling) {
        results.push(makeFinding(field, {
          category: 'Required Field',
          severity: 'FAIL',
          description: 'This form field appears to be marked as required using color alone (e.g., a red border/outline), with no accompanying text, symbol, or icon.',
          recommendation: 'Add a visible text indicator (e.g., "required", an asterisk with a legend, or "(required)" in the label) so the requirement is not conveyed by color alone.'
        }));
      } else {
        results.push(makeFinding(field, {
          category: 'Required Field',
          severity: 'WARNING',
          description: 'This field is programmatically required, but no clear visual (text, symbol, icon, or color) indicator was detected. Manual verification recommended.',
          recommendation: 'Confirm the field visually communicates that it is required, and that the indicator is not color-only.'
        }));
      }
    });
  }

  /* ---------------------------- Rule 2-4: Status messages ---------------------------- */

  function ruleStatusMessages(results) {
    const selector = [
      '[role="alert"]', '[role="status"]', '[aria-live]',
      '[class*="error" i]', '[class*="success" i]', '[class*="warning" i]',
      '[class*="alert" i]', '[class*="message" i]', '[class*="notice" i]'
    ].join(', ');
    // Table/list structural tags are frequently reused for unrelated row
    // striping/theming (e.g. a "table-warning"/"alert-warning" utility
    // class applied to a plain data row). Unless they explicitly declare
    // alert/status semantics via ARIA, they are not treated as messages.
    const structuralTags = new Set(['TR', 'TD', 'TH', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'UL', 'OL', 'FIGURE', 'FIGCAPTION']);
    const explicitAlertSelector = '[role="alert"], [role="status"], [aria-live]';

    const seen = new Set();
    document.querySelectorAll(selector).forEach(el => {
      if (!isVisible(el)) return;
      if (seen.has(el)) return;
      seen.add(el);

      if (structuralTags.has(el.tagName) && !el.matches(explicitAlertSelector)) return;
      // A container that itself holds a table/list is almost certainly a
      // layout wrapper, not a status message, even if its class name
      // matches (e.g. a "notice-wrapper" div wrapping a full data table).
      if (el.querySelector('table, ul, ol') && !el.matches(explicitAlertSelector)) return;

      const text = el.textContent.trim();
      if (!text) return;
      if (text.length > 200) return; // likely a container, not a short status message

      const hasIcon = hasIconChild(el);
      const hasKeyword = /error|invalid|fail|success|complete|warning|caution|required|denied|approved|saved/i.test(text);
      const style = window.getComputedStyle(el);
      const bgClass = classifyColor(style.backgroundColor);
      const colorClass = classifyColor(style.color);
      const borderClass = classifyColor(style.borderColor);
      const flaggedClass = [bgClass, colorClass, borderClass].find(c => ['red', 'green', 'yellow', 'orange'].includes(c));

      if (!flaggedClass) return; // not perceivably color-coded, out of scope for this rule

      const statusMap = { red: 'Error', orange: 'Warning', yellow: 'Warning', green: 'Success' };
      const statusName = statusMap[flaggedClass] || 'Status';

      if (hasIcon || hasKeyword) {
        results.push(makeFinding(el, {
          category: `${statusName} Message`,
          severity: 'PASS',
          description: `${statusName} message uses color plus ${hasIcon ? 'an icon' : 'descriptive text'} to convey meaning.`,
          recommendation: 'No action needed.'
        }));
      } else {
        results.push(makeFinding(el, {
          category: `${statusName} Message`,
          severity: 'FAIL',
          description: `This ${statusName.toLowerCase()} message appears to rely on color alone (${flaggedClass}) with no icon or descriptive keyword (e.g., "Error:", "Success:").`,
          recommendation: `Add an icon (with alt text or aria-hidden decorative + adjacent text) or a text label such as "${statusName}:" so the message is understandable without color.`
        }));
      }
    });
  }

  /* ---------------------------- Rule 5: Hyperlinks via color only ---------------------------- */

  function ruleLinksColorOnly(results) {
    const blockTags = ['P', 'LI', 'TD', 'TH', 'DD', 'DT', 'SPAN', 'DIV', 'BLOCKQUOTE'];
    document.querySelectorAll('a[href]').forEach(a => {
      if (!isVisible(a)) return;
      if (a.closest('nav, header, footer, [role="navigation"], [role="menu"], [role="menubar"], button, [role="button"], .btn, .button, .dropdown, .dropdown-menu, .menu, .nav, .navbar, [class*="menu"], [class*="nav"]')) return;
      const parent = a.parentElement;
      if (!parent || !blockTags.includes(parent.tagName)) return;

      // If parent is LI containing sub-lists or inside a navigation list, it's a navigation menu item, not inline prose
      if (parent.tagName === 'LI') {
        if (parent.querySelector('ul, ol')) return;
        if (parent.closest('.menu, .nav, .navbar, .dropdown, [role="menu"], [role="menubar"], ul.links, [class*="menu"]')) return;
      }

      // Require the parent to contain meaningful surrounding text (inline link in prose).
      const parentText = parent.textContent.trim();
      const linkText = a.textContent.trim();
      if (!linkText) return;
      if (parentText.length - linkText.length < 8) return; // not really inline within prose

      const linkStyle = window.getComputedStyle(a);
      const parentStyle = window.getComputedStyle(parent);

      const sameWeight = linkStyle.fontWeight === parentStyle.fontWeight;
      const noUnderline = linkStyle.textDecorationLine === 'none' || linkStyle.textDecorationLine === '';
      const noBorder = linkStyle.borderBottomStyle === 'none' && linkStyle.textDecorationStyle !== 'underline';
      const colorDiffers = linkStyle.color !== parentStyle.color;
      const noBgDiff = linkStyle.backgroundColor === parentStyle.backgroundColor || classifyColor(linkStyle.backgroundColor) === 'unknown';

      if (colorDiffers && sameWeight && noUnderline && noBorder && noBgDiff) {
        results.push(makeFinding(a, {
          category: 'Hyperlink',
          severity: 'FAIL',
          description: 'This link is distinguished from surrounding text by color alone (no underline, weight, or other non-color cue), and only shows a non-color cue on hover/focus at best.',
          recommendation: 'Add an underline (recommended), bold weight, icon, or other non-color visual cue that is visible without hovering, in addition to the color difference.'
        }));
      } else if (colorDiffers) {
        results.push(makeFinding(a, {
          category: 'Hyperlink',
          severity: 'PASS',
          description: 'Link is distinguished from surrounding text using color plus an additional non-color cue (e.g., underline or weight).',
          recommendation: 'No action needed.'
        }));
      }
    });
  }

  /* ---------------------------- Rule 6/7: Tabs & menu selection ---------------------------- */

  function styleDiffKeys(a, b) {
    const keys = ['fontWeight', 'textDecorationLine', 'borderBottomWidth', 'borderBottomStyle', 'borderBottomColor',
      'boxShadow', 'outlineStyle', 'textTransform', 'fontStyle'];
    return keys.filter(k => a[k] !== b[k]);
  }

  function evaluateSelectionGroup(results, groupEls, activeEl, category) {
    if (!activeEl || groupEls.length < 2) return;
    const inactive = groupEls.find(el => el !== activeEl && isVisible(el));
    if (!inactive) return;
    const activeStyle = window.getComputedStyle(activeEl);
    const inactiveStyle = window.getComputedStyle(inactiveEl_safe(inactive));
    const nonColorDiffs = styleDiffKeys(activeStyle, inactiveStyle);
    const colorDiffers = activeStyle.color !== inactiveStyle.color || activeStyle.backgroundColor !== inactiveStyle.backgroundColor;

    if (colorDiffers && nonColorDiffs.length === 0) {
      results.push(makeFinding(activeEl, {
        category,
        severity: 'FAIL',
        description: `The selected/active ${category.toLowerCase()} is distinguished from other items by color alone (no border, weight, underline, or icon change detected).`,
        recommendation: 'Add a non-color cue for the selected state: underline/border, bold text, an icon, or a change in shape, in addition to the color change.'
      }));
    } else if (colorDiffers) {
      results.push(makeFinding(activeEl, {
        category,
        severity: 'PASS',
        description: `Selected ${category.toLowerCase()} uses color plus an additional visual cue.`,
        recommendation: 'No action needed.'
      }));
    }
  }
  function inactiveEl_safe(el) { return el; }

  function ruleTabsAndMenus(results) {
    // Tabs
    document.querySelectorAll('[role="tablist"]').forEach(list => {
      const tabs = Array.from(list.querySelectorAll('[role="tab"]')).filter(isVisible);
      const active = tabs.find(t => t.getAttribute('aria-selected') === 'true');
      evaluateSelectionGroup(results, tabs, active, 'Active Tab');
    });
    // Class-based tabs without ARIA
    document.querySelectorAll('.tabs, .nav-tabs, .tab-list').forEach(list => {
      const items = Array.from(list.querySelectorAll('a, li, button')).filter(isVisible);
      const active = items.find(t => /active|selected|current/i.test(t.className));
      if (active) evaluateSelectionGroup(results, items, active, 'Active Tab');
    });

    // Menu items
    document.querySelectorAll('[role="menu"], [role="menubar"], nav ul, .menu, .nav').forEach(list => {
      const items = Array.from(list.querySelectorAll('[role="menuitem"], li, a')).filter(isVisible);
      const active = items.find(t =>
        t.getAttribute('aria-current') === 'page' ||
        t.getAttribute('aria-current') === 'true' ||
        /active|selected|current/i.test(t.className)
      );
      if (active) evaluateSelectionGroup(results, items, active, 'Selected Menu Item');
    });
  }

  /* ---------------------------- Rule 8: Color-based instructions ---------------------------- */

  function ruleColorInstructions(results) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.parentElement) return NodeFilter.FILTER_REJECT;
        const tag = node.parentElement.tagName;
        if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(tag)) return NodeFilter.FILTER_REJECT;
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const seenBlocks = new Set();
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue;
      for (const pattern of INSTRUCTION_PATTERNS) {
        if (pattern.test(text)) {
          const block = node.parentElement.closest('p, li, div, span, td, dd, label, button, a') || node.parentElement;
          if (seenBlocks.has(block)) break;
          if (!isVisible(block)) break;
          seenBlocks.add(block);
          results.push(makeFinding(block, {
            category: 'Color-Based Instruction',
            severity: 'FAIL',
            description: `Instructional text relies on color to convey meaning: "${textSnippet(text, 120)}"`,
            recommendation: 'Rewrite instructions to reference a name, label, position, or icon instead of (or in addition to) color, e.g., "Select the Submit button" instead of "Select the green button."'
          }));
          break;
        }
      }
    }
  }

  /* ---------------------------- Rule 9: Charts / graphs ---------------------------- */

  function ruleCharts(results) {
    const selector = [
      'canvas', 'svg[class*="chart" i]', 'svg[class*="graph" i]',
      '[class*="chart" i]', '[class*="graph" i]',
      '.recharts-wrapper', '.highcharts-container', '[data-highcharts-chart]',
      '.google-visualization-chart', '.chartjs-render-monitor'
    ].join(', ');
    const seen = new Set();
    document.querySelectorAll(selector).forEach(el => {
      if (!isVisible(el)) return;
      // avoid flagging deeply nested duplicates of the same chart container
      const top = el.closest('[class*="chart" i], [class*="graph" i], canvas, svg') || el;
      if (seen.has(top)) return;
      seen.add(top);
      results.push(makeFinding(top, {
        category: 'Chart / Graph',
        severity: 'WARNING',
        description: 'A chart or graph was detected. Automated tools cannot verify whether its data series are distinguishable without color.',
        recommendation: 'Manually verify the chart uses patterns, textures, direct data labels, or a text-based data table in addition to color to distinguish series.'
      }));
    });
  }

  /* ---------------------------- Rule 10: Images with color-dependent info ---------------------------- */

  function ruleImages(results) {
    document.querySelectorAll('img').forEach(img => {
      if (!isVisible(img)) return;
      const alt = (img.getAttribute('alt') || '').trim();
      const src = (img.getAttribute('src') || '').toLowerCase();
      const looksInformational = /chart|graph|map|diagram|infographic|legend|status|heatmap/i.test(src) ||
        /chart|graph|map|diagram|infographic|legend|status|heatmap/i.test(alt);
      const altMentionsColorOnly = COLOR_WORDS.some(c => new RegExp(`\\b${c}\\b`, 'i').test(alt)) && alt.length < 60;

      if (!looksInformational && !altMentionsColorOnly) return;

      if (!alt) {
        results.push(makeFinding(img, {
          category: 'Informational Image',
          severity: 'WARNING',
          description: 'Image appears to be informational (chart/map/diagram) but has no alt text, so any color-coded meaning cannot be verified as conveyed in text.',
          recommendation: 'Add descriptive alt text (or an adjacent text equivalent/data table) that conveys the same information as any color-coding in the image.'
        }));
      } else if (altMentionsColorOnly) {
        results.push(makeFinding(img, {
          category: 'Informational Image',
          severity: 'WARNING',
          description: `Image alt text references color ("${textSnippet(alt, 60)}") which may indicate the image itself encodes meaning via color alone.`,
          recommendation: 'Verify the image conveys information through shape, label, or pattern as well as color, and that alt text does not rely solely on color to describe meaning.'
        }));
      } else {
        results.push(makeFinding(img, {
          category: 'Informational Image',
          severity: 'INFO',
          description: 'Image appears to be a chart/map/diagram. Manual review recommended to confirm color is not the only means of conveying information.',
          recommendation: 'Review the image for color-only legends or indicators; provide a text alternative if needed.'
        }));
      }
    });
  }

  /* ---------------------------- Runner ---------------------------- */

  function scan() {
    REGISTRY.clear();
    counter = 0;
    const results = [];
    try { ruleRequiredFields(results); } catch (e) { console.warn('[WCAG141] ruleRequiredFields error', e); }
    try { ruleStatusMessages(results); } catch (e) { console.warn('[WCAG141] ruleStatusMessages error', e); }
    try { ruleLinksColorOnly(results); } catch (e) { console.warn('[WCAG141] ruleLinksColorOnly error', e); }
    try { ruleTabsAndMenus(results); } catch (e) { console.warn('[WCAG141] ruleTabsAndMenus error', e); }
    try { ruleColorInstructions(results); } catch (e) { console.warn('[WCAG141] ruleColorInstructions error', e); }
    try { ruleCharts(results); } catch (e) { console.warn('[WCAG141] ruleCharts error', e); }
    try { ruleImages(results); } catch (e) { console.warn('[WCAG141] ruleImages error', e); }
    return results;
  }

  function getElement(findingId) {
    return REGISTRY.get(findingId) || null;
  }

  function getInternalLinks() {
    const origin = window.location.origin;
    const links = new Set();
    document.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href');
      if (!href) return;
      if (/^(mailto:|tel:|javascript:|#)/i.test(href.trim())) return;
      let abs;
      try { abs = new URL(href, window.location.href).href; } catch (e) { return; }
      const u = new URL(abs);
      if (u.origin !== origin) return;
      if (/\.(pdf|zip|rar|7z|exe|dmg|pkg|doc|docx|xls|xlsx|ppt|pptx|mp3|mp4|avi|mov|csv)$/i.test(u.pathname)) return;
      u.hash = '';
      links.add(u.href);
    });
    return Array.from(links);
  }

  window.__WCAG141 = { scan, getElement, getInternalLinks, GUIDELINE };
})();
