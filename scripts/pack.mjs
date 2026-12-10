/**
 * Zero-dependency release packager for ChronoChat for YouTube.
 * Generates Chromium and Firefox Manifest V3 ZIP archives inside dist/.
 * Usage: node scripts/pack.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

// CRC-32 lookup table (IEEE 802.3)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const yr = Math.max(1980, date.getFullYear()) - 1980;
  const mo = date.getMonth() + 1;
  const dy = date.getDate();
  const hr = date.getHours();
  const mn = date.getMinutes();
  const sc = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: (hr << 11) | (mn << 5) | sc,
    dosDate: (yr << 9) | (mo << 5) | dy
  };
}

/**
 * Writes a standard Deflate/Store ZIP archive using forward-slash entry names.
 * @param {Array<{ name: string, data: Buffer, mtime: Date }>} entries
 * @param {string} outPath
 */
function writeZipArchive(entries, outPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime || new Date());

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([...localParts, centralDirBuf, eocd]));
}

function collectDirectoryFiles(baseDir, relPrefix, outEntries) {
  const fullDir = path.join(baseDir, relPrefix);
  if (!fs.existsSync(fullDir)) return;

  const items = fs.readdirSync(fullDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const item of items) {
    if (item.name.startsWith('.') || item.name.startsWith('test_') || item.name.endsWith('.zip')) {
      continue;
    }
    const relPath = path.posix.join(relPrefix.replace(/\\/g, '/'), item.name);
    const fullPath = path.join(baseDir, relPath);
    if (item.isDirectory()) {
      collectDirectoryFiles(baseDir, relPath, outEntries);
    } else if (item.isFile()) {
      const stat = fs.statSync(fullPath);
      outEntries.push({
        name: relPath,
        data: fs.readFileSync(fullPath),
        mtime: stat.mtime
      });
    }
  }
}

function buildTargetZip(manifestSourceFile, outputZipPath) {
  const manifestPath = path.join(ROOT_DIR, manifestSourceFile);
  const manifestStat = fs.statSync(manifestPath);
  const entries = [
    {
      name: 'manifest.json',
      data: fs.readFileSync(manifestPath),
      mtime: manifestStat.mtime
    }
  ];

  collectDirectoryFiles(ROOT_DIR, 'assets', entries);
  collectDirectoryFiles(ROOT_DIR, 'src', entries);

  for (const docFile of ['LICENSE', 'README.md', 'PRIVACY.md']) {
    const docPath = path.join(ROOT_DIR, docFile);
    if (fs.existsSync(docPath)) {
      const stat = fs.statSync(docPath);
      entries.push({
        name: docFile,
        data: fs.readFileSync(docPath),
        mtime: stat.mtime
      });
    }
  }

  writeZipArchive(entries, outputZipPath);
  return entries.length;
}

const chromiumManifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
const version = chromiumManifest.version || '2.0.0';

const chromiumOut = path.join(DIST_DIR, `chronochat-youtube-v${version}-chromium.zip`);
const firefoxOut = path.join(DIST_DIR, `chronochat-youtube-v${version}-firefox.zip`);

const countCr = buildTargetZip('manifest.json', chromiumOut);
const countFf = buildTargetZip('manifest.firefox.json', firefoxOut);

console.log(`Generated ${path.relative(ROOT_DIR, chromiumOut)} (${countCr} files)`);
console.log(`Generated ${path.relative(ROOT_DIR, firefoxOut)} (${countFf} files)`);
