/**
 * Pure-browser standard OOXML (.xlsx) workbook generator.
 * Runs 100% locally in client memory (0 bytes ever sent to or stored on the server).
 * Produces WPS Office & Microsoft Excel native workbooks with styled headers,
 * CJK-aware auto column widths, frozen top panes, zebra striping, borders, and autoFilter.
 */

export type ExcelCellValue = string | number | boolean | null | undefined;

export interface ExcelColumnSpec {
  header: string;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
}

export interface ExcelSheetSpec {
  name: string;
  title?: string;
  columns: ExcelColumnSpec[];
  rows: ExcelCellValue[][];
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(raw: string): string {
  // Strip illegal XML 1.0 control chars except \t (0x09), \n (0x0A), \r (0x0D)
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(raw: string, fallbackIndex: number, used: Set<string>): string {
  let name = (raw || `工作表${fallbackIndex}`)
    .replace(/[:\\/?*\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
  if (!name) name = `工作表${fallbackIndex}`;
  let candidate = name;
  let seq = 2;
  while (used.has(candidate)) {
    candidate = `${name.slice(0, 25)}_${seq++}`;
  }
  used.add(candidate);
  return candidate;
}

function colLetter(index0: number): string {
  let n = index0 + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function visualTextWidth(text: string): number {
  let maxLine = 0;
  for (const line of text.split(/\r?\n/)) {
    let w = 0;
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      w += code > 0x7f ? 2.15 : 1.12;
    }
    if (w > maxLine) maxLine = w;
  }
  return maxLine;
}

function computeColWidths(sheet: ExcelSheetSpec): number[] {
  return sheet.columns.map((col, idx) => {
    if (typeof col.width === 'number' && col.width > 0) {
      return col.width;
    }
    let best = visualTextWidth(col.header) + 5;
    for (const row of sheet.rows) {
      const val = row[idx];
      if (val === null || val === undefined) continue;
      const w = visualTextWidth(String(val)) + 3.5;
      if (w > best) best = w;
    }
    const minW = col.minWidth ?? 11;
    const maxW = col.maxWidth ?? 46;
    return Math.round(Math.min(maxW, Math.max(minW, best)) * 10) / 10;
  });
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="10"/><color rgb="FF1E293B"/><name val="微软雅黑"/></font>
    <font><b/><sz val="10.5"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
    <font><b/><sz val="12.5"/><color rgb="FF0F172A"/><name val="微软雅黑"/></font>
    <font><sz val="9.5"/><color rgb="FF64748B"/><name val="微软雅黑"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FF1E3A5F"/></left>
      <right style="thin"><color rgb="FF1E3A5F"/></right>
      <top style="thin"><color rgb="FF1E3A5F"/></top>
      <bottom style="thin"><color rgb="FF1E3A5F"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;
}

function buildWorksheetXml(sheet: ExcelSheetSpec): string {
  const colCount = Math.max(1, sheet.columns.length);
  const widths = computeColWidths(sheet);
  const hasTitle = Boolean(sheet.title && sheet.title.trim());
  const headerRowNum = hasTitle ? 2 : 1;
  const lastCol = colLetter(colCount - 1);
  const lastRowNum = headerRowNum + sheet.rows.length;

  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const rowChunks: string[] = [];

  if (hasTitle) {
    const titleCells: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const ref = `${colLetter(c)}1`;
      if (c === 0) {
        titleCells.push(
          `<c r="${ref}" s="6" t="inlineStr"><is><t>${escapeXml(sheet.title!.trim())}</t></is></c>`
        );
      } else {
        titleCells.push(`<c r="${ref}" s="6"/>`);
      }
    }
    rowChunks.push(`<row r="1" ht="30" customHeight="1">${titleCells.join('')}</row>`);
  }

  // Header row
  const headerCells = sheet.columns
    .map((col, c) => {
      const ref = `${colLetter(c)}${headerRowNum}`;
      return `<c r="${ref}" s="1" t="inlineStr"><is><t>${escapeXml(col.header)}</t></is></c>`;
    })
    .join('');
  rowChunks.push(`<row r="${headerRowNum}" ht="26" customHeight="1">${headerCells}</row>`);

  // Data rows with zebra striping & crisp heights
  sheet.rows.forEach((row, rIdx) => {
    const rowNum = headerRowNum + 1 + rIdx;
    const isOdd = rIdx % 2 === 1;
    let maxLines = 1;
    const cells = sheet.columns
      .map((_, c) => {
        const ref = `${colLetter(c)}${rowNum}`;
        const rawVal = row[c];
        if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          const styleId = isOdd ? 5 : 4;
          return `<c r="${ref}" s="${styleId}" t="n"><v>${rawVal}</v></c>`;
        }
        const text =
          rawVal === null || rawVal === undefined
            ? ''
            : typeof rawVal === 'boolean'
              ? rawVal
                ? '是'
                : '否'
              : String(rawVal);
        const lines = text.split(/\r?\n/).length;
        if (lines > maxLines) maxLines = lines;
        const styleId = isOdd ? 3 : 2;
        return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
      })
      .join('');
    const rowHeight = Math.min(72, Math.max(22, maxLines * 17 + 5));
    rowChunks.push(`<row r="${rowNum}" ht="${rowHeight}" customHeight="1">${cells}</row>`);
  });

  const freezeTopCell = `A${headerRowNum + 1}`;
  const mergeXml = hasTitle
    ? `<mergeCells count="1"><mergeCell ref="A1:${lastCol}1"/></mergeCells>`
    : '';
  const autoFilterXml = `<autoFilter ref="A${headerRowNum}:${lastCol}${Math.max(headerRowNum, lastRowNum)}"/>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="${headerRowNum}" topLeftCell="${freezeTopCell}" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="22"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowChunks.join('')}</sheetData>
  ${autoFilterXml}
  ${mergeXml}
</worksheet>`;
}

interface ZipInputEntry {
  path: string;
  data: Uint8Array;
}

function buildStoredZip(entries: ZipInputEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const data = entry.data;
    const checksum = crc32(data);

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // store (no compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // store
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, data);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

export function buildXlsxBytes(sheets: ExcelSheetSpec[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: '数据表', columns: [{ header: '内容' }], rows: [] }];
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const sheetNames = safeSheets.map((s, i) => sanitizeSheetName(s.name, i + 1, usedNames));

  const sheetOverrides = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookSheetsXml = sheetNames
    .map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheetsXml}</sheets>
</workbook>`;

  const workbookRelsEntries = [
    ...safeSheets.map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ),
    `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  ].join('');

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRelsEntries}
</Relationships>`;

  const entries: ZipInputEntry[] = [
    { path: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { path: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { path: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { path: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
    { path: 'xl/styles.xml', data: encoder.encode(buildStylesXml()) },
    ...safeSheets.map((s, i) => ({
      path: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(buildWorksheetXml(s))
    }))
  ];

  return buildStoredZip(entries);
}

/**
 * Generates and downloads a formatted .xlsx file strictly inside the browser (0 bytes saved on server).
 */
export function downloadXlsxWorkbook(fileName: string, sheets: ExcelSheetSpec[]): void {
  const bytes = buildXlsxBytes(sheets);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
