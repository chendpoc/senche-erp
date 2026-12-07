const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.Component = () => {};
const { layout, options } = require('../apps/miniprogram/components/selling-card/index.ts');

test('S8 uses only the visible identity, category and entered selling points, wrapping all of them', () => {
  const ctx = { font: '', measureText: (s: string) => ({ width: [...s].length * 13 }) };
  const data = { name: '保温杯', number: 'SY-3', picture: '', category: ['家居','杯壶'], points: ['易清洗','轻'.repeat(90)],
    cost: '189.00', contact: 'private' };
  const preview = layout(ctx, data);
  const text = preview.lines.map((line: {text: string}) => line.text).join('');
  assert.equal(text, '保温杯SY-3家居 / 杯壶易清洗' + '轻'.repeat(90));
  assert.ok(preview.height > 150);
  assert.ok(preview.lines.every((line: {x:number}) => line.x === 14));
});

test('the real canvas export passes the preview PNG to the album and ignores canceled saves and detached renders', async () => {
  let component;
  let getBitmap;
  let saved;
  let notice;
  const painted = [];
  const paintedText = [];
  const ctx = { measureText: (s: string) => ({width:s.length * 7}), scale(){},fillRect(){},
    fillText: (s: string) => paintedText.push(s), drawImage:(...args) => painted.push(args) };
  const canvas = { getContext:() => ctx, createImage() {
    const image = {width:400,height:200, set src(path) { getBitmap = path; queueMicrotask(() => this.onload()); }};
    return image;
  }};
  globalThis.wx = {
    getImageInfo: opt => opt.success({path:'assets/local-photo.png'}),
    canvasToTempFilePath: (opt, owner) => {
      assert.equal(owner,component); assert.equal(opt.canvas,canvas);
      assert.equal(opt.fileType,'png'); opt.success({tempFilePath:'wxfile://selling.png'});
    },
    saveImageToPhotosAlbum: opt => { saved = opt; }, showToast: opt => { notice = opt.title; },
  };
  component = { ...options.methods, canvasReady:true, data:{...options.data},
    properties:{name:'杯',number:'SY-8',category:['家居'],picture:'cover.jpg',points:['轻便']},
    setData(v){ Object.assign(this.data,v); },
    createSelectorQuery(){return {select(){return this;},fields(){return this;},exec(fn){fn([{node:canvas}]);}};} };
  await component.render();
  assert.equal(getBitmap,'/assets/local-photo.png');
  assert.equal(painted.length,1);
  assert.deepEqual(paintedText,['杯','SY-8','家居','轻便']);
  assert.equal(component.data.filePath,'wxfile://selling.png');
  component.save();
  assert.equal(saved.filePath,component.data.filePath);
  saved.fail({errMsg:'saveImageToPhotosAlbum:fail cancel'}); saved.complete();
  assert.equal(notice,undefined);
  component.save(); saved.success(); saved.complete();
  assert.equal(notice,'已保存到相册');
  const render = component.render();
  options.lifetimes.detached.call(component);
  await render;
  assert.equal(component.data.filePath,'');
});
