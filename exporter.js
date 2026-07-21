/**
 * exporter.js
 * Builds downloadable reports in CSV, XLSX, PDF, HTML, and JSON.
 * Uses SheetJS / jsPDF / html2canvas / PapaParse when present (see
 * sidepanel.html <script> tags), and falls back to dependency-free
 * implementations otherwise so the extension works out of the box.
 */
(function () {
  function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function safeStr(v) { return v === undefined || v === null ? '' : String(v); }

  function flattenFindings(report) {
    const rows = [];
    report.pages.forEach(page => {
      page.findings.forEach(f => {
        rows.push({
          FindingID: f.id,
          Guideline: f.guideline,
          Severity: f.severity,
          Category: f.category,
          PageURL: page.url,
          PageTitle: page.title || '',
          ElementType: f.elementType,
          ElementID: f.elementId,
          CSSSelector: f.selector,
          XPath: f.xpath,
          Description: f.description,
          Recommendation: f.recommendation
        });
      });
    });
    return rows;
  }

  function summaryStats(report) {
    const totals = { FAIL: 0, WARNING: 0, PASS: 0, INFO: 0 };
    report.pages.forEach(p => {
      totals.FAIL += p.summary.FAIL || 0;
      totals.WARNING += p.summary.WARNING || 0;
      totals.PASS += p.summary.PASS || 0;
      totals.INFO += p.summary.INFO || 0;
    });
    const scored = totals.FAIL + totals.WARNING + totals.PASS;
    const complianceScore = scored === 0 ? 100 : Math.round((totals.PASS / scored) * 100);
    const totalFindings = totals.FAIL + totals.WARNING + totals.PASS + totals.INFO;
    return { ...totals, totalFindings, complianceScore };
  }

  /* ---------------------------------- CSV ---------------------------------- */

  function csvEscape(v) {
    const s = safeStr(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportCSV(report) {
    const rows = flattenFindings(report);
    let csv;
    if (window.Papa) {
      csv = window.Papa.unparse(rows);
    } else {
      const headers = Object.keys(rows[0] || { FindingID: '' });
      csv = [headers.join(',')]
        .concat(rows.map(r => headers.map(h => csvEscape(r[h])).join(',')))
        .join('\n');
    }
    download(`wcag141-report-${Date.now()}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  }

  /* ---------------------------------- XLSX ---------------------------------- */

  function exportXLSX(report) {
    const rows = flattenFindings(report);
    if (window.XLSX) {
      const ws = window.XLSX.utils.json_to_sheet(rows);
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, 'Findings');
      const stats = summaryStats(report);
      const summaryRows = [
        { Metric: 'Website URL', Value: report.siteUrl },
        { Metric: 'Audit Date', Value: report.auditDate },
        { Metric: 'Total Pages Scanned', Value: report.pages.length },
        { Metric: 'Total Findings', Value: stats.totalFindings },
        { Metric: 'Compliance Score', Value: `${stats.complianceScore}%` },
        { Metric: 'Errors (FAIL)', Value: stats.FAIL },
        { Metric: 'Warnings', Value: stats.WARNING },
        { Metric: 'Passed', Value: stats.PASS },
        { Metric: 'Info', Value: stats.INFO }
      ];
      const summarySheet = window.XLSX.utils.json_to_sheet(summaryRows);
      window.XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');
      window.XLSX.writeFile(wb, `wcag141-report-${Date.now()}.xlsx`);
      return;
    }
    // Fallback: Excel-compatible HTML table saved with an .xls extension.
    // Excel/Google Sheets both open this format without any external library.
    const headers = Object.keys(rows[0] || { FindingID: '' });
    const tableRows = rows.map(r => `<tr>${headers.map(h => `<td>${safeStr(r[h]).replace(/</g, '&lt;')}</td>`).join('')}</tr>`).join('');
    const html = `
      <html><head><meta charset="UTF-8"></head><body>
      <table border="1">
        <tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>
        ${tableRows}
      </table></body></html>`;
    download(`wcag141-report-${Date.now()}.xls`, new Blob([html], { type: 'application/vnd.ms-excel' }));
  }

  /* ---------------------------------- JSON ---------------------------------- */

  function exportJSON(report) {
    const stats = summaryStats(report);
    const payload = {
      websiteUrl: report.siteUrl,
      auditDate: report.auditDate,
      totalPagesScanned: report.pages.length,
      totalFindings: stats.totalFindings,
      complianceScore: stats.complianceScore,
      summary: stats,
      pages: report.pages.map(p => ({
        url: p.url,
        title: p.title,
        summary: p.summary,
        findings: p.findings
      }))
    };
    download(`wcag141-report-${Date.now()}.json`, new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  }

  /* ---------------------------------- HTML ---------------------------------- */

  function buildHTMLReportString(report) {
    const stats = summaryStats(report);
    const sevColor = { FAIL: '#D32F2F', WARNING: '#B5720A', PASS: '#1E7E34', INFO: '#1565C0' };

    const pagesHtml = report.pages.map(page => {
      if (page.skipped) {
        return `
      <section class="page-block page-skipped">
        <h3>${page.title ? page.title.replace(/</g, '&lt;') : page.url} — <span style="color:${sevColor.INFO}">SKIPPED</span></h3>
        <p class="page-url">${page.url}</p>
        <p>${(page.error || 'Skipped: outside the target website.').replace(/</g, '&lt;')}</p>
      </section>`;
      }
      return `
      <section class="page-block">
        <h3>${page.title ? page.title.replace(/</g, '&lt;') : page.url}</h3>
        <p class="page-url">${page.url}</p>
        ${page.screenshot ? `<img class="page-shot" src="${page.screenshot}" alt="Screenshot of ${page.url}" />` : ''}
        <table>
          <thead><tr>
            <th>Severity</th><th>Category</th><th>Element</th><th>Selector</th>
            <th>Description</th><th>Recommendation</th>
          </tr></thead>
          <tbody>
            ${page.findings.map(f => `
              <tr>
                <td><span class="badge" style="background:${sevColor[f.severity]}">${f.severity}</span></td>
                <td>${f.category}</td>
                <td><code>${f.elementType}${f.elementId ? '#' + f.elementId : ''}</code></td>
                <td><code>${(f.selector || '').replace(/</g, '&lt;')}</code></td>
                <td>${(f.description || '').replace(/</g, '&lt;')}</td>
                <td>${(f.recommendation || '').replace(/</g, '&lt;')}</td>
              </tr>
              ${f.screenshot ? `<tr><td colspan="6"><img class="el-shot" src="${f.screenshot}" alt="Screenshot of failing element" /></td></tr>` : ''}
            `).join('')}
          </tbody>
        </table>
      </section>`;
    }).join('');

    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" />
<title>WCAG 1.4.1 Accessibility Report</title>
<style>
  body { font-family: -apple-system, Arial, sans-serif; margin: 0; padding: 32px; color: #1B2430; background: #F7F8FA; }
  h1 { margin-bottom: 4px; }
  .meta { color: #5B6472; font-size: 13px; margin-bottom: 24px; }
  .summary-grid { display: flex; gap: 12px; margin-bottom: 32px; flex-wrap: wrap; }
  .summary-card { background: #fff; border: 1px solid #DDE1E6; border-radius: 8px; padding: 14px 18px; min-width: 120px; }
  .summary-card .num { font-size: 26px; font-weight: 800; }
  .summary-card .lbl { font-size: 11px; color: #5B6472; text-transform: uppercase; }
  .page-block { background: #fff; border: 1px solid #DDE1E6; border-radius: 8px; padding: 18px; margin-bottom: 20px; }
  .page-url { color: #5B6472; font-size: 12px; margin-top: -6px; word-break: break-all; }
  .page-shot { max-width: 100%; border: 1px solid #DDE1E6; border-radius: 6px; margin: 10px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 10px; }
  th, td { border: 1px solid #DDE1E6; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #F0F2F5; }
  code { font-family: monospace; font-size: 11px; background: #F0F2F5; padding: 1px 4px; border-radius: 3px; }
  .badge { color: #fff; font-weight: 700; font-size: 10px; padding: 2px 6px; border-radius: 4px; }
  .el-shot { max-width: 320px; border: 1px solid #DDE1E6; border-radius: 4px; }
</style></head>
<body>
  <h1>WCAG 2.1 SC 1.4.1 — Accessibility Report</h1>
  <div class="meta">
    Website: ${report.siteUrl}<br/>
    Audit Date: ${report.auditDate}<br/>
    Pages Scanned: ${report.pages.length}
  </div>
  <div class="summary-grid">
    <div class="summary-card"><div class="num" style="color:${sevColor.FAIL}">${stats.FAIL}</div><div class="lbl">Errors</div></div>
    <div class="summary-card"><div class="num" style="color:${sevColor.WARNING}">${stats.WARNING}</div><div class="lbl">Warnings</div></div>
    <div class="summary-card"><div class="num" style="color:${sevColor.PASS}">${stats.PASS}</div><div class="lbl">Passed</div></div>
    <div class="summary-card"><div class="num" style="color:${sevColor.INFO}">${stats.INFO}</div><div class="lbl">Info</div></div>
    <div class="summary-card"><div class="num">${stats.complianceScore}%</div><div class="lbl">Compliance Score</div></div>
  </div>
  ${pagesHtml}
</body></html>`;
  }

  function exportHTML(report) {
    const html = buildHTMLReportString(report);
    download(`wcag141-report-${Date.now()}.html`, new Blob([html], { type: 'text/html;charset=utf-8;' }));
  }

  /* ---------------------------------- PDF ---------------------------------- */

  async function exportPDF(report) {
    if (window.jspdf && window.jspdf.jsPDF && window.html2canvas) {
      const container = document.createElement('div');
      container.style.position = 'fixed';
      container.style.left = '-9999px';
      container.style.width = '900px';
      container.innerHTML = buildHTMLReportString(report).match(/<body>([\s\S]*)<\/body>/)[1];
      document.body.appendChild(container);

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF('p', 'pt', 'a4');
      const canvas = await window.html2canvas(container, { scale: 1.3, useCORS: true });
      const imgData = canvas.toDataURL('image/jpeg', 0.85);
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const imgHeight = (canvas.height * pageWidth) / canvas.width;

      let heightLeft = imgHeight;
      let position = 0;
      pdf.addImage(imgData, 'JPEG', 0, position, pageWidth, imgHeight);
      heightLeft -= pageHeight;
      while (heightLeft > 0) {
        position = heightLeft - imgHeight;
        pdf.addPage();
        pdf.addImage(imgData, 'JPEG', 0, position, pageWidth, imgHeight);
        heightLeft -= pageHeight;
      }
      pdf.save(`wcag141-report-${Date.now()}.pdf`);
      container.remove();
      return;
    }

    // Fallback: open the HTML report in a new tab and invoke the print
    // dialog so the user can "Save as PDF" — no external library required.
    const html = buildHTMLReportString(report);
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (win) {
      win.addEventListener('load', () => setTimeout(() => win.print(), 400));
    } else {
      alert('Pop-up blocked. Please allow pop-ups to export a PDF, or use the HTML export instead.');
    }
  }

  /* ---------------------------------- Public API ---------------------------------- */

  async function exportReport(format, report) {
    switch (format) {
      case 'csv': return exportCSV(report);
      case 'xlsx': return exportXLSX(report);
      case 'json': return exportJSON(report);
      case 'html': return exportHTML(report);
      case 'pdf': return exportPDF(report);
      default: throw new Error(`Unknown export format: ${format}`);
    }
  }

  window.WCAG141Exporter = { exportReport };
})();
