const zlib = require('zlib');

/**
 * Computes CRC32 for PNG chunk integrity.
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp 32x32 minimalist monochrome "3-dot / editorial card" PNG buffer
 * for the Windows system tray and taskbar icon with zero external dependencies.
 *
 * @param {number} [size=32]
 * @returns {Buffer}
 */
function createAppIconPng(size = 32) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const radius = size * 0.24;

  const isInsideRoundedRect = (x, y) => {
    const pad = 2;
    const min = pad;
    const max = size - 1 - pad;
    if (x < min || x > max || y < min || y > max) return false;
    const innerMin = min + radius;
    const innerMax = max - radius;
    if (x >= innerMin && x <= innerMax) return true;
    if (y >= innerMin && y <= innerMax) return true;
    const cx = x < innerMin ? innerMin : innerMax;
    const cy = y < innerMin ? innerMin : innerMax;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x += 1) {
      const idx = rowStart + 1 + x * 4;
      if (!isInsideRoundedRect(x, y)) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Near-black #0A0A0A card background with 3 crisp horizontal target lines
      let r = 10;
      let g = 10;
      let b = 10;
      const a = 255;

      const drawBar = (barY, dotColor) => {
        if (Math.abs(y - barY) <= 1.2) {
          if (x >= 8 && x <= 10) {
            [r, g, b] = dotColor;
          } else if (x >= 13 && x <= 23) {
            r = 250;
            g = 250;
            b = 250;
          }
        }
      };

      drawBar(10, [43, 127, 255]); // Vivid Blue (#2B7FFF)
      drawBar(16, [0, 188, 125]);  // Dark Teal (#00BC7D)
      drawBar(22, [255, 185, 0]);  // Vivid Amber (#FFB900)

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * Wraps the PNG buffer in a valid Windows ICO container (PNG-compressed 32x32 entry).
 * @param {number} [size=32]
 * @returns {Buffer}
 */
function createAppIconIco(size = 32) {
  const png = createAppIconPng(size);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0; // color count
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(header.length + entry.length, 12);

  return Buffer.concat([header, entry, png]);
}

module.exports = { createAppIconPng, createAppIconIco };
