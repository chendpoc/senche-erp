import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceIdFrom } from '../cloudfunctions/sencheWarehouse/actions/warehouse-target.ts';

test('production requires the explicitly bound workspace and never derives one', () => {
  assert.equal(workspaceIdFrom({ SENCHE_WORKSPACE_ID: '65bfcd63b4754c74' }), '65bfcd63b4754c74');
  for (const env of [{}, { SENCHE_WORKSPACE_ID: '' }, { SENCHE_WORKSPACE_ID: 'not-a-workspace' }])
    assert.throws(() => workspaceIdFrom(env), /SENCHE_WORKSPACE_ID/);
});
