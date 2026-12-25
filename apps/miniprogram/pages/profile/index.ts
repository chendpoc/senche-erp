const { beginPageRead, cancelPageRead, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const warehouse = require('../../services/warehouse-api');
const { toast } = require('../../services/page-utils');

type FieldEvent = { currentTarget: { dataset: { field: string } }; detail: { value: string } };

const emptyForm = () => ({ name: '', phone: '', department: '', position: '' });
const emptyErrors = () => ({ name: '', phone: '' });

Page({
  data: {
    loading: true,
    busy: false,
    saving: false,
    required: false,
    loadError: '',
    error: '',
    form: emptyForm(),
    errors: emptyErrors(),
  },
  onLoad(options: { required?: string } = {}) {
    this.required = options.required === '1';
    this.setData({ required: this.required });
  },
  onShow() { return this.load(); },
  onHide() {
    cancelPageRead(this);
    this.submitSession = null;
    this.setData({ loading: true, busy: false, saving: false, form: emptyForm(), errors: emptyErrors(), error: '', loadError: '' });
  },
  onUnload() {
    this.gone = true;
    cancelPageRead(this);
    this.submitSession = null;
  },
  onAdmissionLost(error) {
    cancelPageRead(this);
    this.submitSession = null;
    this.setData({ loading: false, busy: false, saving: false, form: emptyForm(), errors: emptyErrors(), error: '', loadError: error.message || '登录已失效，请重新登录' });
  },
  async load() {
    const current = beginPageRead(this);
    this.setData({ loading: true, loadError: '', error: '', form: emptyForm(), errors: emptyErrors() });
    try {
      const profile = await warehouse.getProfile();
      if (this.gone || !current()) return;
      if (this.required && profile && profile.complete) {
        this.setData({ loading: false });
        wx.reLaunch({ url: '/pages/samples/index' });
        return;
      }
      this.setData({
        loading: false,
        form: {
          name: profile?.name || '',
          phone: profile?.phone || '',
          department: profile?.department || '',
          position: profile?.position || '',
        },
        errors: emptyErrors(),
        error: '',
      });
    } catch (error) {
      if (this.gone || !current()) return;
      this.setData({ loading: false, form: emptyForm(), errors: emptyErrors(), loadError: error?.message || '个人信息读取失败，请重试' });
    }
  },
  input(event: FieldEvent) {
    if (this.data.saving || this.data.busy) return;
    const field = event.currentTarget.dataset.field;
    if (!['name', 'phone', 'department', 'position'].includes(field)) return;
    this.setData({ ['form.' + field]: event.detail.value, ['errors.' + field]: '', error: '' });
  },
  validate() {
    const form = this.data.form;
    const errors = emptyErrors();
    const name = String(form.name || '').trim();
    const phone = String(form.phone || '').trim();
    if (!name) errors.name = '请输入姓名';
    else if (name.length > 40) errors.name = '姓名最多 40 个字';
    if (!phone) errors.phone = '请输入手机号';
    else if (!/^1[3-9][0-9]{9}$/.test(phone)) errors.phone = '请输入 11 位手机号';
    return errors;
  },
  async save() {
    if (this.data.saving || this.data.busy) return;
    const errors = this.validate();
    if (errors.name || errors.phone) {
      this.setData({ errors });
      return;
    }
    const form = this.data.form;
    const required = this.required;
    const session = {};
    this.submitSession = session;
    const current = () => !this.gone && this.submitSession === session;
    await withSubmitLock(this, async () => {
      try {
        await warehouse.saveProfile({
          name: String(form.name || '').trim(),
          phone: String(form.phone || '').trim(),
          department: String(form.department || '').trim(),
          position: String(form.position || '').trim(),
        });
        if (!current()) return;
        this.setData({ saving: false });
        if (required) {
          wx.reLaunch({ url: '/pages/samples/index' });
          return;
        }
        toast('个人信息已保存');
        wx.navigateBack({
          fail: () => wx.reLaunch({ url: '/pages/samples/index' }),
        });
      } catch (error) {
        if (current()) this.setData({ error: error?.message || '保存失败，请重试' });
      } finally {
        if (current()) this.setData({ saving: false });
      }
    }, { saving: true, error: '', errors: emptyErrors() }, current);
  },
  goBack() {
    if (this.data.saving || this.data.busy) return;
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/samples/index' }) });
    else wx.reLaunch({ url: '/pages/samples/index' });
  },
});
