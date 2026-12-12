const jpegHeader = Buffer.from('ffd8ff', 'hex');
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');

export function imageFormat(bytes: Buffer): 'jpg' | 'png' | 'webp' | undefined {
  if (bytes.subarray(0, jpegHeader.length).equals(jpegHeader)) return 'jpg';
  if (bytes.subarray(0, pngHeader.length).equals(pngHeader)) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}
