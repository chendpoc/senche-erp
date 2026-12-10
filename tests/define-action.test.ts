import assert from 'node:assert/strict';
import test from 'node:test';
import { defineAction } from '../cloudfunctions/sencheWarehouse/postgres/actions/define-action.ts';
import type { TransactionContext } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';

test('action policies reject inside the transaction and stop subsequent stages', async () => {
  for (const failure of ['', 'auth', 'perm', 'schema', 'handler', 'audit']) {
    const calls: string[] = [];
    const mark = (stage: string) => {
      calls.push(stage);
      if (stage === failure) throw new Error(stage);
    };
    const invoke = defineAction({
      tx: async <T>(run: (tx: TransactionContext) => Promise<T>) => {
        mark('begin');
        try {
          const result = await run({} as TransactionContext);
          mark('commit');
          return result;
        } catch (error) {
          mark('rollback');
          throw error;
        }
      },
      auth: async () => { mark('auth'); return 'actor'; },
      perm: async (_tx, actor) => { assert.equal(actor, 'actor'); mark('perm'); },
      schema: { parse: () => { mark('schema'); return 'parsed'; } },
      audit: async (_tx, _actor, result) => { assert.equal(result, 'saved'); mark('audit'); },
    }, async (_tx, _actor, input) => {
      assert.equal(input, 'parsed');
      mark('handler');
      return 'saved';
    });
    const expected = ['begin', 'auth', 'perm', 'schema', 'handler', 'audit', 'commit'];
    if (failure) {
      await assert.rejects(invoke('raw'), { message: failure });
      assert.deepEqual(calls, [...expected.slice(0, expected.indexOf(failure) + 1), 'rollback']);
    } else {
      assert.equal(await invoke('raw'), 'saved');
      assert.deepEqual(calls, expected);
    }
  }
});

test('action policies support legacy adapters without weakening authentication order', async () => {
  const calls: string[] = [];
  const invoke = defineAction({
    tx: async <T,>(run: (context: void) => Promise<T>) => {
      calls.push('legacy-tx');
      return run(undefined);
    },
    auth: async () => { calls.push('auth'); return 'legacy-actor'; },
  }, async (_context, actor, input: string) => {
    calls.push('handler');
    assert.equal(actor, 'legacy-actor');
    return input.toUpperCase();
  });
  assert.equal(await invoke('legacy'), 'LEGACY');
  assert.deepEqual(calls, ['legacy-tx', 'auth', 'handler']);
});
