import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
export const actorId = 'web-demo-buyer';
export const actions = new Set([
  'webLogout',
  'getSnapshot',
  'getSample',
  'saveSample',
  'getCreateRequestResult',
  'sealCreateRequest',
]);
export async function verifier(password: string) {
  if (!password.length || password.length > 128) throw new Error('密码长度应为 1 至 128 字符');
  const salt = randomBytes(16).toString('hex');
  const key = (await derive(password, salt, 32)) as Buffer;
  return salt + '.' + key.toString('hex');
}
export async function matches(password: unknown, stored: unknown) {
  if (
    typeof password !== 'string' ||
    !password.length ||
    password.length > 128 ||
    typeof stored !== 'string' ||
    !/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(stored)
  )
    return false;
  const [salt, hash] = stored.split('.');
  return timingSafeEqual((await derive(password, salt, 32)) as Buffer, Buffer.from(hash, 'hex'));
}
