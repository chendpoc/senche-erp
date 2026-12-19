const test = require('node:test');
const assert = require('node:assert/strict');

test('profile page validates contact fields, saves, and enters the library after invite onboarding', async () => {
  const calls = [];
  const saved = [];
  let profile = { name: '林悦', phone: '', department: '家居生活组', position: '买手', complete: false };
  const routes = [];
  global.wx = {
    showToast: () => calls.push('toast'),
    navigateBack: () => calls.push('back'),
    reLaunch: ({ url }) => routes.push(url),
  };
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const original = require.cache[apiPath];
  require.cache[apiPath] = {
    id: apiPath,
    filename: apiPath,
    loaded: true,
    exports: {
      getProfile: async () => ({ ...profile }),
      saveProfile: async (value) => {
        saved.push(value);
        profile = { ...value, complete: true };
        return { ...profile };
      },
    },
  };
  let model;
  global.Page = (definition) => { model = definition; };
  const pagePath = require.resolve('../apps/miniprogram/pages/profile/index.ts');
  delete require.cache[pagePath];
  require(pagePath);
  const page = () => ({
    ...model,
    data: structuredClone(model.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key.includes('.')) {
          const [group, field] = key.split('.');
          this.data[group] = { ...this.data[group], [field]: value };
        } else this.data[key] = value;
      }
    },
  });
  try {
    const onboarding = page();
    onboarding.onLoad({ required: '1' });
    await onboarding.onShow();
    assert.equal(onboarding.data.loading, false);
    assert.equal(onboarding.data.required, true);
    assert.equal(onboarding.data.form.name, '林悦');
    await onboarding.save();
    assert.equal(saved.length, 0);
    assert.equal(onboarding.data.errors.phone, '请输入手机号');
    onboarding.input({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '123' } });
    await onboarding.save();
    assert.equal(onboarding.data.errors.phone, '请输入 11 位手机号');
    onboarding.input({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '13800138000' } });
    onboarding.input({ currentTarget: { dataset: { field: 'name' } }, detail: { value: ' 林悦 ' } });
    await onboarding.save();
    assert.deepEqual(saved[0], { name: '林悦', phone: '13800138000', department: '家居生活组', position: '买手' });
    assert.deepEqual(routes, ['/pages/samples/index']);

    const editing = page();
    editing.onLoad({});
    await editing.onShow();
    assert.equal(editing.data.required, false);
    await editing.save();
    assert.equal(saved.length, 2);
    assert.ok(calls.includes('toast'));
    assert.ok(calls.includes('back'));
  } finally {
    delete globalThis.Page;
    delete globalThis.wx;
    if (original) require.cache[apiPath] = original;
    else delete require.cache[apiPath];
    delete require.cache[pagePath];
  }
});
