import { describe, expect, it } from 'vitest';
import { inspectPhotoPrivacy } from '../photoPrivacy';
import { toChinaMapShortName, toFullProvinceName } from '../../components/EChartCanvas';

describe('photoPrivacy EXIF/GPS inspector & China map province mapping', () => {
  it('flags clean non-EXIF image as clean without throwing', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const file = new File([pngBytes], 'clean.png', { type: 'image/png' });
    const report = await inspectPhotoPrivacy(file);
    expect(report.hasExif).toBe(false);
    expect(report.hasGpsTag).toBe(false);
    expect(report.riskLevel).toBe('clean');
  });

  it('detects JPEG EXIF Make and GPS IFD pointer tag in binary APP1 segment', async () => {
    // Minimal valid JPEG SOI + APP1 Exif (Little-Endian TIFF with 2 IFD0 entries: Make + GPS IFD pointer)
    const buf = new ArrayBuffer(96);
    const v = new DataView(buf);
    const u8 = new Uint8Array(buf);
    v.setUint16(0, 0xffd8, false); // SOI
    v.setUint16(2, 0xffe1, false); // APP1
    v.setUint16(4, 80, false);     // length
    u8.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
    const tiff = 12;
    v.setUint16(tiff, 0x4949, false);     // 'II' little endian
    v.setUint16(tiff + 2, 42, true);      // TIFF magic
    v.setUint32(tiff + 4, 8, true);       // IFD0 at tiff + 8
    const ifd = tiff + 8;
    v.setUint16(ifd, 2, true);            // 2 entries
    // Entry 0: Tag 0x010F (Make), ASCII (2), count 7, offset 38 (relative to tiff)
    v.setUint16(ifd + 2, 0x010f, true);
    v.setUint16(ifd + 4, 2, true);
    v.setUint32(ifd + 6, 7, true);
    v.setUint32(ifd + 10, 38, true);
    // Entry 1: Tag 0x8825 (GPSInfoIFDPointer), LONG (4), count 1, value 60
    v.setUint16(ifd + 14, 0x8825, true);
    v.setUint16(ifd + 16, 4, true);
    v.setUint32(ifd + 18, 1, true);
    v.setUint32(ifd + 22, 60, true);
    // Make string "Xiaomi\0" at tiff + 38
    u8.set([0x58, 0x69, 0x61, 0x6f, 0x6d, 0x69, 0x00], tiff + 38);

    const file = new File([buf], 'photo_gps.jpg', { type: 'image/jpeg' });
    const report = await inspectPhotoPrivacy(file);
    expect(report.hasExif).toBe(true);
    expect(report.hasGpsTag).toBe(true);
    expect(report.cameraMake).toBe('Xiaomi');
    expect(report.riskLevel).toBe('high');
  });

  it('normalizes all provincial short/full names consistently for ECharts China map', () => {
    expect(toChinaMapShortName('广东省')).toBe('广东');
    expect(toChinaMapShortName('北京市')).toBe('北京');
    expect(toChinaMapShortName('广西壮族自治区')).toBe('广西');
    expect(toChinaMapShortName('内蒙古自治区')).toBe('内蒙古');
    expect(toChinaMapShortName('香港特别行政区')).toBe('香港');

    expect(toFullProvinceName('广东')).toBe('广东省');
    expect(toFullProvinceName('北京')).toBe('北京市');
    expect(toFullProvinceName('新疆')).toBe('新疆维吾尔自治区');
    expect(toFullProvinceName('宁夏')).toBe('宁夏回族自治区');
    expect(toFullProvinceName('澳门')).toBe('澳门特别行政区');
  });
});
