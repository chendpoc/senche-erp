// Five-by-seven glyphs rendered to pixels so the response contains no text solution.
import { randomInt } from 'node:crypto';
import { deflateSync } from 'node:zlib';
const glyphs = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 16, 30, 1, 1, 30],
  [14, 16, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 1, 14],
];
function chunk(name: string, body: Buffer) {
  const contents = Buffer.concat([Buffer.from(name), body]);
  let crc = 0xffffffff;
  for (const b of contents) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4),
    sum = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, contents, sum]);
}
export function challengeImage(answer: string) {
  const width = 136,
    height = 40,
    stride = width + 1;
  const pixels = Buffer.alloc(stride * height, 244);
  for (let y = 0; y < height; y++) pixels[y * stride] = 0;
  function point(x: number, y: number, value: number) {
    if (x >= 0 && x < width && y >= 0 && y < height) pixels[y * stride + x + 1] = value;
  }
  for (let i = 0; i < 220; i++) point(randomInt(width), randomInt(height), randomInt(130, 220));
  [...answer].forEach((digit, index) => {
    const left = 4 + 22 * index + randomInt(3),
      top = randomInt(4, 13);
    const glyph = glyphs[Number(digit)];
    for (let y = 0; y < 7; y++)
      for (let x = 0; x < 5; x++)
        if (glyph[y] & (1 << (4 - x))) {
          for (let dy = 0; dy < 3; dy++)
            for (let dx = 0; dx < 3; dx++) point(left + x * 3 + dx, top + y * 3 + dy, 32);
        }
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}
