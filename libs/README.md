# Optional vendor libraries

The extension works fully **without** any files in this folder — CSV, JSON,
HTML, XLSX (as an Excel-compatible `.xls`), and PDF (via the browser print
dialog) all have dependency-free fallbacks in `exporter.js`.

If you want the *enhanced* export experience (a native `.xlsx` workbook and a
directly-generated `.pdf` with embedded screenshots), download the following
files and place them in this folder with these exact names. Chrome extensions
cannot load scripts from a remote CDN due to Manifest V3's content security
policy, so the files must be bundled locally.

| File                    | Library    | Suggested source                                                   |
|--------------------------|-----------|----------------------------------------------------------------------|
| `papaparse.min.js`       | PapaParse | https://www.npmjs.com/package/papaparse (dist build)                 |
| `xlsx.full.min.js`       | SheetJS   | https://www.npmjs.com/package/xlsx (dist/xlsx.full.min.js)           |
| `jspdf.umd.min.js`       | jsPDF     | https://www.npmjs.com/package/jspdf (dist/jspdf.umd.min.js)          |
| `html2canvas.min.js`     | html2canvas | https://www.npmjs.com/package/html2canvas (dist/html2canvas.min.js) |

Steps:

1. `npm pack papaparse xlsx jspdf html2canvas` (or download each package)
2. Extract each package's minified `dist` build
3. Copy/rename the four files into this `libs/` folder
4. Reload the unpacked extension in `chrome://extensions`

`sidepanel.html` loads each script with `onerror="this.remove()"`, so missing
files are silently skipped and the fallback exporters take over — nothing
breaks if you skip this step.
