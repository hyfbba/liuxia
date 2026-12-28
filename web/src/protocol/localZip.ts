/**
 * Pure-browser zero-dependency ZIP (STORE method, UTF-8 filename flag 0x0800) builder
 * and recursive dropped-directory archiver. Runs 100% in browser RAM (zero server storage).
 */

export interface ZipInputEntry {
  path: string;
  data: Uint8Array;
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

function sanitizeZipPath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  return cleaned || 'file.bin';
}

export function buildStoredZip(entries: ZipInputEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const usedPaths = new Set<string>();
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((Math.floor(now.getSeconds() / 2) & 0x1f));
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const rawEntry of entries) {
    let entryPath = sanitizeZipPath(rawEntry.path);
    if (usedPaths.has(entryPath)) {
      const dot = entryPath.lastIndexOf('.');
      const stem = dot > 0 ? entryPath.slice(0, dot) : entryPath;
      const ext = dot > 0 ? entryPath.slice(dot) : '';
      let seq = 2;
      while (usedPaths.has(`${stem}_${seq}${ext}`)) seq++;
      entryPath = `${stem}_${seq}${ext}`;
    }
    usedPaths.add(entryPath);

    const nameBytes = enc.encode(entryPath);
    const data = rawEntry.data;
    const sum = crc32(data);
    const size = data.byteLength;

    const localHdr = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHdr.buffer);
    lv.setUint32(0, 0x04034b50, true); // PK\x03\x04
    lv.setUint16(4, 20, true); // version needed 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE (no compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHdr.set(nameBytes, 30);

    localParts.push(localHdr, data);

    const centralHdr = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHdr.buffer);
    cv.setUint32(0, 0x02014b50, true); // PK\x01\x02
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHdr.set(nameBytes, 46);

    centralParts.push(centralHdr);
    offset += localHdr.byteLength + data.byteLength;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.byteLength;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // PK\x05\x06
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, usedPaths.size, true);
  ev.setUint16(10, usedPaths.size, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let cursor = 0;
  for (const p of localParts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  for (const p of centralParts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}

export function createStoredZipBlob(entries: ZipInputEntry[]): Blob {
  const bytes = buildStoredZip(entries);
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: 'application/zip'
  });
}

// Non-standard but widely supported FileSystemEntry interfaces for folder drag-and-drop
interface WebkitEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (cb: (entries: WebkitEntry[]) => void, err?: (e: unknown) => void) => void };
}

async function readDirectoryEntriesRecursive(dir: WebkitEntry, prefix: string, acc: { path: string; file: File }[]): Promise<void> {
  if (!dir.createReader) return;
  const reader = dir.createReader();
  const readBatch = () =>
    new Promise<WebkitEntry[]>((resolve) => {
      reader.readEntries(
        (list) => resolve(list || []),
        () => resolve([])
      );
    });
  while (true) {
    const batch = await readBatch();
    if (batch.length === 0) break;
    for (const child of batch) {
      const childPath = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.isFile && child.file) {
        const f = await new Promise<File | null>((resolve) => {
          child.file?.(
            (file) => resolve(file),
            () => resolve(null)
          );
        });
        if (f) acc.push({ path: childPath, file: f });
      } else if (child.isDirectory) {
        await readDirectoryEntriesRecursive(child, childPath, acc);
      }
    }
  }
}

export async function packageFolderFilesAsZip(folderName: string, items: { path: string; file: File }[]): Promise<File> {
  const entries: ZipInputEntry[] = [];
  for (const item of items) {
    const buf = new Uint8Array(await item.file.arrayBuffer());
    entries.push({ path: item.path, data: buf });
  }
  const blob = createStoredZipBlob(entries);
  const safeName = (folderName || '文件夹打包').replace(/[<>:"/\\|?*]/g, '_');
  return new File([blob], `${safeName}.zip`, { type: 'application/zip' });
}

/**
 * Inspects a DataTransfer drop event. Standalone files stay raw Files; dropped folders
 * are recursively packaged into local .zip files so directory structures survive transfer intact.
 */
export async function collectDroppedFilesAndFolders(dt: DataTransfer): Promise<{
  files: File[];
  folderCount: number;
}> {
  const items = Array.from(dt.items || []);
  const entries: WebkitEntry[] = [];
  for (const item of items) {
    const fn = (item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntry | null }).webkitGetAsEntry;
    if (typeof fn === 'function') {
      const entry = fn.call(item);
      if (entry) entries.push(entry);
    }
  }
  if (entries.length === 0) {
    return { files: Array.from(dt.files || []), folderCount: 0 };
  }

  const outFiles: File[] = [];
  let folderCount = 0;

  for (const entry of entries) {
    if (entry.isDirectory) {
      const collected: { path: string; file: File }[] = [];
      await readDirectoryEntriesRecursive(entry, entry.name, collected);
      if (collected.length > 0) {
        folderCount++;
        const zipFile = await packageFolderFilesAsZip(entry.name, collected);
        outFiles.push(zipFile);
      }
    } else if (entry.isFile && entry.file) {
      const f = await new Promise<File | null>((resolve) => {
        entry.file?.(
          (file) => resolve(file),
          () => resolve(null)
        );
      });
      if (f) outFiles.push(f);
    }
  }

  return { files: outFiles, folderCount };
}
