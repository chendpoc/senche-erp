import { createHmac } from 'node:crypto';

export function maskPhoneDigits(digits: string): string {
  return digits.slice(0, 3) + '****' + digits.slice(-4);
}

export function phoneNumberFields(number: unknown, secret: unknown) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('手机号验证尚未配置');
  const digits = typeof number === 'string' && number.length <= 32
    ? number.replace(/[\s-]/g, '').replace(/^(?:\+86|0086)/, '')
    : '';
  if (!/^1[3-9]\d{9}$/.test(digits)) throw new Error('目前仅支持中国大陆手机号');
  return {
    phoneHmac: createHmac('sha256', secret).update('+86' + digits).digest('hex'),
    phoneMasked: maskPhoneDigits(digits),
  };
}
