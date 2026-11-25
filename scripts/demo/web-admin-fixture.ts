// Isolated acceptance warehouse. This module is excluded from both deployment packages.
const { createHandler, APP_ID } = require('../../cloudfunctions/sencheWarehouse/handler');
const { randomBytes } = require('node:crypto');
const fixtureAdmin = 'fixture-admin-openid-0000001';
async function webFixture(exportService: unknown) {
  let document = { revision: 0, bootstrapOpenId: fixtureAdmin, bootstrapName: '演示管理员', payload: '' };
  const journal = new Map();
  const handler = createHandler({
    read: async () => ({ ...document }),
    commit: async (revision: number, payload: string) => {
      if (document.revision !== revision) return false;
      document = { ...document, revision: revision + 1, payload };
      return true;
    },
    exportService,
    exportJournal: {
      read: async (k: string) => journal.get(k),
      insert: async (k: string, r: unknown) => {
        journal.set(k, r);
        return r;
      },
    },
    env: {
      SENCHE_ADMIN_URL: 'https://senche.space/mini',
      SENCHE_WAREHOUSE_SIGNING_KEY: randomBytes(32).toString('hex'),
    },
    temporaryUrls: async () => [],
  });
  const context = { APPID: APP_ID, ENV: 'isolated-test' };
  const native = (action: string, args: unknown[] = [], openId = fixtureAdmin) =>
    handler({ action, args }, { ...context, OPENID: openId });
  const web = (command: object, grant: object) => handler(command, context, grant);
  const result = await native('getSnapshot');
  if (!result.ok) throw Error(result.message);
  const payload = JSON.parse(document.payload);
  payload.state.users.find((u: { id: string }) => u.id === result.data.user.id).sampleExport = true;
  document = { ...document, payload: JSON.stringify(payload), revision: document.revision + 1 };
  return { native, web, fixtureAdmin };
}
module.exports = { webFixture };
