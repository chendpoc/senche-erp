import { Unzip, unzipSync } from 'fflate';

export function readZipEntries(data: Buffer) {
  const localNames: string[] = [];
  const reader = new Unzip(file => {
    if (file.compression !== 0 && file.compression !== 8) throw new Error('Unsupported ZIP compression');
    localNames.push(file.name);
  });
  reader.push(data, true);
  const files = unzipSync(data);
  const centralNames = Object.keys(files);
  if (localNames.length !== centralNames.length || new Set(localNames).size !== localNames.length) {
    throw new Error('Invalid ZIP entries');
  }
  for (const name of centralNames) {
    if (!localNames.includes(name)) throw new Error('ZIP filename mismatch');
  }
  return files;
}
