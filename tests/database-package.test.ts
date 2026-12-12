import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const readJson = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8')) as {
  name?: string;
  dependencies?: Record<string, string>;
  exports?: Record<string, string>;
};

test('database is a shared package instead of a cloud function implementation detail', () => {
  const database = readJson('packages/database/package.json');
  const server = readJson('apps/server/package.json');
  const warehouse = readJson('cloudfunctions/sencheWarehouse/package.json');
  assert.equal(database.name, '@senche/database');
  assert.equal(database.exports?.['./auth'], './src/auth.ts');
  assert.equal(server.dependencies?.['@senche/database'], 'workspace:*');
  assert.equal(server.dependencies?.['@senche/warehouse'], undefined);
  assert.equal(warehouse.dependencies?.['@senche/database'], 'workspace:*');
  assert.equal(existsSync(new URL('../cloudfunctions/sencheWarehouse/postgres', import.meta.url)), false);
});
