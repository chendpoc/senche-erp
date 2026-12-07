const test = require('node:test');
const assert = require('node:assert/strict');

test('runtime status and warehouse calls use the same AppID, environment and function identity', async (t) => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase');
  const cloudbasePath = require.resolve('../apps/miniprogram/services/cloudbase');
  const warehousePath = require.resolve('../apps/miniprogram/services/warehouse-api');
  const config = require(configPath);
  const original = { ...config };
  delete config.sourceSha;
  Object.assign(config, { envId: 'isolated-test-env', functionName: 'sencheWarehouseE2E', mode: 'production' });
  delete require.cache[cloudbasePath];
  delete require.cache[warehousePath];

  const calls = [];
  global.wx = {
    cloud: {
      init(options) { calls.push({ action: 'init', options }); },
      async callFunction(options) {
        calls.push({ action: 'callFunction', options });
        return { result: { ok: true, data: {} } };
      },
    },
    getAccountInfoSync() { return { miniProgram: { appId: config.appId, envVersion: 'release' } }; },
  };
  t.after(() => {
    for (const key of Object.keys(config)) delete config[key];
    Object.assign(config, original);
    delete global.wx;
    delete require.cache[cloudbasePath];
    delete require.cache[warehousePath];
  });

  const cloudbase = require(cloudbasePath);
  const status = cloudbase.initialize();
  assert.equal(status.state, 'initialized');
  assert.equal(status.appId, config.appId);
  assert.equal(status.envId, 'isolated-test-env');
  assert.equal(status.functionName, 'sencheWarehouseE2E');

  const warehouse = require(warehousePath);
  await warehouse.getSnapshot();
  assert.deepEqual(calls[0], { action: 'init', options: { env: 'isolated-test-env', traceUser: true } });
  assert.equal(calls[1].options.name, 'sencheWarehouseE2E');
  assert.deepEqual(calls[1].options.config, { env: 'isolated-test-env' });
});
