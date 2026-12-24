const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const { formatDatasetEntries } = require('../../miniprogram_npm/@senche/utils/sample-view.js');
const { toast, sampleProgress } = require('../../services/page-utils');
module.exports = (api) => ({
  async loadDatasetRows() {
    const { sample, presentationMode, datasetRowsPending } = this.data;
    if (!sample || presentationMode || datasetRowsPending || this.detailHidden || this.unloaded) return;
    const revision = this.refreshRevision;
    const current = () => !this.detailHidden && !this.unloaded && this.refreshRevision === revision;
    this.setData({ datasetRows: [], datasetRowsPending: true, datasetRowsMessage: '' });
    try {
      const rows = await api.getWorkflowDatasetRows(sample.id);
      if (current()) this.setData({ datasetRows: rows.map((row, index) => ({
        index, datasetId: row.datasetId, at: row.at, details: formatDatasetEntries(row.values).join(' · '),
      })), datasetRowsMessage: rows.length ? '' : '此样品暂无填报记录' });
    } catch (error) {
      if (current()) this.setData({ datasetRowsMessage: error.message || '填报记录加载失败，请重试' });
    } finally {
      if (current()) this.setData({ datasetRowsPending: false });
    }
  },
  async loadFlowProgress() {
    const { sample, user } = this.data;
    if (!sample || this.detailHidden || this.unloaded) return;
    const canRequest = !sample.deleted && (user.role === 'admin' || (user.id && (user.id === sample.submitterId || sample.typeReadable === true)));
    const revision = this.refreshRevision;
    const request = this.flowRequest = (this.flowRequest || 0) + 1;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision && this.flowRequest === request;
    const canRead = canRequest && typeof api.getWorkflowRuntime === 'function';
    this.setData({ flowProgress: sampleProgress(sample, null, canRequest ? 'missing' : 'private'),
      flowPending: Boolean(canRead), flowRuntime: null, flowError: '', flowBusy: Boolean(this.flowSubmission) });
    if (!canRead) return;
    try {
      const runtime = await api.getWorkflowRuntime(sample.id);
      if (stillCurrent()) this.setData({ flowProgress: sampleProgress(sample, runtime), flowPending: false, flowRuntime: runtime });
    } catch (error) {
      if (!stillCurrent()) return;
      const availability = error?.code === errorCode.workflowAccess ? 'private'
        : ['ACTION', errorCode.workflowSetup].includes(error?.code) ? 'missing' : 'unavailable';
      this.setData({ flowProgress: sampleProgress(sample, null, availability), flowPending: false });
    }
  },
  async submitWorkflowTask(event) {
    const { sample, flowRuntime, flowBusy } = this.data;
    const input = event.detail;
    if (flowBusy || this.flowSubmission || this.data.busy || this.data.onsiteBusy || !sample || !flowRuntime || input.expectedRevision !== flowRuntime.revision
      || input.nodeId !== flowRuntime.currentNodeId || this.detailHidden || this.unloaded) return;
    const approval = flowRuntime.tasks?.some(task => task.id === input.nodeId && task.kind === 'approval');
    const command = { ...input, sampleId: sample.id };
    const fingerprint = JSON.stringify(command);
    if (this.workflowIntent?.fingerprint !== fingerprint) {
      this.workflowIntent = { fingerprint, requestId: 'flow-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) };
    }
    const intent = this.workflowIntent;
    const submission = this.flowSubmission = {};
    const revision = this.refreshRevision;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision;
    this.setData({ flowBusy: true, flowError: '' });
    try {
      await api.completeWorkflow({ ...command, requestId: intent.requestId });
      if (this.workflowIntent === intent) this.workflowIntent = null;
      if (stillCurrent()) {
        toast(approval ? '已审核通过' : '已提交办理');
        await this.loadFlowProgress();
      }
    } catch (error) {
      if (!stillCurrent()) return;
      if (approval && (error.code === errorCode.workflowConflict || error.code === errorCode.workflowAccess)) {
        if (this.workflowIntent === intent) this.workflowIntent = null;
        toast(error.code === errorCode.workflowConflict ? '流程已更新，正在查看最新结果' : '当前审核权限已变化');
        await this.loadFlowProgress();
        return;
      }
      this.setData({ flowError: error.message || '提交未完成，请重试。' });
    } finally {
      if (this.flowSubmission === submission) {
        this.flowSubmission = null;
        if (!this.unloaded) this.setData({ flowBusy: false });
      }
    }
  },
  refreshWorkflow() { if (!this.data.flowBusy) void this.loadFlowProgress(); },
});
