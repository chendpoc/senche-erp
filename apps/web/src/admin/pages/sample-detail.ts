import template from './sample-detail-template.ts';
import { useDetailWorkflow } from './sample-detail-workflow.ts';
import { useDetailInventory } from './sample-detail-inventory.ts';
import { useDetailAttachments } from './sample-detail-attachments.ts';
import SampleExport from '../components/sample-export.ts';
import DossierDetail from '../components/dossier-detail.ts';
import { dossier, type Detail } from '../dossier.ts';
import { computed, defineComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import {
  receiptQr,
  type IntakeRow,
  permissionCode,
  preparationLabels,
  sampleReviewLabels,
  sampleListStage,
} from '@senche/constants';
import { ApiError, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { batchStatus } from '../pending-receipts.ts';
import { samplePages } from '../sample-pages.ts';
import type { Option, Page, Sample, SampleWorkspace } from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import { displaySampleStatus, formatSampleTime } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import SampleTimeline from '../components/sample-timeline.ts';
import BatchFields from '../components/batch-fields.ts';
import SampleStageOverview from '../components/sample-stage-overview.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SampleEditor from './sample-editor.ts';

export default defineComponent({
  components: {
    DossierDetail,
    SampleExport,
    PageHeader,
    SampleTimeline,
    SampleWorkflowForm,
    SampleStageOverview,
    BatchFields,
    SampleEditor,
  },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const samples = ref<Sample[]>([]),
      selected = ref<string>(),
      workspace = ref<SampleWorkspace>(),
      loading = ref(false),
      choosing = ref(false),
      denied = ref(false),
      workspaceError = ref(''),
      editing = ref(false),
      editorKey = ref(0),
      busy = ref('');
    const categories = ref<Option[]>([]),
      shelves = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]);
    const timelinePage = ref(1);
    const sampleId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const sample = computed(() => workspace.value?.sample);
    const can = session.can;
    const record = ref<Detail>();
    const view = ref('basic');

    const revision = ref(0);
    const context = {
      sample,
      sampleId,
      workspace,
      revision,
      view,
      busy,
      initialLoad,
      operationFailed,
    };
    const { resetWorkflow, ...flow } = useDetailWorkflow(context, users, denied, loadWorkspace);
    const { resetInventory, syncInventory, resetMove, startInspection, ...stock } =
      useDetailInventory(context, record, workspaceError);
    const attachments = useDetailAttachments(context);
    const { stockAction, stockActions, confirm } = stock;
    const { workflow, workflowEdit, openBound, handleStage, loadWorkflow } = flow;
    watch(
      () => route.hash,
      (hash) => {
        if (hash === '#inventory' || hash === '#receive') {
          view.value = 'basic';
          stockAction.value =
            hash === '#receive' && stockActions.value.some((a) => a.value === 'receive')
              ? 'receive'
              : (stockActions.value[0]?.value ?? '');
        }
      },
    );
    async function loadChoices() {
      choosing.value = true;
      try {
        samples.value = await samplePages((page, pageSize) =>
          request<Page<Sample>>('samples', { params: { page, pageSize } }),
        );
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品选项加载失败');
      } finally {
        choosing.value = false;
      }
    }
    function open(id: string) {
      if (id) router.push({ name: 'SampleDetail', params: { id } });
    }
    async function loadOptions(target: typeof categories, path: string) {
      const current = revision.value;
      try {
        const data = await request<{ rows: Option[] }>(path);
        if (current === revision.value) target.value = data.rows;
      } catch (cause) {
        if (current === revision.value)
          message.error(cause instanceof Error ? cause.message : '表单引用数据加载失败');
      }
    }
    async function loadWorkspace(keepOnFailure = false, includeRecord = false) {
      if (!sampleId.value) return;
      const current = revision.value;
      loading.value = true;
      denied.value = false;
      workspaceError.value = '';
      try {
        const [data, detail] = await Promise.all([
          request<SampleWorkspace>(`samples/${sampleId.value}/workspace`),
          includeRecord ? dossier<Detail>(sampleId.value, 'detail') : undefined,
        ]);
        if (current !== revision.value) return;
        if (includeRecord) {
          if (!detail?.enabled && (!workspace.value || record.value)) {
            void loadOptions(suppliers, 'master/suppliers/lookup');
            if (can(permissionCode.sysUserManage))
              void loadOptions(users, 'rbac/users?pageSize=200');
          }
          if (detail?.enabled && !record.value) resetWorkflow();
          record.value = detail?.enabled ? detail : undefined;
        }
        workspace.value = data;
        syncInventory();
        timelinePage.value = 1;
      } catch (cause) {
        if (current === revision.value) {
          denied.value = cause instanceof ApiError && [401, 403, 404].includes(cause.status);
          if (denied.value) resetWorkflow();
          else if (keepOnFailure) throw cause;
          if (!denied.value)
            workspaceError.value =
              cause instanceof Error && cause.message ? cause.message : '样品详情加载失败';
          workspace.value = undefined;
        }
        throw cause;
      } finally {
        if (current === revision.value) loading.value = false;
      }
    }
    async function reloadRecord() {
      const token = revision.value;
      try {
        const next = await dossier<Detail>(sampleId.value, 'detail');
        if (token === revision.value && next.enabled) record.value = next;
      } catch {
        message.warning('已提交，请刷新查看最新资料');
      }
    }
    async function refresh() {
      const token = revision.value;
      await loadWorkspace(false, true);
      if (token === revision.value && !record.value) await loadWorkflow();
    }
    async function initialLoad() {
      try {
        await refresh();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品详情加载失败');
      }
    }
    async function operationFailed(cause: unknown, fallback: string) {
      if (cause instanceof ApiError && cause.status === 409) {
        message.warning('数据已被他人更新，请刷新后再操作');
        const current = revision.value;
        await initialLoad();
        if (current !== revision.value) return;
        confirm.receiptBatchId = undefined;
        resetMove();
      } else {
        message.error(cause instanceof Error ? cause.message : fallback);
      }
    }
    async function intakeAction(row: IntakeRow) {
      const current = sample.value;
      if (!current || busy.value) return;
      if (row.action === 'edit') return edit();
      if (row.action === 'inspect') return startInspection(row.batchId);
      if (row.action === 'form') {
        if (row.form?.formVersionId) {
          if (
            !workflow.value?.boundForms?.some(
              (f) => f.taskId === row.form?.taskId && f.formVersionId === row.form?.formVersionId,
            )
          ) {
            return message.warning('当前无法打开此表单，请刷新后重试');
          }
          openBound(row.form);
        } else {
          if (row.form?.nodeKey) await handleStage(row.form.nodeKey);
        }
      } else if (row.action === 'receive' || row.action === 'confirm') {
        view.value = 'basic';
        stockAction.value = row.action;
        Object.assign(confirm, {
          receiptBatchId: row.batchId,
          shelfId: undefined,
          manufacturedOn: '',
          expiresOn: '',
        });
      }
      await nextTick();
      if (!workflowEdit.value)
        document.getElementById('inventory')?.scrollIntoView({ block: 'start' });
    }
    function transition(action: 'archive' | 'restart') {
      if (sample.value && !busy.value) transitionSample(sample.value, action, initialLoad);
    }
    function shelfName(id: string) {
      return shelves.value.find((row) => row.id === id)?.name || id || '未分配';
    }
    function edit() {
      editing.value = true;
      editorKey.value++;
    }
    async function saved() {
      editing.value = false;
      await refresh();
    }
    onBeforeUnmount(() => {
      revision.value++;
      attachments.closeAttachmentPreview();
    });
    watch(
      sampleId,
      (id) => {
        revision.value++;
        record.value = undefined;
        attachments.closeAttachmentPreview();
        view.value = 'basic';
        resetWorkflow();
        resetInventory();
        categories.value = [];
        shelves.value = [];
        suppliers.value = [];
        users.value = [];
        selected.value = undefined;
        workspaceError.value = '';
        denied.value = false;
        workspace.value = undefined;
        editing.value = false;
        busy.value = '';
        if (id) {
          void loadOptions(categories, 'master/categories/lookup');
          void loadOptions(shelves, 'master/shelves/lookup');
          initialLoad().then(async () => {
            if (sampleId.value !== id) return;
            if (
              route.hash === '#receive' &&
              stockActions.value.some((a) => a.value === 'receive')
            ) {
              view.value = 'basic';
              stockAction.value = 'receive';
            } else if (route.hash === '#inventory') {
              view.value = 'basic';
              stockAction.value = stockActions.value[0]?.value ?? '';
            }
            await nextTick();
            if (['#receive', '#inventory'].includes(route.hash))
              document.getElementById('inventory')?.scrollIntoView({ block: 'center' });
          });
        } else loadChoices();
      },
      { immediate: true },
    );
    function backToList() {
      if (history.state?.fromDossierList) router.back();
      else router.push('/samples');
    }
    return {
      backToList,
      permissionCode,
      record,
      reloadRecord,
      sampleId,
      samples,
      selected,
      workspace,
      sample,
      ...flow,
      ...stock,
      ...attachments,
      intakeAction,
      loading,
      choosing,
      denied,
      workspaceError,
      editing,
      editorKey,
      busy,
      categories,
      shelves,
      suppliers,
      can,
      open,
      refresh,
      initialLoad,
      shelfName,
      timelinePage,
      view,
      transition,
      edit,
      saved,
      preparationLabels,
      sampleReviewLabels,
      sampleListStage,
      statusColor,
      statusLabel,
      batchStatus,
      displaySampleStatus,
      formatSampleTime,
      receiptQr,
    };
  },
  template,
});
