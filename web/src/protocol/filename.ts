const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

export function sanitizeFileName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.' && s !== '..');
  const leaf = segments.length > 0 ? segments[segments.length - 1] : '';
  const cleaned = leaf.replace(INVALID_CHARS, '_').trim();
  if (!cleaned || /^\.+$/.test(cleaned)) {
    return '未命名文件';
  }
  return cleaned.slice(0, 180);
}

export function resolveUniqueFileName(rawName: string, existingNames: Set<string>): string {
  const safe = sanitizeFileName(rawName);
  if (!existingNames.has(safe)) {
    return safe;
  }

  const dotIdx = safe.lastIndexOf('.');
  const hasExt = dotIdx > 0 && dotIdx < safe.length - 1;
  const stem = hasExt ? safe.slice(0, dotIdx) : safe;
  const ext = hasExt ? safe.slice(dotIdx) : '';

  let counter = 1;
  while (counter < 10000) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
    counter++;
  }
  return `${stem}_${Date.now()}${ext}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}
