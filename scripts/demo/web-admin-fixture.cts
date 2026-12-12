// Isolated acceptance warehouse. This module is excluded from both deployment packages.
const { createHandler, emptyWarehouse, APP_ID } = require('../../cloudfunctions/sencheWarehouse/handler');
const { productionTarget } = require('../../packages/constants/src/target.ts');
const { randomBytes, createHash } = require('node:crypto');
const fixtureAdmin = 'fixture-admin-openid-0000001';
async function webFixture(exportService: unknown, workflow?: unknown) {
  let document = { revision: 0, bootstrapOpenId: fixtureAdmin, bootstrapName: '演示管理员', payload: '' };
  const journal = new Map();
  const phoneSecret = randomBytes(32).toString('hex');
  const phoneAllowlist = require('../../cloudfunctions/sencheWarehouse/admin/phone-allowlist.ts');
  const phones: Record<string, string> = { admin: '13800001000', second: '13800002000', buyer: '13800003000' };
  const initial = emptyWarehouse(fixtureAdmin, '演示管理员');
  phoneAllowlist.grantPhoneAccess(initial, phones.admin, phoneSecret, { id: 'fixture-operator', name: '测试仓负责人' });
  initial.state.users[0].sampleExport = true;
  document = { ...document, revision: 1, payload: JSON.stringify(initial) };
  const handler = createHandler({
    read: async () => ({ ...document }),
    commit: async (revision: number, payload: string) => {
      if (document.revision !== revision) return false;
      document = { ...document, revision: revision + 1, payload };
      return true;
    },
    phoneSecret,
    getPhoneNumber: async (code: string) => ({ countryCode: '86', purePhoneNumber: phones[code] }),
    exportService,
    workflow,
    exportJournal: {
      read: async (k: string) => journal.get(k),
      insert: async (k: string, r: unknown) => {
        journal.set(k, r);
        return r;
      },
    },
    env: {
      SENCHE_ADMIN_URL: productionTarget.adminUrl,
      SENCHE_WAREHOUSE_SIGNING_KEY: randomBytes(32).toString('hex'),
    },
    temporaryUrls: async () => [],
  });
  const context = { APPID: APP_ID, ENV: 'isolated-test' };
  const native = (action: string, args: unknown[] = [], openId = fixtureAdmin) =>
    handler({ action, args }, { ...context, OPENID: openId });
  const web = (command: object, grant: object) => handler(command, context, { ...grant, phoneAllowlist });
  const result = await native('loginPhone', ['admin']);
  if (!result.ok) throw Error(result.message);
  function seedRetiredSession() {
    const token = randomBytes(32).toString('hex');
    const data = JSON.parse(document.payload);
    data.webAccess ||= {};
    data.webAccess[createHash('sha256').update(token).digest('hex')] = {
      kind: 'demo', actorId: 'web-demo-buyer', expires: Date.now() + 3600000,
    };
    document = { ...document, revision: document.revision + 1, payload: JSON.stringify(data) };
    return 'senche_admin=' + token;
  }
  return { native, web, fixtureAdmin, seedRetiredSession };
}
module.exports = { webFixture };
