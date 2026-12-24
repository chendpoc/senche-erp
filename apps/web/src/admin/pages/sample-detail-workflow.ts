import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { message } from 'ant-design-vue';
import { ApiError, request } from '../../request/admin-api.ts';
import { workflowActionLabels } from '../sample-format.ts';
import type { Option, WorkflowAction, WorkflowView } from '../model.ts';
import type { DetailContext } from './sample-detail-context.ts';
import { canRetryWorkflowRead, workflowVersionConflict } from '@senche/utils/workflow-stage';
import { informationTabs, primaryInformationTab } from '../sample-information-tabs.ts';

export function useDetailWorkflow(
  {
    sample,
    sampleId,
    workspace,
    revision,
    view,
    busy,
    initialLoad,
    operationFailed,
  }: DetailContext,
  users: Ref<Option[]>,
  denied: Ref<boolean>,
  loadWorkspace: (keepOnFailure: boolean) => Promise<void>,
) {
  const workflow = ref<WorkflowView>(),
    workflowLoading = ref(false),
    recoverDraft = ref(false),
    retryDraft = ref(false),
    workflowError = ref('');
  const workflowEdit = ref(false);
  const recordView = computed(() => {
    const w = workflow.value;
    const key = 'info_' + view.value;
    const fields = w?.records?.[key];
    if (!w || !fields || workspace.value?.blind) return;
    return {
      ...w,
      nodeKey: key,
      fields,
      allowedActions: ['update'] as WorkflowAction[],
      history: [],
      boundForms: [],
      activeNodes: [],
      title: '编辑资料',
    };
  });
  function goToRecord() {
    view.value = workflow.value?.nodeKey === 'N3_SAMPLE_AUDIT' ? 'qualification' : 'pricing';
    void nextTick(() =>
      document.getElementById('editable-record')?.scrollIntoView({ block: 'center' }),
    );
  }
  const selectedBound = ref('');
  const dataTabs = computed(() =>
    informationTabs(workflow.value).map((tab) => ({
      ...tab,
      nodes: tab.nodes.map((node) => ({
        ...node,
        overview: workflow.value?.overview
          ? {
              ...workflow.value.overview,
              infos: workflow.value.overview.infos.filter((n) => n.id === node.key),
            }
          : undefined,
      })),
    })),
  );
  const boundTab = (form: { taskId?: string; formVersionId?: string }) =>
    'form:' + form.taskId + ':' + form.formVersionId;
  const inlineWorkflow = computed(() => {
    if (!workflow.value) return;
    if (!selectedBound.value) return workflow.value;
    const b = workflow.value.boundForms?.find((form) => boundTab(form) === selectedBound.value);
    return (
      b &&
      ({
        ...b,
        shared: true,
        instanceId: workflow.value.instanceId,
        sampleId: sampleId.value,
        expectedVersion: workflow.value.expectedVersion,
      } as WorkflowView)
    );
  });
  function openBound(form: { taskId?: string; formVersionId?: string }) {
    selectedBound.value = boundTab(form);
    workflowEdit.value = true;
  }
  function boundForTab(key: string) {
    return (
      workflow.value?.boundForms?.filter(
        (form) => primaryInformationTab(form.nodeKey, workflow.value?.overview) === key,
      ) ?? []
    );
  }
  function closeWorkflow() {
    workflowEdit.value = false;
    selectedBound.value = '';
  }
  watch(dataTabs, (tabs) => {
    if (!tabs.some((tab) => tab.key === view.value)) view.value = 'basic';
  });
  const workflowUsers = computed(() => {
    if (users.value.length || workspace.value?.blind) return users.value;
    const current = sample.value;
    return current?.ownerId
      ? [{ id: current.ownerId, name: current.ownerName || current.ownerId }]
      : [];
  });
  let readId = 0;
  async function loadWorkflow(nodeKey?: string, recover = false) {
    if (!sampleId.value) return;
    const current = revision.value;
    const read = ++readId;
    workflowLoading.value = true;
    workflowError.value = '';
    try {
      const data = await request<WorkflowView | null>(`samples/${sampleId.value}/workflow`, {
        params: { nodeKey, overview: 1 },
      });
      if (current === revision.value && read === readId) {
        retryDraft.value = false;
        recoverDraft.value = recover;
        workflow.value = data ?? undefined;
        if (
          recover &&
          !data?.allowedActions.length &&
          !data?.boundForms?.some((b) => b.allowedActions.length)
        )
          message.warning('任务已变更，请查看当前进度');
      }
    } catch (cause) {
      if (current === revision.value && read === readId) {
        if (recover && cause instanceof ApiError && canRetryWorkflowRead(cause)) {
          retryDraft.value = true;
          return;
        }
        retryDraft.value = false;
        workflow.value = undefined;
        workflowError.value = cause instanceof Error ? cause.message : '当前节点表单加载失败';
      }
    } finally {
      if (current === revision.value && read === readId) {
        workflowLoading.value = false;
      }
    }
  }
  async function handleStage(key: string) {
    if (
      busy.value ||
      workflowLoading.value ||
      !dataTabs.value.some((tab) => tab.nodes.some((node) => node.key === key && node.selectable))
    )
      return;
    const current = revision.value;
    await loadWorkflow(key);
    if (current === revision.value && workflow.value?.nodeKey === key) {
      selectedBound.value = '';
      workflowEdit.value = true;
    }
  }
  async function refreshDraft() {
    if (!workflow.value || workflowLoading.value) return;
    const current = revision.value;
    await loadWorkflow(workflow.value.nodeKey, true);
    if (current !== revision.value || retryDraft.value) return;
    try {
      await loadWorkspace(true);
    } catch {
      if (current === revision.value && !denied.value)
        message.warning('样品信息加载失败，请刷新后重试');
    }
  }
  async function clearRevokedWorkflow() {
    closeWorkflow();
    workflow.value = undefined;
    retryDraft.value = false;
    await initialLoad();
    message.warning('办理权限已变化，请查看当前任务');
  }
  async function runWorkflow(input: {
    actionType: WorkflowAction;
    payload: Record<string, unknown>;
    comment?: string;
  }) {
    if (busy.value || workflowLoading.value || !workflow.value) return;
    const current = revision.value;
    busy.value = 'workflow';
    try {
      await request(`samples/${sampleId.value}/workflow`, {
        method: 'POST',
        body: {
          sampleId: sampleId.value,
          nodeKey: workflow.value.nodeKey,
          expectedVersion: workflow.value.expectedVersion,
          ...input,
        },
      });
      if (current !== revision.value) return;
      message.success(
        input.actionType === 'approve'
          ? '审批结果已保存'
          : workflowActionLabels[input.actionType] + '成功',
      );
      closeWorkflow();
      await initialLoad();
    } catch (cause) {
      if (current !== revision.value) return;
      if (workflowVersionConflict(cause)) await refreshDraft();
      else if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
        await clearRevokedWorkflow();
      else await operationFailed(cause, '流程操作失败');
    } finally {
      if (current === revision.value) busy.value = '';
    }
  }

  function resetWorkflow() {
    readId++;
    workflowLoading.value = false;
    closeWorkflow();
    workflow.value = undefined;
    retryDraft.value = false;
    recoverDraft.value = false;
    workflowError.value = '';
  }
  return {
    resetWorkflow,
    dataTabs,
    boundTab,
    boundForTab,
    openBound,
    workflowEdit,
    inlineWorkflow,
    recordView,
    goToRecord,
    closeWorkflow,
    workflow,
    workflowLoading,
    recoverDraft,
    retryDraft,
    clearRevokedWorkflow,
    refreshDraft,
    loadWorkflow,
    workflowError,
    workflowUsers,
    runWorkflow,
    handleStage,
  };
}
