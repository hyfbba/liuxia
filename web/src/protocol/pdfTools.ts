/**
 * 100% browser-local PDF merge, split/extract, and images-to-PDF engine.
 * Dynamically imports pdf-lib on demand so initial page loads stay zero-cost.
 */

export function parsePageRanges(spec: string, totalPages: number): number[] {
  const clean = spec.replace(/，/g, ',').replace(/～|~|至|到/g, '-').trim();
  if (!clean) {
    throw new Error('请输入要提取的页码范围，例如：1-3, 5');
  }
  if (totalPages <= 0) {
    throw new Error('当前文档没有有效页面');
  }
  const seen = new Set<number>();
  const out: number[] = [];

  for (const partRaw of clean.split(',')) {
    const part = partRaw.trim();
    if (!part) continue;
    if (part.includes('-')) {
      const segs = part.split('-').map((s) => s.trim());
      if (segs.length !== 2) {
        throw new Error(`页码格式有误：「${part}」`);
      }
      const a = Number(segs[0]);
      const b = Number(segs[1]);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a > totalPages || b > totalPages) {
        throw new Error(`页码超出范围（当前共 ${totalPages} 页）：「${part}」`);
      }
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end; p++) {
        if (!seen.has(p - 1)) {
          seen.add(p - 1);
          out.push(p - 1);
        }
      }
    } else {
      const p = Number(part);
      if (!Number.isInteger(p) || p < 1 || p > totalPages) {
        throw new Error(`页码超出范围（当前共 ${totalPages} 页）：「${part}」`);
      }
      if (!seen.has(p - 1)) {
        seen.add(p - 1);
        out.push(p - 1);
      }
    }
  }
  if (out.length === 0) {
    throw new Error('未解析出任何有效页码，请检查输入格式');
  }
  return out;
}

export async function mergePdfBytes(docs: Uint8Array[]): Promise<Uint8Array> {
  if (docs.length < 2) {
    throw new Error('请至少添加 2 份 PDF 文档再合并');
  }
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  for (const raw of docs) {
    const src = await PDFDocument.load(raw, { ignoreEncryption: false });
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    for (const page of copied) {
      merged.addPage(page);
    }
  }
  return merged.save();
}

export async function extractPdfPages(
  srcBytes: Uint8Array,
  pageSpec: string
): Promise<{ bytes: Uint8Array; pageCount: number; extractedCount: number }> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(srcBytes, { ignoreEncryption: false });
  const pageCount = src.getPageCount();
  const indices = parsePageRanges(pageSpec, pageCount);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  for (const page of copied) {
    out.addPage(page);
  }
  return {
    bytes: await out.save(),
    pageCount,
    extractedCount: indices.length
  };
}

export async function inspectPdfPageCount(srcBytes: Uint8Array): Promise<number> {
  const { PDFDocument } = await import('pdf-lib');
  const src = await PDFDocument.load(srcBytes, { ignoreEncryption: false });
  return src.getPageCount();
}

export async function imagesToPdfBytes(
  images: { bytes: Uint8Array; mime: string; name: string }[],
  marginPt = 24
): Promise<Uint8Array> {
  if (images.length === 0) {
    throw new Error('请至少选择 1 张图片');
  }
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  // Standard A4 portrait width = 595.28pt, height = 841.89pt; adapt orientation to each image
  for (const img of images) {
    const lowerMime = (img.mime || '').toLowerCase();
    const isPng = lowerMime.includes('png') || img.name.toLowerCase().endsWith('.png');
    const embedded = isPng ? await pdf.embedPng(img.bytes) : await pdf.embedJpg(img.bytes);
    const { width, height } = embedded.scale(1);
    const landscape = width > height * 1.15;
    const pageW = landscape ? 841.89 : 595.28;
    const pageH = landscape ? 595.28 : 841.89;
    const maxW = Math.max(100, pageW - marginPt * 2);
    const maxH = Math.max(100, pageH - marginPt * 2);
    const ratio = Math.min(maxW / width, maxH / height);
    const drawW = width * ratio;
    const drawH = height * ratio;
    const page = pdf.addPage([pageW, pageH]);
    page.drawImage(embedded, {
      x: (pageW - drawW) / 2,
      y: (pageH - drawH) / 2,
      width: drawW,
      height: drawH
    });
  }
  return pdf.save();
}
