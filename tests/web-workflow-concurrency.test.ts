import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';

const client = stripTypeScriptTypes(readFileSync(new URL('../apps/web/src/client.ts', import.meta.url), 'utf8'));

test('returning to the workflow page preserves the editing revision for saves and publishes', async () => {
  const server = { revision: 1, draft: { version: 1, nodes: [], transitions: [], forms: [], layout: {}, title: 'original' } };
  let currentScope = 'admin-A';
  const writes: [string, number][] = [];
  async function fetch(_url: string, request: { body: string }) {
    const { action, args } = JSON.parse(request.body);
    let data;
    if (action === 'getSnapshot') return { status: 401, json: () => ({ ok: false }) };
    if (action === 'workflow.getDraft') data = { ...structuredClone(server), publishedVersion: 0, scope: currentScope };
    if (action === 'workflow.saveDraft' || action === 'workflow.publish') {
      if (args[0].scope !== currentScope)
        return { status: 409, json: () => ({ ok: false, code: 'SCOPE', message: '管理员已变化。' }) };
      writes.push([action, args[0].expectedRevision]);
      if (args[0].expectedRevision !== server.revision)
        return { status: 409, json: () => ({ ok: false, message: '流程已更新，请刷新后重试。' }) };
      if (action === 'workflow.saveDraft') server.draft = args[0].draft;
      data = { revision: ++server.revision };
    }
    return { status: 200, json: () => ({ ok: true, data }) };
  }
  async function openBrowser() {
    class Element {
      innerHTML = '';
      textContent = '';
      onclick?: () => void;
      setAttribute() {} removeAttribute() {} close() {} append() {} replaceChildren() {} addEventListener() {}
      querySelector() { return new Element(); }
    }
    const elements = new Map<string, Element>();
    const getElementById = (id: string) => {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id)!;
    };
    const browser = createContext({
      structuredClone, fetch, TextEncoder, crypto, confirm: () => true,
      window: new Element(),
      document: { getElementById, createElement: () => new Element(), addEventListener() {}, body: new Element() },
    });
    const run = (script: string) => runInContext(script, browser);
    run(client);
    await tick();
    run('state = { samples: [] }');
    await run('workflowReleasePage()');
    return { run, save: async () => { getElementById('saveWorkflowDraft').onclick!(); await tick(); } };
  }

  const first = await openBrowser();
  const second = await openBrowser();
  first.run('releaseFile.title = "unsaved A"');
  second.run('releaseFile.title = "saved B"');
  await second.save();
  await first.run('workflowReleasePage()');
  await first.save();
  await assert.rejects(first.run('publishWorkflow()'), /流程已更新/);
  assert.equal(server.draft.title, 'saved B');
  assert.equal(server.revision, 2);
  await second.run('publishWorkflow()');
  await second.save();
  currentScope = 'admin-B';
  await assert.rejects(second.run('publishWorkflow()'), /管理员已变化/);
  assert.equal(second.run('releaseFile'), undefined);
  assert.equal(server.revision, 4);
  assert.deepEqual(writes, [
    ['workflow.saveDraft', 1], ['workflow.saveDraft', 1], ['workflow.publish', 1],
    ['workflow.publish', 2], ['workflow.saveDraft', 3],
  ]);
});
