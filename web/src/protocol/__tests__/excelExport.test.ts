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

describe('pure-browser OOXML .xlsx generator (zero server storage)', () => {
  it('generates a valid multi-sheet .xlsx ZIP archive with frozen headers, autoFilter, CJK widths, and escaped XML', () => {
    const sheets: ExcelSheetSpec[] = [
      {
        name: '实时访客画像明细',
        title: '流匣后台 · 实时访客画像明细（纯本地浏览器生成）',
        columns: [
          { header: '编号', width: 10 },
          { header: '访问时间', width: 22 },
          { header: '归属省份与运营商' },
          { header: '停留秒数' },
          { header: '备注与路径' }
        ],
        rows: [
          [1, '2026-12-28 19:20:00', '广东省 · 深圳市 · 中国电信', 46, '首页 & <测试> "引号" \x00控制符'],
          [2, '2026-12-28 19:21:10', '北京市 · 中国联通', 120, '打开网页互传工作台']
        ]
      },
      {
        name: '各省地域分布:测试/非法*字符',
        columns: [
          { header: '省份' },
          { header: '独立访客' }
        ],
        rows: [['广东省', 25]]
      }
    ];

    const bytes = buildXlsxBytes(sheets);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    // ZIP Local File Header PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    // ZIP End of Central Directory signature near tail
    const eocdOffset = bytes.byteLength - 22;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);

    const files = extractStoredZipEntries(bytes);
    expect(files.has('[Content_Types].xml')).toBe(true);
    expect(files.has('_rels/.rels')).toBe(true);
    expect(files.has('xl/workbook.xml')).toBe(true);
    expect(files.has('xl/_rels/workbook.xml.rels')).toBe(true);
    expect(files.has('xl/styles.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet2.xml')).toBe(true);

    const workbookXml = files.get('xl/workbook.xml')!;
    expect(workbookXml).toContain('实时访客画像明细');
    // Illegal Excel sheet name chars (: / *) must be stripped
    expect(workbookXml).not.toContain('各省地域分布:测试/非法*字符');

    const sheet1 = files.get('xl/worksheets/sheet1.xml')!;
    // Frozen header pane below title + header row (ySplit="2")
    expect(sheet1).toContain('ySplit="2"');
    expect(sheet1).toContain('state="frozen"');
    // AutoFilter across header row A2:E4
    expect(sheet1).toContain('<autoFilter ref="A2:E4"/>');
    // Merged title banner A1:E1
    expect(sheet1).toContain('<mergeCell ref="A1:E1"/>');
    // Explicit CJK auto-calculated column widths
    expect(sheet1).toContain('<cols>');
    expect(sheet1).toContain('customWidth="1"');
    // Numeric cells typed as numeric (<c ... t="n"><v>46</v></c>)
    expect(sheet1).toContain('t="n"><v>46</v>');
    // XML escaping + control char stripping
    expect(sheet1).toContain('首页 &amp; &lt;测试&gt; &quot;引号&quot; 控制符');
    expect(sheet1).not.toContain('\x00');

    const stylesXml = files.get('xl/styles.xml')!;
    expect(stylesXml).toContain('微软雅黑');
    expect(stylesXml).toContain('1E3A5F');
  });
});
