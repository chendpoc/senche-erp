import { unzipSync } from 'fflate';

const jpegHeader = Buffer.from('ffd8ff', 'hex');
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');

export function imageFormat(bytes: Buffer): 'jpg' | 'png' | 'webp' | undefined {
  if (bytes.subarray(0, jpegHeader.length).equals(jpegHeader)) return 'jpg';
  if (bytes.subarray(0, pngHeader.length).equals(pngHeader)) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}

// Inspect the ZIP directory without expanding untrusted Office documents.
export function documentFormat(bytes: Buffer) {
  if (bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return 'pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
    const stream = (name: string) => bytes.includes(Buffer.from(name + '\0', 'utf16le'));
    if (stream('WordDocument')) return 'doc';
    if (stream('Workbook') || stream('Book')) return 'xls';
    if (stream('PowerPoint Document')) return 'ppt';
  }
  if (bytes.length < 4 || bytes.readUInt16LE(0) !== 0x4b50) return;
  const entries = new Set<string>();
  try {
    unzipSync(bytes, { filter(file) {
      entries.add(file.name);
      return false;
    } });
  } catch { return; }
  if (!entries.has('[Content_Types].xml') || [...entries].some(name => /vbaProject\.bin$/i.test(name))) return;
  if (entries.has('word/document.xml')) return 'docx';
  if (entries.has('xl/workbook.xml')) return 'xlsx';
  if (entries.has('ppt/presentation.xml')) return 'pptx';
}
