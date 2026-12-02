Component({
  properties: { runtime: { type: Object, value: null }, busy: Boolean, error: String },
  data: { task: null, action: null, taskIndex: 0, actionIndex: 0, reason: '', reopenTaskIds: [], localError: '' },
  observers: {
    runtime(runtime) {
      this.setData({ task: runtime?.tasks?.[0] || null, taskIndex: 0, action: null, actionIndex: 0,
        reason: '', reopenTaskIds: [], localError: '' });
    },
  },
  methods: {
    pickTask(e) {
      if (this.data.busy) return;
      const taskIndex = Number(e.detail.value);
      const task = this.data.runtime?.tasks?.[taskIndex];
      if (task) this.setData({ task, taskIndex, action: null, actionIndex: 0, reason: '', reopenTaskIds: [], localError: '' });
    },
    pickAction(e) {
      if (this.data.busy) return;
      const actionIndex = Number(e.detail.value);
      const action = this.data.task?.actions[actionIndex];
      if (action) this.setData({ action, actionIndex, reason: '', reopenTaskIds: [], localError: '' });
    },
    changeReason(e) { this.setData({ reason: e.detail.value, localError: '' }); },
    chooseReopens(e) { this.setData({ reopenTaskIds: e.detail.value, localError: '' }); },
    submitEmpty() { this.submitValues({ detail: { values: {}, attachments: [] } }); },
    submitValues(event) {
      const { runtime, task, action, reason, reopenTaskIds, busy } = this.data;
      if (!runtime || !task || busy) return;
      if (task.actions.length && !action) return this.setData({ localError: '请选择办理选项。' });
      if (action?.rework && (!reason.trim() || (action.reopenTasks.length > 0 && !reopenTaskIds.length))) {
        return this.setData({ localError: '请填写原因，并选择需要重开的任务。' });
      }
      if (event.detail.attachments.length) return this.setData({ localError: '暂不支持提交此项附件。' });
      this.setData({ localError: '' });
      this.triggerEvent('submit', {
        runtime: true, expectedRevision: runtime.revision, nodeId: runtime.currentNodeId,
        ...(task.taskId ? { taskId: task.taskId } : {}), formId: task.form?.id || '',
        values: event.detail.values,
        ...(action ? { selectedAction: action.value } : {}),
        ...(action?.rework ? { reason: reason.trim(), reopenTaskIds } : {}),
      });
    },
  },
});
