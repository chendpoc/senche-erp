const { choosePhotoFile, toast, openSheetDocument } = require('../../services/page-utils');
const { dossierVersion } = require('../../miniprogram_npm/@senche/utils/dossier');
module.exports = (api) => ({
  // The native file picker hides this page and disposes the form. Keep the
  // unsaved draft only on this page until the refreshed access check succeeds.
  pickDossierFile({ detail }) {
    const { dossier, user } = this.data;
    if (!user.id || this.fileDraft || dossier?.rights[this.section] !== 2) return;
    const pending = this.fileDraft = {
      ...detail, user: user.id, sample: dossier.id, section: this.section,
      ...dossierVersion(dossier),
    };
    const selected = (file, error = '') => {
      if (pending !== this.fileDraft) return;
      Object.assign(pending, { file, error, selected: true });
      this.resumeDossierFile();
    };
    const fail = (e) => selected(null, /cancel/.test(e.errMsg) ? '' : '文件选择失败，请重试');
    if (detail.type === 'image') return choosePhotoFile(selected, fail);
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      ...(detail.type === 'excel' ? { extension: ['xls', 'xlsx'] } : {}),
      success: ({ tempFiles }) => selected(tempFiles[0]),
      fail,
    });
  },
  async resumeDossierFile() {
    const p = this.fileDraft;
    if (!p?.selected || this.detailHidden || this.unloaded || this.data.loading) return;
    const { user, dossier: r } = this.data;
    if (!r || p.user !== user.id || p.sample !== r.id || p.section !== this.section ||
        r.archived || r.rights[p.section] !== 2 || p.template !== r.template ||
        p.revision !== r.revision || p.version !== r.version) {
      this.fileDraft = null;
      toast('资料已更新，请核对后重新编辑');
      return;
    }
    const form = this.selectComponent('#dossier-form');
    if (!form) return;
    if (p.file) {
      form.resumeFile({ ...p, busy: true });
      if (p.busy) return;
      p.busy = true;
      try {
        const value = await api.uploadFlowFile(p.file, p.sample);
        p.draft[p.key] = value;
        p.names[p.key] = p.file.name;
      } catch (err) {
        p.error = err.message || '上传失败，请重试';
      }
      p.file = null;
      p.busy = false;
      return this.resumeDossierFile();
    }
    this.fileDraft = null;
    form.resumeFile(p);
    if (p.names[p.key] && !p.error) toast('已上传，请保存修改');
  },
  async openHistoricalFile(event) {
    const fail = title => wx.showToast({ title, icon: 'none' });
    try {
      await require('../../services/dossier').openAttachment(this.data.dossier, event.currentTarget.dataset.key, fail);
    } catch (err) { fail(err.message); }
  },
  clearCover(e) {
    if (e.currentTarget.dataset.src === this.data.coverUrl) this.setData({ coverUrl: '' });
  },
  previewImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const group = this.data.photoSections.find(item => item.rows.some(row => row.index === index && row.src));
    if (group && this.data.sample) wx.navigateTo({ url: '/pages/sample-gallery/index?id=' + encodeURIComponent(this.data.sample.id) +
      '&group=' + encodeURIComponent(group.name) + '&index=' + index });
  },
  async previewDocument(event) {
    const revision = this.refreshRevision;
    const active = () => !this.unloaded && revision === this.refreshRevision;
    const fileId = event.currentTarget.dataset.file;
    const doc = fileId ? { fileId, name: event.currentTarget.dataset.name } : this.data.sample.documents[event.currentTarget.dataset.index];
    try {
      const result = await api.getSample(this.id);
      const url = result.documentUrls?.[doc.fileId];
      if (!url) throw new Error('附件不可用');
      if (active()) await openSheetDocument({ name: doc.name, url }, active);
    } catch {
      if (active()) wx.showToast({ title: '附件打开失败，请刷新重试', icon: 'none' });
    }
  },
  async previewSheet() {
    const revision = this.refreshRevision;
    try {
      const file = await api.getSampleSheet(this.id);
      const active = () => !this.unloaded && revision === this.refreshRevision;
      if (active()) await openSheetDocument(file, active);
    } catch (error) {
      if (error?.code !== 'ACTION_UNKNOWN') throw error;
      const { pendingRequest } = require('../../services/ui-request');
      await pendingRequest('商品信息表');
    }
  },
});
