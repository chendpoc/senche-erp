const { MAIN_TAB_ROUTES } = require('../../services/main-tabs');
import type { MainTab } from '../../services/main-tabs';

interface TabbarContext {
  data: {
    active: MainTab;
    local: boolean;
  };
  setData(patch: { todoBadge: string }): void;
  triggerEvent(name: 'change', detail: { value: MainTab }): void;
}

Component({
  properties: {
    active: { type: String, value: 'library' },
    expanded: { type: Boolean, value: false },
    local: { type: Boolean, value: false },
    meetingVisible: { type: Boolean, value: true },
    supplierVisible: { type: Boolean, value: true },
    todoCount: { type: Number, value: 0 },
  },
  data: {
    todoBadge: '',
  },
  observers: {
    todoCount(this: TabbarContext, count: number) {
      this.setData({ todoBadge: count > 0 ? (count >= 100 ? '99+' : String(count)) : '' });
    },
  },
  methods: {
    handleTabTap(this: TabbarContext, event: { currentTarget: { dataset: { value?: MainTab } } }) {
      const value = event.currentTarget.dataset.value;
      if (!value || !MAIN_TAB_ROUTES[value] || value === this.data.active) return;
      if (this.data.local && value !== 'meeting' && value !== 'supplier') {
        this.triggerEvent('change', { value });
        return;
      }
      wx.reLaunch({ url: MAIN_TAB_ROUTES[value] });
    },
  },
});
