/**
 * Pure-browser formal enterprise OOXML (.xlsx) workbook generator.
 * Runs 100% locally in client memory (0 bytes ever sent to or stored on the server).
 * Produces Microsoft Excel & WPS Office native formal corporate reports with:
 * - Executive masthead (15pt navy title + formal metadata ledger bar + breathing spacer)
 * - Deep institutional navy (#1B365D) frozen header with autoFilter & print-repeat titles
 * - Explicit column alignment, native Excel number formats (#,##0 / #,##0.00 / 0.0%),
 *   restrained corporate semantic status pills, and accounting double-border =SUM() totals rows
 * - A4 auto-fit print setup, footer pagination, and standard docProps metadata
 */

export type ExcelCellValue = string | number | boolean | null | undefined;
export type ExcelAlign = 'left' | 'center' | 'right';
export type ExcelNumFormat = 'text' | 'int' | 'decimal' | 'percent' | 'percentInt';
export type ExcelAggregate = 'sum' | 'avg';

export interface ExcelColumnSpec {
  header: string;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  align?: ExcelAlign;
  format?: ExcelNumFormat;
  semanticStatus?: boolean;
  aggregate?: ExcelAggregate;
}

export interface ExcelSheetSpec {
  name: string;
  title?: string;
  subtitle?: string;
  footnote?: string;
  showTotals?: boolean;
  totalsLabel?: string;
  orientation?: 'landscape' | 'portrait';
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
      const w = visualTextWidth(String(val)) + 4;
      if (w > best) best = w;
    }
    const minW = col.minWidth ?? 11;
    const maxW = col.maxWidth ?? 48;
    return Math.round(Math.min(maxW, Math.max(minW, best)) * 10) / 10;
  });
}

function todayCSTStamp(): string {
  const now = new Date(Date.now() + 8 * 3600_000);
  return now.toISOString().slice(0, 10);
}

function classifySemanticStyle(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (/^(正常|通过|合规|已发布|已解决|已修复|已回复|发送成功|生效中|在线|优秀|良好)$/.test(t)) {
    return 20; // Status OK
  }
  if (/^(预警|警告|待处理|待排查|待验证|灰度中|已忽略|关注|轻微|一般)$/.test(t)) {
    return 21; // Status Warn
  }
  if (/^(异常|严重|致命|高危|错误|已下线|已封禁|发送失败|失败|阻断)$/.test(t)) {
    return 22; // Status Danger
  }
  return null;
}

/**
 * Style indices (0..25):
 *  0: default
 *  1: Table Header (Deep Institutional Navy #1B365D, White 10pt Bold, Center)
 *  2/3: Body Left (White / #F8FAFC Zebra)
 *  4/5: Body Center (White / #F8FAFC Zebra)
 *  6/7: Body Right Integer #,##0 (White / Zebra)
 *  8/9: Body Right Decimal #,##0.00 (White / Zebra)
 * 10/11: Body Right Percent 0.0"%" (White / Zebra)
 * 12/13: Body Right Plain Text (White / Zebra)
 * 14: Main Report Masthead Title (15pt Bold #0F2942, medium navy bottom border)
 * 15: Formal Metadata Ledger Strip (9pt #475569 on #F1F5F9)
 * 16: Totals Row Label (10pt Bold #0F2942 on #EBF1F6, double bottom accounting border)
 * 17: Totals Row Integer #,##0
 * 18: Totals Row Decimal #,##0.00
 * 19: Totals Row Percent 0.0"%"
 * 20: Semantic Status OK (#166534 on #ECFDF5)
 * 21: Semantic Status Warn (#92400E on #FFFBEB)
 * 22: Semantic Status Danger (#991B1B on #FEF2F2)
 * 23: Formal Footnote (8.5pt #64748B, borderless)
 * 24/25: Body Right Integer Percent 0"%" (White / Zebra)
 */
function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="4">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="#,##0.00"/>
    <numFmt numFmtId="166" formatCode="0.0&quot;%&quot;"/>
    <numFmt numFmtId="167" formatCode="0&quot;%&quot;"/>
  </numFmts>
  <fonts count="9">
    <font><sz val="10"/><color rgb="FF1E293B"/><name val="微软雅黑"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
    <font><b/><sz val="15"/><color rgb="FF0F2942"/><name val="微软雅黑"/></font>
    <font><sz val="9"/><color rgb="FF475569"/><name val="微软雅黑"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F2942"/><name val="微软雅黑"/></font>
    <font><b/><sz val="9.5"/><color rgb="FF166534"/><name val="微软雅黑"/></font>
    <font><b/><sz val="9.5"/><color rgb="FF92400E"/><name val="微软雅黑"/></font>
    <font><b/><sz val="9.5"/><color rgb="FF991B1B"/><name val="微软雅黑"/></font>
    <font><sz val="8.5"/><color rgb="FF64748B"/><name val="微软雅黑"/></font>
  </fonts>
  <fills count="10">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1B365D"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEBF1F6"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF2F2"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="6">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FF2C4A74"/></left>
      <right style="thin"><color rgb="FF2C4A74"/></right>
      <top style="medium"><color rgb="FF0F2942"/></top>
      <bottom style="medium"><color rgb="FF0F2942"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left/><right/><top/>
      <bottom style="medium"><color rgb="FF1B365D"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left/><right/><top/>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FF1B365D"/></top>
      <bottom style="double"><color rgb="FF1B365D"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="26">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="166" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="166" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="4" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="5" borderId="4" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="6" borderId="5" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="4" fillId="6" borderId="5" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="4" fillId="6" borderId="5" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="166" fontId="4" fillId="6" borderId="5" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="8" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="7" fillId="9" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="8" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="167" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="167" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;
}

function numericStyleId(col: ExcelColumnSpec, val: number, isOdd: boolean): number {
  if (col.format === 'percent') return isOdd ? 11 : 10;
  if (col.format === 'percentInt') return isOdd ? 25 : 24;
  if (col.format === 'decimal') return isOdd ? 9 : 8;
  if (col.format === 'int') return isOdd ? 7 : 6;
  if (col.align === 'center') return isOdd ? 5 : 4;
  return Number.isInteger(val) ? (isOdd ? 7 : 6) : (isOdd ? 9 : 8);
}

function textStyleId(col: ExcelColumnSpec, text: string, isOdd: boolean): number {
  if (col.semanticStatus) {
    const sem = classifySemanticStyle(text);
    if (sem !== null) return sem;
  }
  if (col.align === 'center') return isOdd ? 5 : 4;
  if (col.align === 'right') return isOdd ? 13 : 12;
  return isOdd ? 3 : 2;
}

interface BuiltWorksheet {
  xml: string;
  headerRowNum: number;
}

function buildWorksheetXml(sheet: ExcelSheetSpec): BuiltWorksheet {
  const colCount = Math.max(1, sheet.columns.length);
  const widths = computeColWidths(sheet);
  const hasTitle = Boolean(sheet.title && sheet.title.trim());
  const metaText = hasTitle
    ? (sheet.subtitle?.trim() ||
        `统计日期：${todayCSTStamp()}   ｜   制表单位：流匣运营管理平台   ｜   时间口径：北京时间（UTC+8）`)
    : '';
  // Formal document layout: Row 1 Main Title, Row 2 Metadata Ledger, Row 3 Spacer, Row 4 Table Header
  const headerRowNum = hasTitle ? 4 : 1;
  const dataStartRow = headerRowNum + 1;
  const dataEndRow = headerRowNum + sheet.rows.length;
  const lastCol = colLetter(colCount - 1);

  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const rowChunks: string[] = [];
  const merges: string[] = [];

  if (hasTitle) {
    const titleCells: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const ref = `${colLetter(c)}1`;
      if (c === 0) {
        titleCells.push(
          `<c r="${ref}" s="14" t="inlineStr"><is><t>${escapeXml(sheet.title!.trim())}</t></is></c>`
        );
      } else {
        titleCells.push(`<c r="${ref}" s="14"/>`);
      }
    }
    rowChunks.push(`<row r="1" ht="36" customHeight="1">${titleCells.join('')}</row>`);
    if (colCount > 1) merges.push(`A1:${lastCol}1`);

    const metaCells: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const ref = `${colLetter(c)}2`;
      if (c === 0) {
        metaCells.push(
          `<c r="${ref}" s="15" t="inlineStr"><is><t xml:space="preserve">${escapeXml(metaText)}</t></is></c>`
        );
      } else {
        metaCells.push(`<c r="${ref}" s="15"/>`);
      }
    }
    rowChunks.push(`<row r="2" ht="22" customHeight="1">${metaCells.join('')}</row>`);
    if (colCount > 1) merges.push(`A2:${lastCol}2`);

    // Row 3 clean breathing spacer
    rowChunks.push(`<row r="3" ht="8" customHeight="1"/>`);
  }

  // Table header row
  const headerCells = sheet.columns
    .map((col, c) => {
      const ref = `${colLetter(c)}${headerRowNum}`;
      return `<c r="${ref}" s="1" t="inlineStr"><is><t>${escapeXml(col.header)}</t></is></c>`;
    })
    .join('');
  rowChunks.push(`<row r="${headerRowNum}" ht="28" customHeight="1">${headerCells}</row>`);

  // Data rows
  sheet.rows.forEach((row, rIdx) => {
    const rowNum = dataStartRow + rIdx;
    const isOdd = rIdx % 2 === 1;
    let maxLines = 1;
    const cells = sheet.columns
      .map((col, c) => {
        const ref = `${colLetter(c)}${rowNum}`;
        const rawVal = row[c];
        if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          const styleId = numericStyleId(col, rawVal, isOdd);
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
        const styleId = textStyleId(col, text, isOdd);
        return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
      })
      .join('');
    const rowHeight = Math.min(76, Math.max(24, maxLines * 17 + 7));
    rowChunks.push(`<row r="${rowNum}" ht="${rowHeight}" customHeight="1">${cells}</row>`);
  });

  let cursorRow = dataEndRow;

  // Optional accounting-style Totals row with real native Excel =SUM()/=AVERAGE() formulas
  if (sheet.showTotals && sheet.rows.length > 0) {
    cursorRow += 1;
    const totalsLabel = sheet.totalsLabel || '合计';
    const totalsCells = sheet.columns
      .map((col, c) => {
        const colL = colLetter(c);
        const ref = `${colL}${cursorRow}`;
        if (c === 0) {
          return `<c r="${ref}" s="16" t="inlineStr"><is><t>${escapeXml(totalsLabel)}</t></is></c>`;
        }
        if (col.aggregate === 'sum' || col.aggregate === 'avg') {
          const fn = col.aggregate === 'avg' ? 'AVERAGE' : 'SUM';
          const styleId =
            col.format === 'percent' ? 19 : col.format === 'decimal' || col.aggregate === 'avg' ? 18 : 17;
          return `<c r="${ref}" s="${styleId}"><f>${fn}(${colL}${dataStartRow}:${colL}${dataEndRow})</f></c>`;
        }
        return `<c r="${ref}" s="16"/>`;
      })
      .join('');
    rowChunks.push(`<row r="${cursorRow}" ht="26" customHeight="1">${totalsCells}</row>`);
  }

  // Formal footnote at bottom when report has masthead
  const footnoteText =
    sheet.footnote?.trim() ||
    (hasTitle ? '说明：本报表由流匣管理平台本地导出生成，仅供内部运营核查与归档使用。' : '');
  if (footnoteText) {
    cursorRow += 1;
    rowChunks.push(`<row r="${cursorRow}" ht="8" customHeight="1"/>`);
    cursorRow += 1;
    const fnRef = `A${cursorRow}`;
    rowChunks.push(
      `<row r="${cursorRow}" ht="20" customHeight="1"><c r="${fnRef}" s="23" t="inlineStr"><is><t>${escapeXml(footnoteText)}</t></is></c></row>`
    );
    if (colCount > 1) merges.push(`A${cursorRow}:${lastCol}${cursorRow}`);
  }

  const freezeTopCell = `A${headerRowNum + 1}`;
  const mergeXml =
    merges.length > 0
      ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
      : '';
  const autoFilterXml = `<autoFilter ref="A${headerRowNum}:${lastCol}${Math.max(headerRowNum, dataEndRow)}"/>`;
  const orientation = sheet.orientation || (colCount >= 6 ? 'landscape' : 'portrait');

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <sheetViews>
    <sheetView showGridLines="1" workbookViewId="0">
      <pane ySplit="${headerRowNum}" topLeftCell="${freezeTopCell}" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="24"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowChunks.join('')}</sheetData>
  ${autoFilterXml}
  ${mergeXml}
  <printOptions horizontalCentered="1"/>
  <pageMargins left="0.5" right="0.5" top="0.65" bottom="0.65" header="0.3" footer="0.3"/>
  <pageSetup paperSize="9" orientation="${orientation}" fitToWidth="1" fitToHeight="0"/>
  <headerFooter><oddFooter>&amp;L流匣运营管理平台&amp;C第 &amp;P 页 / 共 &amp;N 页&amp;R&amp;D</oddFooter></headerFooter>
</worksheet>`;

  return { xml, headerRowNum };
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

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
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
  const builtSheets = safeSheets.map((s) => buildWorksheetXml(s));
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const docTitle = safeSheets[0].title?.trim() || '流匣运营数据报表';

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
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${sheetOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const workbookSheetsXml = sheetNames
    .map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  const printTitlesXml = sheetNames
    .map((name, i) => {
      const hr = builtSheets[i].headerRowNum;
      const escapedSheet = name.replace(/'/g, "''");
      return `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escapeXml(escapedSheet)}'!$${hr}:$${hr}</definedName>`;
    })
    .join('');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheetsXml}</sheets>
  <definedNames>${printTitlesXml}</definedNames>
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

  const corePropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(docTitle)}</dc:title>
  <dc:creator>流匣运营管理平台</dc:creator>
  <cp:lastModifiedBy>流匣运营管理平台</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`;

  const appPropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>流匣运营管理平台</Application>
</Properties>`;

  const entries: ZipInputEntry[] = [
    { path: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { path: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { path: 'docProps/core.xml', data: encoder.encode(corePropsXml) },
    { path: 'docProps/app.xml', data: encoder.encode(appPropsXml) },
    { path: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { path: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
    { path: 'xl/styles.xml', data: encoder.encode(buildStylesXml()) },
    ...builtSheets.map((b, i) => ({
      path: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(b.xml)
    }))
  ];

  return buildStoredZip(entries);
}

/**
 * Generates and downloads a formal corporate .xlsx workbook strictly inside the browser (0 bytes saved on server).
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
