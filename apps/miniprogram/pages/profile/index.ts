const warehouse = require('../../services/warehouse-api');
const { toast } = require('../../services/page-utils');

type FieldEvent = { currentTarget: { dataset: { field: string } }; detail: { value: string } };

Page({
  data: {
    loading: true,
    saving: false,
    required: false,
    loadError: '',
    error: '',
    form: { name: '', phone: '', department: '', position: '' },
    errors: { name: '', phone: '' },
  },
  onLoad(options: { required?: string } = {}) {
    this.required = options.required === '1';
    this.setData({ required: this.required });
  },
  onShow() { return this.load(); },
  async load() {
    this.setData({ loading: true, loadError: '' });
    try {
      const profile = await warehouse.getProfile();
      if (this.required && profile && profile.complete) {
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
        errors: { name: '', phone: '' },
        error: '',
      });
    } catch (error) {
      this.setData({ loading: false, loadError: error?.message || '个人信息读取失败，请重试' });
    }
  },
  input(event: FieldEvent) {
    const field = event.currentTarget.dataset.field;
    if (!['name', 'phone', 'department', 'position'].includes(field)) return;
    this.setData({ ['form.' + field]: event.detail.value, ['errors.' + field]: '', error: '' });
  },
  validate() {
    const form = this.data.form;
    const errors = { name: '', phone: '' };
    const name = String(form.name || '').trim();
    const phone = String(form.phone || '').trim();
    if (!name) errors.name = '请输入姓名';
    else if (name.length > 40) errors.name = '姓名最多 40 个字';
    if (!phone) errors.phone = '请输入手机号';
    else if (!/^1[3-9][0-9]{9}$/.test(phone)) errors.phone = '请输入 11 位手机号';
    return errors;
  },
  async save() {
    if (this.data.saving) return;
    const errors = this.validate();
    if (errors.name || errors.phone) {
      this.setData({ errors });
      return;
    }
    const form = this.data.form;
    const required = this.required;
    this.setData({ saving: true, error: '', errors: { name: '', phone: '' } });
    try {
      await warehouse.saveProfile({
        name: String(form.name || '').trim(),
        phone: String(form.phone || '').trim(),
        department: String(form.department || '').trim(),
        position: String(form.position || '').trim(),
      });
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
      this.setData({ saving: false, error: error?.message || '保存失败，请重试' });
    }
  },
  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/samples/index' }) });
    else wx.reLaunch({ url: '/pages/samples/index' });
  },
});
