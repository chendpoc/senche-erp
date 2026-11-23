// 服务端配置：凭据只从云函数环境变量读取，不写进仓库，也不经过客户端。
const ENV = {
  provider: 'SENCHE_TRACKING_PROVIDER',
  enabled: 'SENCHE_TRACKING_ENABLED',
  timeoutMs: 'SENCHE_TRACKING_TIMEOUT_MS',
  kuaidi100Customer: 'SENCHE_TRACKING_KUAIDI100_CUSTOMER',
  kuaidi100Key: 'SENCHE_TRACKING_KUAIDI100_KEY',
  kdniaoBusinessId: 'SENCHE_TRACKING_KDNIAO_EBUSINESS_ID',
  kdniaoAppKey: 'SENCHE_TRACKING_KDNIAO_APP_KEY',
};

const DEFAULT_TIMEOUT_MS = 3000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 8000;

const read = (env, name) => String((env && env[name]) || '').trim();
const enabled = (raw) => /^(1|true|yes)$/i.test(String(raw || '').trim());

function credentials(provider, env) {
  if (provider === 'kuaidi100') {
    const customer = read(env, ENV.kuaidi100Customer);
    const key = read(env, ENV.kuaidi100Key);
    return customer && key ? { customer, key } : null;
  }
  if (provider === 'kdniao') {
    const eBusinessId = read(env, ENV.kdniaoBusinessId);
    const appKey = read(env, ENV.kdniaoAppKey);
    return eBusinessId && appKey ? { eBusinessId, appKey } : null;
  }
  return null;
}

// 未启用、供应商未知或缺凭据都返回 null，调用方统一报 PROVIDER_NOT_CONFIGURED。
function readTrackingConfig(env) {
  const provider = read(env, ENV.provider).toLowerCase();
  if (!enabled(read(env, ENV.enabled)) || !provider) return null;
  const secret = credentials(provider, env);
  if (!secret) return null;
  const requested = Number(read(env, ENV.timeoutMs));
  const timeoutMs = Number.isFinite(requested) && requested > 0
    ? Math.min(Math.max(requested, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS;
  return { provider, credentials: secret, timeoutMs };
}

module.exports = { ENV, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, readTrackingConfig };
