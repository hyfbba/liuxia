import { describe, expect, it } from 'vitest';
import { buildXlsxBytes, type ExcelSheetSpec } from '../excelExport';

function extractStoredZipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 4 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break; // stop at Central Directory (0x02014b50)
    const method = view.getUint16(offset + 8, true);
    expect(method).toBe(0);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const content = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
    entries.set(name, content);
    offset = dataStart + compSize;
  }

  return entries;
}

describe('formal enterprise OOXML .xlsx generator (zero server storage)', () => {
  it('generates a formal corporate multi-sheet .xlsx workbook with masthead, formulas, number formats, print setup, and XML escaping', () => {
    const sheets: ExcelSheetSpec[] = [
      {
        name: '实时访客画像明细',
        title: '流匣平台实时访客画像明细表',
        subtitle: '报表编号：LX-VIS-20261231   ｜   统计日期：2026-12-31   ｜   制表单位：流匣运营管理平台',
        showTotals: true,
        columns: [
          { header: '编号', width: 10, align: 'center', format: 'int' },
          { header: '访问时间', width: 22, align: 'center' },
          { header: '归属省份与运营商' },
          { header: '停留秒数', format: 'int', aggregate: 'sum' },
          { header: '状态', align: 'center', semanticStatus: true },
          { header: '备注与路径' }
        ],
        rows: [
          [1, '2026-12-28 19:20:00', '广东省 · 深圳市 · 中国电信', 46, '正常', '首页 & <测试> "引号" \x00控制符'],
          [2, '2026-12-28 19:21:10', '北京市 · 中国联通', 120, '预警', '打开网页互传工作台']
        ]
      },
      {
        name: '各省地域分布:测试/非法*字符',
        columns: [
          { header: '省份' },
          { header: '独立访客', format: 'int', aggregate: 'sum' }
        ],
        rows: [['广东省', 25]]
      }
    ];

    const bytes = buildXlsxBytes(sheets);
    expect(bytes.byteLength).toBeGreaterThan(1500);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    const eocdOffset = bytes.byteLength - 22;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);

    const files = extractStoredZipEntries(bytes);
    expect(files.has('[Content_Types].xml')).toBe(true);
    expect(files.has('_rels/.rels')).toBe(true);
    expect(files.has('docProps/core.xml')).toBe(true);
    expect(files.has('docProps/app.xml')).toBe(true);
    expect(files.has('xl/workbook.xml')).toBe(true);
    expect(files.has('xl/_rels/workbook.xml.rels')).toBe(true);
    expect(files.has('xl/styles.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet2.xml')).toBe(true);

    const workbookXml = files.get('xl/workbook.xml')!;
    expect(workbookXml).toContain('实时访客画像明细');
    expect(workbookXml).not.toContain('各省地域分布:测试/非法*字符');
    expect(workbookXml).toContain('_xlnm.Print_Titles');

    const sheet1 = files.get('xl/worksheets/sheet1.xml')!;
    // Formal layout: Row 1 title, Row 2 metadata, Row 3 spacer, Row 4 header -> ySplit="4"
    expect(sheet1).toContain('ySplit="4"');
    expect(sheet1).toContain('state="frozen"');
    expect(sheet1).toContain('<autoFilter ref="A4:F6"/>');
    expect(sheet1).toContain('<mergeCell ref="A1:F1"/>');
    expect(sheet1).toContain('<mergeCell ref="A2:F2"/>');
    // Totals row formula SUM(D5:D6)
    expect(sheet1).toContain('<f>SUM(D5:D6)</f>');
    // Semantic status cells (20=OK, 21=Warn)
    expect(sheet1).toContain('s="20"');
    expect(sheet1).toContain('s="21"');
    // Print setup & landscape orientation for 6+ columns
    expect(sheet1).toContain('orientation="landscape"');
    expect(sheet1).toContain('fitToWidth="1"');
    // Numeric cells typed as numeric & XML escaping
    expect(sheet1).toContain('t="n"><v>46</v>');
    expect(sheet1).toContain('首页 &amp; &lt;测试&gt; &quot;引号&quot; 控制符');
    expect(sheet1).not.toContain('\x00');

    const stylesXml = files.get('xl/styles.xml')!;
    expect(stylesXml).toContain('微软雅黑');
    expect(stylesXml).toContain('1B365D'); // Institutional navy header
    expect(stylesXml).toContain('#,##0');
    expect(stylesXml).toContain('style="double"');
  });
});
