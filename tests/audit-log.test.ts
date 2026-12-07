const test = require('node:test');
const assert = require('node:assert/strict');
test('audit filters combine an object, actor, action and inclusive dates; cancellation preserves applied filters', () => {
  const runtime = globalThis as Record<string, unknown>;
  let component;
  runtime.Component = (options) => { component = options; };
  require('../apps/miniprogram/components/audit-log/index.ts');
  delete runtime.Component;
  const rows = [
    {id:'1', sampleName:'杯', sampleCode:'SY-15',actor:'林悦',action:'修改样品',time:'2026-11-24 23:59:00'},
    {id:'2', objectName:'货架 A',objectId:'shelf-a',actor:'周宁',action:'新增货架',time:'2026-11-25 08:00:00'},
    {id:'3', sampleName:'杯',sampleCode:'SY-15',actor:'林悦',action:'修改样品',time:'2026-11-25 08:00:00'},
    {id:'catalog',objectKind:'category',objectId:'new-category',objectName:'家居 / 瓷器',actor:'周宁',action:'重命名分类',time:'2026-11-25 09:00:00',
      changes:[{field:'分类路径',before:'家居 / 陶瓷',after:'家居 / 瓷器'}]},
    {id:'old',sampleName:'旧日志',actor:'林悦',action:'新增样品',time:'2026-11-20 08:00:00'},
  ];
  const page = {...component.methods, data:{...structuredClone(component.data),rows},
    setData(patch) { Object.assign(this.data,patch); }};
  component.observers.rows.call(page,rows);
  assert.equal(page.data.visibleRows.length,5);
  Object.assign(page.data.draft,{object:'sy-15',actor:'林',action:'修改',since:'2026-11-24',until:'2026-11-24'});
  page.apply();
  assert.deepEqual(page.data.visibleRows.map((row) => row.id),['1']);
  page.edit(); page.data.draft.object='货架'; page.cancel();
  assert.equal(page.data.filters.object,'sy-15');
  page.edit(); page.data.draft.until='2026-11-23'; page.apply(); assert.ok(page.data.error);
  page.clear(); page.edit(); page.data.draft.object='shelf-a'; page.apply();
  assert.deepEqual(page.data.visibleRows.map((row) => row.id),['2']);
  page.inspect({currentTarget:{dataset:{id:'2'}}}); assert.equal(page.data.selected,'2');
  page.clear(); page.edit(); page.data.draft.object='瓷器'; page.apply();
  page.inspect({currentTarget:{dataset:{id:'catalog'}}});
  assert.equal(page.data.selected,'catalog');
  assert.deepEqual(page.data.visibleRows[0].changes,[{field:'分类路径',before:'家居 / 陶瓷',after:'家居 / 瓷器'}]);
  const replacement = {...rows[3], changes:[]};
  component.observers.rows.call(page,[replacement]);
  assert.deepEqual(page.data.currentEvent.changes,[]);
  component.observers.rows.call(page,[]); assert.equal(page.data.selected,''); assert.equal(page.data.currentEvent,null);
  page.clear(); page.searchObject({detail:{value:'旧日志'}});
  page.inspect({currentTarget:{dataset:{id:'old'}}});
  assert.equal(page.data.currentEvent.action,'新增样品'); page.closeDetail(); assert.equal(page.data.selected,'');
});
