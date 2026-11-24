export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number;
}

function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Exports tabular data to an Excel-compatible SpreadsheetML (.xls) file
 * that opens cleanly in Microsoft Excel, LibreOffice Calc, and Google Sheets.
 */
export function exportToExcel<T>(
  filenameBase: string,
  sheetTitle: string,
  columns: ExportColumn<T>[],
  rows: T[]
): void {
  const safeSheet = escapeXml(sheetTitle.slice(0, 31) || 'Gladmann_Export');
  const headerXml = `<Row>${columns
    .map(
      (col) =>
        `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(col.header)}</Data></Cell>`
    )
    .join('')}</Row>`;

  const rowsXml = rows
    .map((row) => {
      const cells = columns
        .map((col) => {
          const val = col.value(row);
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<Cell><Data ss:Type="Number">${val}</Data></Cell>`;
          }
          return `<Cell><Data ss:Type="String">${escapeXml(val)}</Data></Cell>`;
        })
        .join('');
      return `<Row>${cells}</Row>`;
    })
    .join('');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Header">
   <Font ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#0B192C" ss:Pattern="Solid"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="${safeSheet}">
  <Table>
   ${headerXml}
   ${rowsXml}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filenameBase.replace(/[^a-zA-Z0-9_-]/g, '_')}.xls`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface PrintableDocumentOptions {
  format: 'docket' | 'invoice';
  title: string;
  docRef: string;
  subtitle?: string;
  issuedAt?: string;
  issuedBy?: string;
  meta: Array<{ label: string; value: string }>;
  columns: Array<{ header: string; align?: 'left' | 'right' }>;
  rows: Array<Array<string | number>>;
  totals?: Array<{ label: string; value: string; emphasis?: boolean }>;
  footerNote?: string;
}

/**
 * Renders and triggers native browser print using a hidden iframe (no window.open popup).
 */
export function printDocument(options: PrintableDocumentOptions): void {
  const isDocket = options.format === 'docket';
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const metaHtml = options.meta
    .map(
      (m) =>
        `<div class="meta-row"><span class="meta-label">${escapeHtml(m.label)}:</span> <span class="meta-val">${escapeHtml(m.value)}</span></div>`
    )
    .join('');

  const headHtml = `<tr>${options.columns
    .map(
      (c) =>
        `<th style="text-align:${c.align || 'left'}">${escapeHtml(c.header)}</th>`
    )
    .join('')}</tr>`;

  const bodyHtml = options.rows
    .map(
      (r) =>
        `<tr>${r
          .map((cell, idx) => {
            const align = options.columns[idx]?.align || 'left';
            return `<td style="text-align:${align}">${escapeHtml(cell)}</td>`;
          })
          .join('')}</tr>`
    )
    .join('');

  const totalsHtml = (options.totals || [])
    .map(
      (t) =>
        `<div class="total-row ${t.emphasis ? 'emphasis' : ''}"><span>${escapeHtml(
          t.label
        )}</span><span class="mono">${escapeHtml(t.value)}</span></div>`
    )
    .join('');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(options.title)} - ${escapeHtml(options.docRef)}</title>
<style>
  @page { size: ${isDocket ? '80mm auto' : 'A4'}; margin: ${isDocket ? '6mm' : '16mm'}; }
  body {
    font-family: ${isDocket ? "'JetBrains Mono', 'Courier New', monospace" : "'Plus Jakarta Sans', Arial, sans-serif"};
    color: #0B192C;
    margin: 0;
    padding: 0;
    font-size: ${isDocket ? '11px' : '12px'};
    line-height: 1.45;
  }
  .wrap { max-width: ${isDocket ? '300px' : '780px'}; margin: 0 auto; }
  .brand { text-align: ${isDocket ? 'center' : 'left'}; border-bottom: 2px solid #0B192C; padding-bottom: 10px; margin-bottom: 12px; display: ${isDocket ? 'block' : 'flex'}; justify-content: space-between; align-items: flex-end; }
  .brand h1 { margin: 0; font-size: ${isDocket ? '16px' : '22px'}; letter-spacing: 0.03em; }
  .brand .sub { font-size: 10px; color: #475569; margin-top: 2px; }
  .doc-title { font-size: ${isDocket ? '13px' : '15px'}; font-weight: 700; margin: 8px 0 4px; text-transform: uppercase; letter-spacing: 0.05em; }
  .meta { display: ${isDocket ? 'block' : 'grid'}; grid-template-columns: 1fr 1fr; gap: 4px 16px; margin-bottom: 12px; padding: 8px 10px; background: #F8F9FA; border: 1px solid #E2E8F0; }
  .meta-row { font-size: 11px; }
  .meta-label { color: #64748B; }
  .meta-val { font-weight: 600; color: #0B192C; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; }
  th { border-bottom: 1.5px solid #0B192C; padding: 6px 4px; font-size: 10px; text-transform: uppercase; color: #475569; }
  td { border-bottom: 1px solid #E2E8F0; padding: 6px 4px; vertical-align: top; font-size: ${isDocket ? '10.5px' : '11.5px'}; }
  .totals { margin-top: 10px; border-top: 1.5px solid #0B192C; padding-top: 8px; }
  .total-row { display: flex; justify-content: space-between; padding: 3px 0; font-size: 11.5px; }
  .total-row.emphasis { font-weight: 700; font-size: ${isDocket ? '13px' : '14px'}; border-top: 1px dashed #CBD5E1; margin-top: 4px; padding-top: 6px; }
  .mono { font-family: 'JetBrains Mono', monospace; font-variant-numeric: tabular-nums; }
  .footer { margin-top: 18px; padding-top: 10px; border-top: 1px dashed #CBD5E1; font-size: 10px; color: #64748B; text-align: ${isDocket ? 'center' : 'left'}; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div>
        <h1>GLADMANN HOTEL</h1>
        <div class="sub">Victoria Island, Lagos · Africa/Lagos (WAT) · NGN (₦)</div>
      </div>
      <div style="text-align:${isDocket ? 'center' : 'right'}; margin-top:${isDocket ? '6px' : '0'}">
        <div class="doc-title">${escapeHtml(options.title)}</div>
        <div class="mono" style="font-size:11px;font-weight:700">${escapeHtml(options.docRef)}</div>
      </div>
    </div>
    ${options.subtitle ? `<p style="margin:0 0 8px;font-size:11px;color:#475569">${escapeHtml(options.subtitle)}</p>` : ''}
    <div class="meta">${metaHtml}</div>
    <table>
      <thead>${headHtml}</thead>
      <tbody>${bodyHtml}</tbody>
    </table>
    ${totalsHtml ? `<div class="totals">${totalsHtml}</div>` : ''}
    <div class="footer">
      <div>Issued: ${escapeHtml(options.issuedAt || new Date().toLocaleString('en-NG', { timeZone: 'Africa/Lagos' }))}${options.issuedBy ? ` · Staff: ${escapeHtml(options.issuedBy)}` : ''}</div>
      ${options.footerNote ? `<div style="margin-top:4px">${escapeHtml(options.footerNote)}</div>` : ''}
    </div>
  </div>
</body>
</html>`;

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1500);
  }, 120);
}

export interface ShiftSummaryCategorySection {
  categoryName: string;
  items: Array<{ description: string; qty: number; amountNgn: number }>;
  categoryTotalNgn: number;
}

export interface PrintableShiftSummaryOptions {
  format: 'invoice' | 'docket';
  hotelName: string;
  address: string;
  phone: string;
  email: string;
  point: string;
  user: string;
  dateRange: string;
  costCenter: string;
  salesCategories: ShiftSummaryCategorySection[];
  netSalesNgn: number;
  others: Array<{ description: string; qty: number; amountNgn: number }>;
  receipts: Array<{ description: string; qty: number; amountNgn: number }>;
  totalReceiptsNgn: number;
  netReceiptsNgn: number;
  reconciliationDiffNgn: number;
  generatedBy: string;
}

function fmt2Dec(n: number): string {
  const safe = Number.isFinite(n) ? n : 0;
  return new Intl.NumberFormat('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function printShiftSummary(opt: PrintableShiftSummaryOptions): void {
  const isDocket = opt.format === 'docket';
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const logoSvg = `<svg width="${isDocket ? '34' : '46'}" height="${isDocket ? '34' : '46'}" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0">
    <rect x="2" y="2" width="60" height="60" rx="10" fill="#0B192C"/>
    <rect x="6" y="6" width="52" height="52" rx="7" fill="none" stroke="#C59B43" stroke-width="2"/>
    <path d="M22 44V20h20v5H27v5h12v5H27v4h15v5H22z" fill="#C59B43"/>
    <circle cx="44" cy="20" r="3" fill="#FFFFFF"/>
  </svg>`;

  const categoryHtml = opt.salesCategories
    .map((cat) => {
      const itemRows = cat.items
        .map(
          (item, idx) => `<tr>
            <td class="indent">${escapeHtml(item.description)}</td>
            <td class="num">${item.qty}</td>
            <td class="num ${idx === cat.items.length - 1 ? 'amount-rule' : ''}">${fmt2Dec(item.amountNgn)}</td>
            <td class="num"></td>
          </tr>`
        )
        .join('');
      return `
        <tr>
          <td colspan="4" class="cat-heading">${escapeHtml(cat.categoryName)}</td>
        </tr>
        ${itemRows}
        <tr class="cat-total-row">
          <td class="cat-total-label">TOTAL: ${escapeHtml(cat.categoryName.toUpperCase())}</td>
          <td></td>
          <td></td>
          <td class="num cat-total-val">${fmt2Dec(cat.categoryTotalNgn)}</td>
        </tr>
      `;
    })
    .join('');

  const othersRows =
    opt.others.length === 0
      ? `<tr><td class="indent muted" colspan="4">No discounts, voids, or returns recorded</td></tr>`
      : opt.others
          .map(
            (o) => `<tr>
              <td class="indent">${escapeHtml(o.description)}</td>
              <td class="num">${o.qty}</td>
              <td class="num">${fmt2Dec(o.amountNgn)}</td>
              <td class="num"></td>
            </tr>`
          )
          .join('');

  const receiptsRows = opt.receipts
    .map(
      (r, idx) => `<tr>
        <td class="indent">${escapeHtml(r.description)}</td>
        <td class="num">${r.qty}</td>
        <td class="num ${idx === opt.receipts.length - 1 ? 'amount-rule' : ''}">${fmt2Dec(r.amountNgn)}</td>
        <td class="num"></td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8"/>
<title>SHIFT SUMMARY - ${escapeHtml(opt.point)}</title>
<style>
  @page { size: ${isDocket ? '80mm auto' : 'A4'}; margin: ${isDocket ? '5mm' : '15mm'}; }
  body {
    font-family: 'Plus Jakarta Sans', Arial, sans-serif;
    color: #0B192C;
    margin: 0;
    padding: 0;
    font-size: ${isDocket ? '10px' : '11.5px'};
    line-height: 1.4;
  }
  .wrap { max-width: ${isDocket ? '290px' : '760px'}; margin: 0 auto; }
  .header { display: flex; align-items: flex-start; gap: 12px; }
  .hotel-name { font-size: ${isDocket ? '13px' : '18px'}; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; margin: 0; }
  .hotel-sub { font-size: ${isDocket ? '9px' : '10.5px'}; color: #334155; margin-top: 2px; }
  .report-title { text-align: center; font-size: ${isDocket ? '13px' : '17px'}; font-weight: 800; letter-spacing: 0.14em; margin: 12px 0 8px; text-transform: uppercase; }
  .divider { border-top: 2px solid #0B192C; margin: 6px 0 10px; }
  .meta-grid { display: grid; grid-template-columns: ${isDocket ? '1fr' : '1fr 1fr'}; gap: 4px 20px; margin-bottom: 12px; font-size: ${isDocket ? '9.5px' : '11px'}; }
  .meta-line { display: flex; gap: 6px; }
  .meta-k { font-weight: 800; min-width: 58px; color: #0B192C; }
  .meta-v { font-weight: 600; color: #1E293B; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th { border-top: 1.5px solid #0B192C; border-bottom: 1.5px solid #0B192C; padding: 6px 5px; font-size: ${isDocket ? '9.5px' : '11px'}; text-transform: uppercase; text-align: left; background: #F8FAFC; }
  th.num { text-align: right; }
  td { padding: 4px 5px; vertical-align: top; }
  td.num { text-align: right; font-family: 'JetBrains Mono', monospace; font-variant-numeric: tabular-nums; }
  td.indent { padding-left: 16px; }
  td.muted { color: #64748B; font-style: italic; }
  .cat-heading { font-weight: 800; text-decoration: underline; padding-top: 10px; color: #0B192C; font-size: ${isDocket ? '10.5px' : '12px'}; }
  .amount-rule { border-bottom: 1px solid #0B192C; }
  .cat-total-row td { padding-top: 5px; padding-bottom: 6px; }
  .cat-total-label { font-weight: 700; padding-left: 12px; }
  .cat-total-val { font-weight: 800; }
  .double-line-row td { padding-top: 8px; padding-bottom: 8px; font-weight: 800; font-size: ${isDocket ? '11px' : '12.5px'}; }
  .double-underline { border-top: 1px solid #0B192C; border-bottom: 4px double #0B192C; padding: 4px 0; }
  .recon-box { margin-top: 14px; padding: 8px 10px; border: 1px solid ${Math.abs(opt.reconciliationDiffNgn) < 1 ? '#CBD5E1' : '#DC2626'}; background: ${Math.abs(opt.reconciliationDiffNgn) < 1 ? '#F8FAFC' : '#FEF2F2'}; font-size: 10.5px; display: flex; justify-content: space-between; }
  .footer { margin-top: 16px; border-top: 1px dashed #CBD5E1; padding-top: 8px; font-size: 9.5px; color: #64748B; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      ${logoSvg}
      <div>
        <div class="hotel-name">${escapeHtml(opt.hotelName)}</div>
        <div class="hotel-sub">${escapeHtml(opt.address)}</div>
        <div class="hotel-sub">Tel: ${escapeHtml(opt.phone)} · Email: ${escapeHtml(opt.email)}</div>
      </div>
    </div>
    <div class="report-title">SHIFT SUMMARY</div>
    <div class="divider"></div>
    <div class="meta-grid">
      <div class="meta-line"><span class="meta-k">POINT:</span><span class="meta-v">${escapeHtml(opt.point)}</span></div>
      <div class="meta-line"><span class="meta-k">DATE:</span><span class="meta-v">${escapeHtml(opt.dateRange)}</span></div>
      <div class="meta-line"><span class="meta-k">USER:</span><span class="meta-v">${escapeHtml(opt.user)}</span></div>
      <div class="meta-line"><span class="meta-k">C.C.:</span><span class="meta-v">${escapeHtml(opt.costCenter)}</span></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th class="num">Quantity</th>
          <th class="num">Amount (₦)</th>
          <th class="num">Total (₦)</th>
        </tr>
      </thead>
      <tbody>
        ${categoryHtml || '<tr><td colspan="4" class="muted">No posted sales in selected period.</td></tr>'}
        <tr class="double-line-row">
          <td>NET SALES:</td>
          <td></td>
          <td></td>
          <td class="num double-underline">${fmt2Dec(opt.netSalesNgn)}</td>
        </tr>
        <tr>
          <td colspan="4" class="cat-heading">Others</td>
        </tr>
        ${othersRows}
        <tr>
          <td colspan="4" class="cat-heading">Receipts</td>
        </tr>
        ${receiptsRows || '<tr><td class="indent muted" colspan="4">No receipts settled in selected period.</td></tr>'}
        <tr class="cat-total-row">
          <td class="cat-total-label">TOTAL: RECEIPTS</td>
          <td></td>
          <td></td>
          <td class="num cat-total-val">${fmt2Dec(opt.totalReceiptsNgn)}</td>
        </tr>
        <tr class="double-line-row">
          <td>NET RECEIPTS:</td>
          <td></td>
          <td></td>
          <td class="num double-underline">${fmt2Dec(opt.netReceiptsNgn)}</td>
        </tr>
      </tbody>
    </table>
    <div class="recon-box">
      <span><strong>Reconciliation Check (NET SALES vs NET RECEIPTS):</strong> ${Math.abs(opt.reconciliationDiffNgn) < 1 ? 'BALANCED' : 'VARIANCE DETECTED'}</span>
      <span class="mono"><strong>Diff: ${fmt2Dec(opt.reconciliationDiffNgn)}</strong></span>
    </div>
    <div class="footer">
      <span>Generated: ${escapeHtml(new Date().toLocaleString('en-NG', { timeZone: 'Africa/Lagos' }))} WAT</span>
      <span>Prepared by: ${escapeHtml(opt.generatedBy)}</span>
    </div>
  </div>
</body>
</html>`;

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1500);
  }, 150);
}
