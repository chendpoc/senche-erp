const { createHash } = require('node:crypto');
const DEMO_TARGET = require('../../config/demo-target.json');

const SHARED_TARGET = Object.freeze({
  functionName: 'sencheWarehouse',
  envId: 'cloud1-d1gwqdgc1e2160a77',
  collection: 'senche_warehouse',
  document: 'main',
});
const WRITE_ACK = 'WRITE_ISOLATED_TEST_TARGET';
const ENV_KEYS = {
  functionName: 'SENCHE_E2E_FUNCTION',
  envId: 'SENCHE_E2E_ENV_ID',
  collection: 'SENCHE_E2E_COLLECTION',
  document: 'SENCHE_E2E_DOCUMENT',
};

function canonicalTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) throw new Error('测试目标必须是对象');
  const result = {};
  for (const key of ['functionName', 'envId', 'collection', 'document']) {
    if (typeof target[key] !== 'string' || !target[key].trim()) throw new Error(`测试目标缺少 ${key}`);
    result[key] = target[key].trim();
  }
  return JSON.stringify(result);
}

function fingerprintTarget(target) {
  return createHash('sha256').update(canonicalTarget(target)).digest('hex');
}

function isSharedTarget(target) {
  return ['functionName', 'envId', 'collection', 'document'].every((key) => target[key] === SHARED_TARGET[key]);
}

function parseAllowlist(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  let entries;
  if (value.trim().startsWith('[')) {
    try { entries = JSON.parse(value); } catch (_) { throw new Error('SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS 不是有效 JSON 数组'); }
  } else {
    entries = value.split(',');
  }
  if (!Array.isArray(entries)) throw new Error('目标白名单必须是数组或逗号分隔值');
  return entries.map((entry) => String(entry).trim()).filter(Boolean);
}

function resolveTarget(env) {
  const target = {};
  const missing = [];
  for (const [key, variable] of Object.entries(ENV_KEYS)) {
    if (typeof env[variable] !== 'string' || !env[variable].trim()) missing.push(variable);
    else target[key] = env[variable].trim();
  }
  const expectedFingerprint = String(env.SENCHE_E2E_EXPECTED_FINGERPRINT || '').trim();
  const runId = String(env.SENCHE_E2E_RUN_ID || '').trim();
  const writeAck = String(env.SENCHE_E2E_WRITE_ACK || '').trim();
  const allowedFingerprints = parseAllowlist(env.SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS);
  for (const [variable, value] of [
    ['SENCHE_E2E_EXPECTED_FINGERPRINT', expectedFingerprint],
    ['SENCHE_E2E_RUN_ID', runId],
    ['SENCHE_E2E_WRITE_ACK', writeAck],
  ]) {
    if (!value) missing.push(variable);
  }
  if (!allowedFingerprints.length) missing.push('SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS');
  if (missing.length) throw new Error(`缺少显式隔离测试配置：${missing.join(', ')}`);
  if (!/^E2E-[A-Za-z0-9][A-Za-z0-9-]{2,80}$/.test(runId)) throw new Error('run ID 须匹配 E2E-[A-Za-z0-9-]，且不能包含路径字符');
  if (writeAck !== WRITE_ACK) throw new Error('写入确认值不正确');
  if (!/^[a-f0-9]{64}$/.test(expectedFingerprint)) throw new Error('目标指纹须为 64 位小写 SHA-256');
  if (allowedFingerprints.some((entry) => !/^[a-f0-9]{64}$/.test(entry))) throw new Error('目标白名单含无效指纹');
  if (isSharedTarget(target)) throw new Error('拒绝共享业务主目标 senche_warehouse/main');
  if (target.functionName === DEMO_TARGET.functionName) {
    if (Object.keys(ENV_KEYS).some((key) => DEMO_TARGET[key] !== target[key])) throw new Error('演示隔离目标不一致');
    target.sourceSha = env.SENCHE_E2E_SOURCE_SHA;
    if (!/^[a-f0-9]{40}$/.test(target.sourceSha || '')) throw new Error('缺少完整 SENCHE_E2E_SOURCE_SHA');
    target.imageDirectory = DEMO_TARGET.imageDirectory;
    target.appId = DEMO_TARGET.appId;
  }
  const fingerprint = fingerprintTarget(target);
  if (fingerprint !== expectedFingerprint) throw new Error('声明目标与 expectedFingerprint 不一致');
  if (!allowedFingerprints.includes(fingerprint)) throw new Error('拒绝白名单外的测试目标');
  return { ...target, runId, fingerprint };
}

function verifyRuntimeTarget(declared, runtimeTarget, expectedAppId) {
  if (!runtimeTarget || typeof runtimeTarget !== 'object' || Array.isArray(runtimeTarget)) {
    throw new Error('运行中小程序未返回实际目标');
  }
  if (runtimeTarget.state !== 'initialized') throw new Error(`小程序云开发未正确初始化：${runtimeTarget.state || 'unknown'}`);
  if (typeof expectedAppId !== 'string' || !expectedAppId.trim()) throw new Error('缺少预期的微信小程序 AppID');
  if (runtimeTarget.appId !== expectedAppId.trim()) throw new Error('运行中小程序 AppID 与声明不一致');
  for (const key of ['functionName', 'envId']) {
    if (typeof runtimeTarget[key] !== 'string' || !runtimeTarget[key]) throw new Error(`运行中小程序缺少实际 ${key}`);
    if (runtimeTarget[key] !== declared[key]) throw new Error(`运行中小程序实际 ${key} 与声明不一致`);
  }
  const verified = { appId: runtimeTarget.appId, functionName: runtimeTarget.functionName, envId: runtimeTarget.envId };
  if (declared.sourceSha) {
    if (runtimeTarget.appId !== declared.appId || runtimeTarget.sourceSha !== declared.sourceSha) {
      throw new Error('运行中小程序不是声明的演示构建');
    }
    verified.sourceSha = runtimeTarget.sourceSha;
  }
  return verified;
}

function verifyServerTarget(declared, serverTarget) {
  const server = JSON.parse(canonicalTarget(serverTarget));
  if (isSharedTarget(server)) throw new Error('实际云函数指向共享业务主目标，停止运行');
  const fingerprint = fingerprintTarget(server);
  if (fingerprint !== declared.fingerprint) {
    throw new Error(`实际云函数目标与声明不一致：expected=${declared.fingerprint}, actual=${fingerprint}`);
  }
  if (!declared.sourceSha) return { ...server, fingerprint };
  const { appId, imageDirectory, sourceSha } = serverTarget;
  if (appId !== declared.appId || imageDirectory !== declared.imageDirectory || sourceSha !== declared.sourceSha) {
    throw new Error('实际云函数的 AppID、图片目录或提交版本与声明不一致');
  }
  return { ...server, appId, imageDirectory, sourceSha, fingerprint };
}

async function verifyActualTarget({ declared, expectedAppId, readRuntimeTarget, callGetTarget }) {
  const runtime = verifyRuntimeTarget(declared, await readRuntimeTarget(), expectedAppId);
  const response = await callGetTarget(runtime);
  if (!response || !response.ok) throw new Error(`云函数未返回可核对目标：${response && response.message}`);
  return { runtime, server: verifyServerTarget(declared, response.data) };
}

module.exports = {
  SHARED_TARGET,
  WRITE_ACK,
  canonicalTarget,
  fingerprintTarget,
  isSharedTarget,
  resolveTarget,
  verifyRuntimeTarget,
  verifyServerTarget,
  verifyActualTarget,
};
