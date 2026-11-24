type CardData = { name: string; number: string; category: string[]; picture: string; points: string[] };
type Line = { text: string; font: string; color: string; x: number; y: number };
const WIDTH = 358;
const PADDING = 14;
const PHOTO = 88;

function layout(ctx, data: CardData) {
  const x = data.picture ? PADDING + PHOTO + 12 : PADDING;
  const width = WIDTH - x - PADDING;
  const lines: Line[] = [];
  let top = PADDING;
  function paragraph(text: string, size: number, color: string, bold = false) {
    if (!text) return;
    const font = (bold ? 'bold ' : '') + size + 'px sans-serif';
    ctx.font = font;
    let line = '';
    const next = () => {
      lines.push({ text: line, font, color, x, y: top });
      top += size + 5;
      line = '';
    };
    for (const ch of Array.from(text)) {
      if (ch === '\n') { next(); continue; }
      if (line && ctx.measureText(line + ch).width > width) next();
      line += ch;
    }
    if (line) next();
    top += 3;
  }
  paragraph(data.name, 17, '#181818', true);
  paragraph(data.number, 12, '#0052d9');
  paragraph(data.category.join(' / '), 12, '#666666');
  top += 3;
  for (const point of data.points) paragraph(point, 14, '#333333');
  return { lines, height: Math.max(top + PADDING, data.picture ? PHOTO + PADDING * 2 : 0) };
}

type CardImage = { width: number; height: number; src: string; onload: () => void; onerror: () => void };
type CardContext = {
  font: string; fillStyle: string; textBaseline: string;
  measureText(text: string): { width: number };
  scale(x: number, y: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: CardImage, ...coordinates: number[]): void;
  fillText(text: string, x: number, y: number): void;
};
type CardCanvas = { width: number; height: number; getContext(type: '2d'): CardContext; createImage(): CardImage };
function selector(component): Promise<CardCanvas> {
  return new Promise((resolve, reject) => component.createSelectorQuery().select('#selling-canvas')
    .fields({ node: true }).exec(rows => rows?.[0]?.node ? resolve(rows[0].node) : reject(new Error('画布暂不可用'))));
}

async function renderPng(component, data: CardData, active: () => boolean) {
  const canvas = await selector(component);
  if (!active()) return '';
  let bitmap;
  if (data.picture) {
    const local: string = await new Promise((resolve, reject) => wx.getImageInfo({
      src: data.picture, success: info => resolve(info.path), fail: reject,
    }));
    if (!active()) return '';
    bitmap = canvas.createImage();
    await new Promise<void>((resolve, reject) => {
      bitmap.onload = resolve;
      bitmap.onerror = reject;
      // getImageInfo returns a package-relative path for bundled pictures.
      bitmap.src = local.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(local) ? local : '/' + local;
    });
  }
  if (!active()) return '';
  const ctx = canvas.getContext('2d');
  const { lines, height } = layout(ctx, data);
  const ratio = Math.min(2, 4096 / height);
  canvas.width = Math.ceil(WIDTH * ratio);
  canvas.height = Math.ceil(height * ratio);
  ctx.scale(ratio, ratio);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, WIDTH, height);
  if (bitmap) {
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, PADDING, PADDING, PHOTO, PHOTO);
  }
  ctx.textBaseline = 'top';
  for (const line of lines) {
    ctx.font = line.font;
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, line.x, line.y);
  }
  return new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas, fileType: 'png', destWidth: canvas.width, destHeight: canvas.height,
    success: response => resolve(response.tempFilePath), fail: reject,
  }, component));
}

const options = {
  properties: {
    name: String, number: String, category: Array, picture: String, points: Array,
  },
  data: { filePath: '', error: '', saving: false, permissionDenied: false },
  observers: {
    'name, number, category, picture, points'() { if (this.canvasReady) this.render(); },
  },
  lifetimes: {
    ready() { this.canvasReady = true; this.render(); },
    detached() { this.canvasReady = false; this.round++; },
  },
  methods: {
    async render() {
      const round = this.round = (this.round || 0) + 1;
      const active = () => this.canvasReady && round === this.round;
      this.setData({ filePath: '', error: '', saving: false, permissionDenied: false });
      try {
        const filePath = await renderPng(this, this.properties, active);
        if (active()) this.setData({ filePath });
      } catch {
        if (active()) this.setData({ error: '卖点卡图片生成失败，请重试' });
      }
    },
    save() {
      const filePath = this.data.filePath;
      if (!filePath || this.data.saving) return;
      const round = this.round;
      const active = () => this.canvasReady && round === this.round;
      this.setData({ saving: true, permissionDenied: false });
      wx.saveImageToPhotosAlbum({ filePath,
        success: () => { if (active()) wx.showToast({ title: '已保存到相册', icon: 'success' }); },
        fail: error => {
          if (!active() || /cancel/i.test(error.errMsg || '')) return;
          this.setData({ permissionDenied: /denied|deny|auth/i.test(error.errMsg || '') });
          wx.showToast({ title: '未能保存到相册', icon: 'none' });
        },
        complete: () => { if (active()) this.setData({ saving: false }); },
      });
    },
  },
};
Component(options);
module.exports = { layout, options };
