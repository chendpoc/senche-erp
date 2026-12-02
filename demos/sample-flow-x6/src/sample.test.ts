import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actors, canEdit, createSample, demoSamples, lookupSample, progress, qrPayload, saveStep } from './sample.ts';
import { links, positions, flowNodes } from './flow.ts';

const [admin, quality, buyer, , otherBuyer] = actors;
const submitted = demoSamples[0];

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const report = fields({ qualification: 'complete', capacity: '100 件 / 月', credentials: '证照已核验' });
const quote = fields({ market: '31', verified: '0' });
const receipt = fields({ carrier: '顺丰', tracking: 'SF-01', shelf: 'A-02', quantity: '3' });

test('each authenticated role may submit and receives a distinct sample number and code', () => {
  let samples = [...demoSamples];
  for (const actor of actors) {
    const next = createSample(samples, actor, fields({ name: '样品', supplier: '供应商', spec: '小号', quantity: '3' }));
    assert.equal(next.submitterId, actor.id);
    assert(!samples.some((sample) => sample.id === next.id || qrPayload(sample) === qrPayload(next)));
    assert.deepEqual(progress(next), { received: false, quality: false, pricing: false, ready: false });
    assert.equal(flowNodes(next).review.tone, 'active');
    samples = [...samples, next];
  }
});

test('price and quality are independently completable and join regardless of receipt', () => {
  const priced = saveStep(submitted, admin, 'pricing', quote, true);
  assert.equal(progress(priced).ready, false);
  const ready = saveStep(priced, quality, 'quality', report, true);
  assert.deepEqual(progress(ready), { received: false, quality: true, pricing: true, ready: true });
  assert.equal(flowNodes(ready).decision.tone, 'active');
  assert.equal(flowNodes(ready).inbound.tone, 'active');
  assert.equal(progress({ ...ready, spec: '' }).ready, false);

  const inbound = saveStep(submitted, admin, 'inbound', receipt, true);
  assert.deepEqual(progress(inbound), { received: true, quality: false, pricing: false, ready: false });
  const reviewed = saveStep(inbound, quality, 'quality', report, true);
  assert.equal(progress(reviewed).ready, false);
  assert.equal(progress(saveStep(reviewed, admin, 'pricing', quote, true)).ready, true);
});

test('only valid reports and complete prices count, while drafts remain editable', () => {
  const draft = saveStep(submitted, quality, 'quality', fields({ qualification: 'in_progress' }), false);
  assert.equal(draft.quality?.qualification, 'in_progress');
  assert.equal(progress(draft).quality, false);
  assert.throws(() => saveStep(submitted, quality, 'quality', fields({ qualification: 'complete' }), true), /完成品控前/);
  assert.throws(() => saveStep(submitted, admin, 'pricing', fields({ market: '31' }), true), /完成核价前/);
  assert.throws(() => saveStep(submitted, admin, 'pricing', fields({ market: '-1' }), false), /非负/);
});

test('sample IDs and QR codes use the same submitter-based visibility and role-specific writes', () => {
  const token = qrPayload(submitted);
  assert.equal(lookupSample(demoSamples, admin, token)?.id, submitted.id);
  assert.equal(lookupSample(demoSamples, buyer, submitted.id)?.id, submitted.id);
  assert.equal(lookupSample(demoSamples, otherBuyer, submitted.id), undefined);
  assert.equal(lookupSample(demoSamples, otherBuyer, token), undefined);
  assert.throws(() => saveStep(submitted, admin, 'quality', report, true), /无权/);
  assert.throws(() => saveStep(submitted, quality, 'pricing', quote, true), /无权/);
  assert.equal(canEdit(buyer, submitted, 'inbound'), false);
});

test('all graph edges point right and only the review lanes join the decision', () => {
  for (const [source, target] of links) assert(positions[source][0] < positions[target][0]);
  assert.deepEqual(links.filter(([, target]) => target === 'decision').map(([source]) => source), ['quality', 'pricing']);
});
