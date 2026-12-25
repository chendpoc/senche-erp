Page({
  data: {
    error: '',
  },
  onLoad() {
    this.openTodo();
  },
  openTodo() {
    this.setData({ error: '' });
    wx.reLaunch({
      url: '/pages/samples/index?tab=todo',
      fail: () => this.setData({ error: '未能打开待办，请重试' }),
    });
  },
});
