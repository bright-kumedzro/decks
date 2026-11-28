/* Real (tiny) PNG, JPEG and WebP structures, and hostile variants, for the tests. */
/* ---- image builders: real (tiny) PNG, JPEG and WebP structures, and hostile variants ---- */
export const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
export const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export const be16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
export const chunk = (type, data) => Buffer.concat([u32(data.length), Buffer.from(type), data, Buffer.alloc(4)]);
export const PNG = (w = 10, h = 10, tail = Buffer.alloc(0)) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', Buffer.alloc(8)), chunk('IEND', Buffer.alloc(0)), tail]);
export const JPG = (w = 10, h = 10, { eoi = true, tail = Buffer.alloc(0) } = {}) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0]), be16(16), Buffer.alloc(14), Buffer.from([0xff, 0xc0]), be16(11), Buffer.from([8]), be16(h), be16(w), Buffer.from([1, 1, 0x11, 0]), Buffer.from([0xff, 0xda]), be16(8), Buffer.from([1, 1, 0, 0, 0x3f, 0]), Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]), ...(eoi ? [Buffer.from([0xff, 0xd9])] : []), tail]);
export const WEBP = (w = 10, h = 10, { extra = 0, tail = Buffer.alloc(0), riff = null, fourcc = 'VP8L' } = {}) => {
  const v = Buffer.alloc(5); v[0] = 0x2f; v.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 1);
  const parts = [Buffer.from(fourcc), le32(5), v, Buffer.alloc(1)];   // 5 bytes + 1 pad
  if (extra) parts.push(Buffer.from('EXIF'), le32(extra), Buffer.alloc(extra + (extra & 1)));
  const body = Buffer.concat([Buffer.from('WEBP'), ...parts]);
  return Buffer.concat([Buffer.from('RIFF'), le32(riff ?? body.length), body, tail]);
};

