const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');
const { PHOTO_KINDS, photoSections, backToList } = require('../../services/page-utils');

Page({
  data: {
    name: '样品图片',
    groupName: '',
    photos: [],
    current: 0,
    loading: true,
    error: '',
    navStyle: '',
  },
  onLoad(options: { id: string; group: string; index: string }) {
    this.sampleId = options.id;
    this.groupName = [...PHOTO_KINDS, '未分类图片'].find(name => name === options.group || encodeURIComponent(name) === options.group) || '';
    this.requestedIndex = Number(options.index);
    const windowInfo = wx.getWindowInfo?.() || {};
    const capsule = wx.getMenuButtonBoundingClientRect?.();
    const statusBarHeight = Number.isFinite(windowInfo.statusBarHeight) ? windowInfo.statusBarHeight : 0;
    const navigationHeight = capsule && Number.isFinite(capsule.top) && Number.isFinite(capsule.height)
      ? Math.max(32, (capsule.top - statusBarHeight) * 2 + capsule.height)
      : 44;
    const rightGap = capsule && Number.isFinite(windowInfo.windowWidth) && Number.isFinite(capsule.left)
      ? Math.max(8, windowInfo.windowWidth - capsule.left + 8)
      : 16;
    this.setData({
      navStyle: `padding-top:${statusBarHeight}px;height:${statusBarHeight + navigationHeight}px;padding-right:${rightGap}px;`,
    });
  },
  async onShow() {
    const currentRead = beginPageRead(this);
    this.setData({ photos: [], current: 0, loading: true, error: '' });
    try {
      const result = await api.getSample(this.sampleId);
      if (!currentRead()) return;
      const sample = result?.sample;
      if (!sample) throw new Error('未找到可查看的样品');
      const group = photoSections(sample.images || [], sample.imageKinds, sample.imageUrls)
        .find(item => item.name === this.groupName);
      const photos = (group?.rows || []).filter(row => row.src);
      const current = Math.max(0, photos.findIndex(row => row.index === this.requestedIndex));
      this.setData({
        name: sample.name || '样品图片',
        groupName: this.groupName,
        photos,
        current,
        loading: false,
        error: '',
      });
      this.showCount();
    } catch (error) {
      if (currentRead()) this.setData({
        photos: [],
        current: 0,
        loading: false,
        error: error?.message || '暂时无法查看图片，请重试',
      });
    }
  },
  retry() {
    return this.onShow();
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
