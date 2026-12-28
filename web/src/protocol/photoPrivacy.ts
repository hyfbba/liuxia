import { readBlobArrayBuffer } from './frame';

export interface PhotoPrivacyReport {
  fileName: string;
  fileSize: number;
  mimeType: string;
  width: number;
  height: number;
  hasExif: boolean;
  hasGpsTag: boolean;
  cameraMake: string;
  cameraModel: string;
  dateTimeOriginal: string;
  riskLevel: 'high' | 'medium' | 'clean';
  summary: string;
}

function readAscii(view: DataView, start: number, maxLen: number): string {
  const end = Math.min(view.byteLength, start + maxLen);
  let out = '';
  for (let i = start; i < end; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    if (code >= 32 && code <= 126) out += String.fromCharCode(code);
  }
  return out.trim();
}

function parseJpegExif(buf: ArrayBuffer): {
  hasExif: boolean;
  hasGpsTag: boolean;
  cameraMake: string;
  cameraModel: string;
  dateTimeOriginal: string;
} {
  const empty = { hasExif: false, hasGpsTag: false, cameraMake: '', cameraModel: '', dateTimeOriginal: '' };
  const view = new DataView(buf);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return empty;
  }

  let offset = 2;
  while (offset + 4 < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) break;
    const segLen = view.getUint16(offset + 2, false);
    if (segLen < 2) break;

    if (marker === 0xe1 && offset + 10 < view.byteLength) {
      const header = readAscii(view, offset + 4, 6);
      if (header === 'Exif') {
        const tiffStart = offset + 10;
        if (tiffStart + 8 >= view.byteLength) return { ...empty, hasExif: true };
        const byteOrder = view.getUint16(tiffStart, false);
        const little = byteOrder === 0x4949;
        if (!little && byteOrder !== 0x4d4d) return { ...empty, hasExif: true };

        const firstIfdOffset = view.getUint32(tiffStart + 4, little);
        const ifdStart = tiffStart + firstIfdOffset;
        if (ifdStart + 2 >= view.byteLength) return { ...empty, hasExif: true };

        const entries = view.getUint16(ifdStart, little);
        let hasGpsTag = false;
        let cameraMake = '';
        let cameraModel = '';
        let dateTimeOriginal = '';
        let exifSubIfd = 0;

        const readTagString = (entryOff: number): string => {
          const count = view.getUint32(entryOff + 4, little);
          if (count === 0 || count > 128) return '';
          const valOff = count <= 4 ? entryOff + 8 : tiffStart + view.getUint32(entryOff + 8, little);
          if (valOff < 0 || valOff >= view.byteLength) return '';
          return readAscii(view, valOff, count);
        };

        for (let i = 0; i < entries; i++) {
          const entryOff = ifdStart + 2 + i * 12;
          if (entryOff + 12 > view.byteLength) break;
          const tag = view.getUint16(entryOff, little);
          if (tag === 0x010f) cameraMake = readTagString(entryOff);
          else if (tag === 0x0110) cameraModel = readTagString(entryOff);
          else if (tag === 0x0132 && !dateTimeOriginal) dateTimeOriginal = readTagString(entryOff);
          else if (tag === 0x8825) hasGpsTag = true;
          else if (tag === 0x8769) exifSubIfd = tiffStart + view.getUint32(entryOff + 8, little);
        }

        if (exifSubIfd > tiffStart && exifSubIfd + 2 < view.byteLength) {
          const subCount = view.getUint16(exifSubIfd, little);
          for (let i = 0; i < subCount; i++) {
            const entryOff = exifSubIfd + 2 + i * 12;
            if (entryOff + 12 > view.byteLength) break;
            const tag = view.getUint16(entryOff, little);
            if (tag === 0x9003) {
              const dt = readTagString(entryOff);
              if (dt) dateTimeOriginal = dt;
            }
          }
        }

        return {
          hasExif: true,
          hasGpsTag,
          cameraMake,
          cameraModel,
          dateTimeOriginal
        };
      }
    }
    offset += 2 + segLen;
  }

  return empty;
}

function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      resolve({ width: 0, height: 0 });
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ width: 0, height: 0 });
    };
    img.src = url;
  });
}

export async function inspectPhotoPrivacy(file: File): Promise<PhotoPrivacyReport> {
  // Only read the first 256 KB header slice so multi-ten-MB photos analyze in <10 ms
  const headerBuf = await readBlobArrayBuffer(file.slice(0, 256 * 1024));
  const [dims, exif] = await Promise.all([readImageDimensions(file), Promise.resolve(parseJpegExif(headerBuf))]);

  let riskLevel: PhotoPrivacyReport['riskLevel'] = 'clean';
  let summary = '未检测到定位或拍摄设备敏感信息，隐私状态良好。';

  if (exif.hasGpsTag) {
    riskLevel = 'high';
    summary = '检测到图片内嵌地理位置定位信息，直接发送可能暴露真实拍摄地点，建议一键净化后再发。';
  } else if (exif.hasExif && (exif.cameraMake || exif.cameraModel || exif.dateTimeOriginal)) {
    riskLevel = 'medium';
    summary = '检测到图片包含拍摄设备型号或原始拍摄时间元数据，建议净化后再公开分享。';
  }

  return {
    fileName: file.name,
    fileSize: file.size,
    mimeType: file.type || '未知图片格式',
    width: dims.width,
    height: dims.height,
    ...exif,
    riskLevel,
    summary
  };
}
