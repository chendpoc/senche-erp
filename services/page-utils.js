function toast(title) { wx.showToast({ title, icon: 'none' }); }
function confirm(title, content, confirmText = '确认') {
  return new Promise((resolve) => wx.showModal({ title, content, confirmText, success: (res) => resolve(res.confirm), fail: () => resolve(false) }));
}
function eventValue(event) { return event.detail.value; }
function detail(id) { wx.navigateTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(id)}` }); }
function backToList() {
  const pages = getCurrentPages();
  if (pages.length > 1) wx.navigateBack();
  else wx.reLaunch({ url: '/pages/samples/index' });
}
module.exports = { toast, confirm, eventValue, detail, backToList };
