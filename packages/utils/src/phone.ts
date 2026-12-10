export function maskPhoneDigits(digits: string): string {
  return digits.slice(0, 3) + '****' + digits.slice(-4);
}
