const test = require('node:test');
const assert = require('node:assert/strict');
let component;
global.Component = options => { component = options; };
const { labelPdf } = require('../apps/miniprogram/components/sample-qr/index.ts');

test('label PDF embeds the unmodified raster and the cross-reference points to each actual object', () => {
  const jpeg = Uint8Array.of(255, 216, 255, 230, 0, 128, 255, 217);
  const bytes = Buffer.from(labelPdf(jpeg));
  const text = bytes.toString('latin1');
  assert.match(text, /\/Type \/Pages \/Kids \[3 0 R\] \/Count 1/);
  assert.match(text, /\/Width 600 \/Height 726/);
  assert.ok(bytes.includes(Buffer.from(jpeg)));
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  const records = text.slice(xref).split('\n');
  assert.deepEqual(records.slice(0, 2), ['xref', '0 6']);
  for (let i = 1; i <= 5; i++) {
    const offset = Number(records[2 + i].slice(0, 10));
    assert.ok(text.slice(offset).startsWith(i + ' 0 obj\n'));
  }
});

test('album and print hand over only the displayed label; closing or cancellation never reports success', async () => {
  const calls = [];
  let abort = false, dismiss = false;
  const ctx = { fillRect() {}, save() {}, restore() {}, translate() {}, fillText(s) { calls.push(s); } };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const query = { in() {return this;}, select() {return this;}, fields() {return this;}, exec(done) {done([{node:canvas}]);} };
  const page = { data: { status:'ready' }, properties: { payload:'senche://shelf/shelf-new', labelTitle:'货架', labelCode:'B-4', exportable:true },
    renderToken:1, createSelectorQuery:()=>query, setData(patch) {Object.assign(this.data,patch);} };
  global.wx = {
    env:{USER_DATA_PATH:'user'},
    canvasToTempFilePath(options) { calls.push(options.fileType); if(dismiss) page.properties.exportable=false; options.success({tempFilePath:'mock'}); },
    getFileSystemManager() { return { readFileSync:()=>new ArrayBuffer(8), writeFileSync:(_path, buffer)=>calls.push(Buffer.from(buffer).toString('ascii',0,4)) }; },
    saveImageToPhotosAlbum(options) { calls.push('album'); if(abort) options.fail({errMsg:'operation cancel'}); else options.success(); },
    openDocument(options) { calls.push(options.fileType+':'+options.showMenu); options.success(); },
    showToast(options) { calls.push(options.title); },
  };
  const run = format => component.methods.exportLabel.call(page,{currentTarget:{dataset:{format}}});
  await run('pdf');
  assert.deepEqual(calls,['货架','B-4','jpg','%PDF','pdf:true']);
  calls.length=0; await run('png');
  assert.deepEqual(calls,['货架','B-4','png','album','标签已保存到相册']);
  calls.length=0; abort=true; await run('png');
  assert.deepEqual(calls,['货架','B-4','png','album']);
  calls.length=0; dismiss=true; await run('pdf');
  assert.deepEqual(calls,['货架','B-4','jpg']);
});
