const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');
const { PHOTO_KINDS, photoSections, backToList } = require('../../services/page-utils');

Page({
  data: { name: '', photos: [], current: 0, loading: true, error: '' },
  onLoad(options: { id: string; group: string; index: string }) {
    this.sampleId = options.id;
    this.groupName = [...PHOTO_KINDS, '未分类图片'].find(name => name === options.group || encodeURIComponent(name) === options.group) || '';
    this.requestedIndex = Number(options.index);
  },
  async onShow() {
    const currentRead = beginPageRead(this);
    try {
      const result = await api.getSample(this.sampleId);
      if (!currentRead()) return;
      const sample = result?.sample;
      const group = sample && photoSections(sample.images || [], sample.imageKinds, sample.imageUrls)
        .find(item => item.name === this.groupName);
      const photos = (group?.rows || []).filter(row => row.src);
      const current = Math.max(0, photos.findIndex(row => row.index === this.requestedIndex));
      this.setData({ name: this.groupName, photos, current, loading: false, error: photos.length ? '' : '本组暂无可查看图片' });
      this.showCount();
    } catch {
      if (currentRead()) this.setData({ loading: false, error: '暂时无法查看图片，请返回档案重试' });
    }
  },
  onHide() { this.clearPhotos(); },
  onUnload() { this.clearPhotos(); },
  clearPhotos() {
    cancelPageRead(this);
    this.requestedIndex = this.data.photos[this.data.current]?.index ?? this.requestedIndex;
    this.setData({ photos: [], current: 0, loading: true, error: '' });
  },
  showCount() {
    const { name, photos, current } = this.data;
    wx.setNavigationBarTitle({ title: photos.length ? name + '　' + (current + 1) + '/' + photos.length : '样品图片' });
  },
  changePhoto(event: { detail?: { current?: number }; currentTarget: { dataset: { index?: number } } }) {
    const current = Number(event.detail?.current ?? event.currentTarget.dataset.index);
    if (!Number.isInteger(current) || !this.data.photos[current] || current === this.data.current) return;
    this.setData({ current });
    this.showCount();
  },
  zoom() {
    const { photos, current } = this.data;
    if (photos[current]) wx.previewImage({ current: photos[current].src, urls: photos.map(row => row.src) });
  },
  goBack: backToList,
});
