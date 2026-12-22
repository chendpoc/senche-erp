import { computed, defineComponent, nextTick, reactive, ref, watch } from 'vue';
import { message } from 'ant-design-vue';
import { session } from '../session.ts';
import { ApiError, fileBase64, request, uploadAttachment } from '../../request/admin-api.ts';
import type { Option, WorkflowAction, WorkflowField, WorkflowView } from '../model.ts';
import {
  canWriteWorkflowField,
  personalStages,
  hasWorkflowTriggerEdits,
  reconcileWorkflowDraft,
  reconcileWorkflowPreview,
  type WorkflowDraftRecovery,
  workflowVersionConflict,
  actionNeedsComment,
  emptyWorkflowValue,
  workflowApprovalBlocker,
  workflowSubmitLabel,
  workflowHistoryAction,
  workflowOptionAllowed,
  reviewChoice,
  meetingChoices,
} from '@senche/utils/workflow-stage';

export default defineComponent({
  name: 'SampleWorkflowForm',
  props: {
    sampleId: { type: String, required: true },
    workflow: { type: Object as () => WorkflowView, required: true },
    categories: { type: Array as () => Option[], required: true },
    shelves: { type: Array as () => Option[], required: true },
    suppliers: { type: Array as () => Option[], required: true },
    users: { type: Array as () => Option[], required: true },
    busy: { type: Boolean, default: false },
    recoverDraft: Boolean,
    hideTitle: Boolean,
    decisionOnly: Boolean,
  },
  emits: ['run', 'open', 'conflict', 'revoked'],
  setup(props, { emit }) {
    const projected = ref<WorkflowField[]>();
    const stages = computed(() => personalStages(props.workflow));
    const fields = computed(() => projected.value ?? stages.value.sample.forms.main.fields);
    const previewError = ref('');
    const previewStale = ref(false);
    const conflicts = ref<WorkflowField[]>([]);
    const notice = ref('');
    const noticeBox = ref<HTMLElement>();
    let owner = session.state.profile?.userId;
    const previewing = ref(false);
    let generation = 0;
    let pendingEdits: WorkflowDraftRecovery['pending'];
    const action = ref<WorkflowAction>('submit'),
      comment = ref(''),
      uploading = ref('');
    const skip = ref(false),
      returnNodeKeys = ref<string[]>([]);
    const draft = reactive<Record<string, unknown>>({}),
      changes = reactive<Record<string, unknown>>({});
    const selected = computed(() => {
      const selected = stages.value.selected.actions.find((a) => a.id === action.value);
      const blocked =
        !props.workflow.formVersionId &&
        ['standard-sample-v21', 'standard-sample-v1'].includes(props.workflow.definitionId ?? '')
          ? workflowApprovalBlocker(props.workflow.nodeKey, action.value, draft)
          : '';
      const missing =
        ['approve', 'submit'].includes(action.value) &&
        !skip.value &&
        fields.value.some(
          (field) =>
            field.required && writable(field) && emptyWorkflowValue(draft[field.field_key]),
        );
      const reason = blocked || (missing ? '请补齐必填资料' : '');
      return selected && reason ? { ...selected, enable: false, blocked: reason } : selected;
    });
    const qualificationReview = computed(
      () =>
        ['N3_SAMPLE_AUDIT', 'N4_PRE_PRICING'].includes(props.workflow.nodeKey) &&
        props.workflow.allowedActions.includes('approve') &&
        props.workflow.allowedActions.includes('reject'),
    );
    const otherReviewActions = computed(() =>
      props.workflow.allowedActions.filter((item) => item !== 'approve' && item !== 'reject'),
    );
    const decision = computed(() => selected.value?.decision?.field);
    const needsReason = computed(() =>
      actionNeedsComment(
        selected.value,
        decision.value ? draft[decision.value] : undefined,
        skip.value,
      ),
    );
    const targeted = computed(() => !!selected.value?.chooseTargets);
    const submitBlocker = computed(
      () =>
        selected.value?.blocked ||
        (targeted.value && !returnNodeKeys.value.length ? '请选择退回专项' : '') ||
        (needsReason.value && !comment.value.trim() ? '请填写原因' : '') ||
        (decision.value && !draft[decision.value] ? '请选择审批结果' : ''),
    );
    watch(action, () => {
      pendingEdits = undefined;
      skip.value = false;
      comment.value = '';
      returnNodeKeys.value = [];
    });
    watch([action, skip], () => {
      generation++;
      previewing.value = false;
      previewError.value = '';
      if (
        action.value !== 'reject' &&
        !skip.value &&
        !props.workflow.formVersionId &&
        fields.value.some((f) => f.affectsFields && Object.hasOwn(changes, f.field_key))
      )
        void preview();
    });
    watch(
      () => props.workflow,
      (workflow, previous) => {
        if (
          workflow.formVersionId &&
          owner === session.state.profile?.userId &&
          workflow.instanceId === previous?.instanceId &&
          (!props.recoverDraft || workflow.expectedVersion === previous?.expectedVersion) &&
          workflow.taskId === previous?.taskId &&
          workflow.formVersionId === previous?.formVersionId &&
          workflow.formRevision === previous?.formRevision &&
          workflow.allowedActions.join() === previous?.allowedActions.join()
        )
          return;
        const recovered =
          previous && props.recoverDraft && owner && owner === session.state.profile?.userId
            ? reconcileWorkflowDraft(
                { ...previous, fields: [...(projected.value ?? []), ...previous.fields] },
                workflow,
                action.value,
                changes,
                pendingEdits,
              )
            : undefined;
        owner = session.state.profile?.userId;
        pendingEdits = recovered?.pending;
        generation++;
        previewing.value = false;
        projected.value = undefined;
        previewError.value = '';
        conflicts.value = workflow.fields.filter((f) => recovered?.conflicts.includes(f.field_key));
        notice.value = '';
        if (!recovered) {
          skip.value = false;
          returnNodeKeys.value = [];
          action.value = workflow.allowedActions[0] ?? 'submit';
          comment.value = '';
        } else {
          if (!workflow.canSkip) skip.value = false;
          returnNodeKeys.value = returnNodeKeys.value.filter((k) =>
            workflow.returnOptions?.some((o) => o.value === k),
          );
          notice.value = recovered.dropped
            ? '流程已更新，仅保留仍可编辑的内容。请核对后再提交。'
            : '流程已更新，已保留你的填写。请核对后再提交。';
          void nextTick(() => noticeBox.value?.scrollIntoView({ block: 'nearest' }));
        }
        for (const key of Object.keys(draft)) delete draft[key];
        for (const key of Object.keys(changes)) delete changes[key];
        for (const field of workflow.fields)
          draft[field.field_key] =
            field.type === 'multi_select' && !Array.isArray(field.value) ? [] : field.value;
        if (recovered) {
          Object.assign(changes, recovered.values);
          Object.assign(draft, recovered.values);
          previewRecovered();
        }
      },
      { immediate: true },
    );
    function previewRecovered() {
      if (conflicts.value.length) return;
      if (!props.workflow.formVersionId && hasWorkflowTriggerEdits(props.workflow.fields, changes))
        void preview(false);
      else pendingEdits = undefined;
    }
    function resolveConflict(field: WorkflowField, useLatest: boolean) {
      if (useLatest) {
        delete changes[field.field_key];
        draft[field.field_key] = field.value;
      }
      conflicts.value = conflicts.value.filter((f) => f.field_key !== field.field_key);
      previewRecovered();
    }
    function writable(field: WorkflowField) {
      return (
        !!props.workflow.allowedActions.length &&
        !skip.value &&
        canWriteWorkflowField(field, action.value)
      );
    }
    function mark(field: WorkflowField) {
      if (!writable(field)) return;
      changes[field.field_key] = draft[field.field_key];
      if (field.affectsFields && !props.workflow.formVersionId) void preview();
    }
    async function preview(allowRefresh = true) {
      previewStale.value = false;
      const token = ++generation;
      previewing.value = true;
      previewError.value = '';
      const { sampleId, workflow } = props;
      try {
        const result = await request<{ fields: WorkflowField[] }>(
          `samples/${sampleId}/workflow/preview`,
          {
            method: 'POST',
            body: {
              sampleId,
              nodeKey: workflow.nodeKey,
              expectedVersion: workflow.expectedVersion,
              actionType: action.value,
              payload: Object.fromEntries(
                fields.value
                  .filter(
                    (f) => f.affectsFields && writable(f) && Object.hasOwn(changes, f.field_key),
                  )
                  .map((f) => [f.field_key, changes[f.field_key]]),
              ),
            },
          },
        );
        if (token !== generation) return;
        projected.value = result.fields;
        const pending = reconcileWorkflowPreview(pendingEdits, result.fields, action.value);
        pendingEdits = undefined;
        if (pending) {
          Object.assign(changes, pending.values);
          Object.assign(draft, pending.values);
          conflicts.value = result.fields.filter((f) => pending.conflicts.includes(f.field_key));
        }
        const visible = new Set(result.fields.map((f) => f.field_key));
        for (const key of Object.keys(changes)) {
          if (visible.has(key)) continue;
          delete changes[key];
          delete draft[key];
        }
        for (const f of result.fields) {
          if (!Object.hasOwn(draft, f.field_key) || f.permission === 'readonly')
            draft[f.field_key] = f.value;
        }
      } catch (error) {
        if (token !== generation) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status))
          return emit('revoked');
        previewStale.value = workflowVersionConflict(error);
        if (previewStale.value && allowRefresh) return emit('conflict');
        previewError.value = previewStale.value
          ? '流程再次更新，请重新核对'
          : error instanceof Error
            ? error.message
            : '刷新表单失败';
      } finally {
        if (token === generation) previewing.value = false;
      }
    }
    function options(field: WorkflowField) {
      const source =
        field.reference === 'biz_category'
          ? props.categories
          : field.reference === 'biz_shelf'
            ? props.shelves
            : field.reference === 'biz_supplier'
              ? props.suppliers
              : field.reference === 'sys_user'
                ? props.users
                : undefined;
      if (source) return source.map((row) => ({ value: row.id, label: row.name }));
      return (field.options ?? field.validation?.options ?? [])
        .filter((value) => workflowOptionAllowed(props.workflow, value))
        .map((value) => ({
          value,
          label: reviewChoice(field.field_key, value),
        }));
    }
    function display(field: WorkflowField) {
      return formatValue(field, draft[field.field_key]);
    }
    function formatValue(field: WorkflowField, value: unknown) {
      if (['image', 'file'].includes(field.type)) return value ? '已上传' : '—';
      if (Array.isArray(value)) return value.join('、') || '—';
      if (value === null || value === undefined || value === '') return '—';
      if (typeof value === 'object') return JSON.stringify(value);
      const matched = options(field).find((option) => option.value === value);
      return matched?.label ?? String(value);
    }
    function payload() {
      return Object.fromEntries(
        fields.value
          .filter((field) => writable(field) && Object.hasOwn(changes, field.field_key))
          .map((field) => [field.field_key, changes[field.field_key]]),
      );
    }
    const meeting = computed(
      () =>
        !props.workflow.formVersionId &&
        props.workflow.definitionId === 'standard-sample-v21' &&
        ['N5_PRODUCT_MEETING', 'END_KEEP'].includes(props.workflow.nodeKey) &&
        props.workflow.allowedActions.includes('submit'),
    );
    function decide(value?: string) {
      if (
        !meeting.value ||
        props.busy ||
        previewing.value ||
        previewError.value ||
        conflicts.value.length
      )
        return;
      const actionType = value === 'note' ? 'update' : 'submit';
      if (!props.workflow.allowedActions.includes(actionType)) return;
      const payload: Record<string, unknown> = {};
      if (Object.hasOwn(changes, 'meeting_feedback'))
        payload.meeting_feedback = changes.meeting_feedback;
      if (value && value !== 'note') payload.product_decision = value;
      emit('run', { actionType, payload });
    }
    function run() {
      if (meeting.value) return;
      if (
        props.busy ||
        conflicts.value.length ||
        previewing.value ||
        uploading.value ||
        previewError.value ||
        !selected.value?.enable ||
        submitBlocker.value
      )
        return;
      if (needsReason.value && !comment.value.trim()) return message.warning('请填写原因');
      if (targeted.value && !returnNodeKeys.value.length) return message.warning('请选择退回专项');
      if (decision.value && !draft[decision.value]) return message.warning('请选择审批结果');
      emit('run', {
        ...(props.workflow.formVersionId
          ? {
              nodeKey: props.workflow.nodeKey,
              formVersionId: props.workflow.formVersionId,
              taskId: props.workflow.taskId,
              formRevision: props.workflow.formRevision,
            }
          : {}),
        actionType: action.value,
        ...(skip.value ? { skip: true } : {}),
        ...(targeted.value ? { returnNodeKeys: returnNodeKeys.value } : {}),
        payload: decision.value
          ? { ...payload(), [decision.value]: draft[decision.value] }
          : payload(),
        comment: comment.value.trim() || undefined,
      });
    }
    async function upload(file: File, field: WorkflowField) {
      if (props.busy || uploading.value || !writable(field)) return false;
      if (field.field_key.endsWith('_bom_file') && !/\.xlsx?$/i.test(file.name)) {
        message.warning('请上传填好的 Excel 文件（.xls 或 .xlsx）');
        return false;
      }
      const limit = props.workflow.shared ? 10 : 2;
      if (!file.size || file.size > limit * 1024 * 1024) {
        message.warning('请选择不超过 ' + limit + ' MB 的附件');
        return false;
      }
      const token = generation;
      uploading.value = field.field_key;
      try {
        const result = props.workflow.shared
          ? { fileId: await uploadAttachment(file, props.sampleId) }
          : await request<{ fileId: string }>(`samples/${props.sampleId}/workflow/attachments`, {
              method: 'POST',
              body: {
                sampleId: props.sampleId,
                nodeKey: props.workflow.nodeKey,
                formVersionId: props.workflow.formVersionId,
                taskId: props.workflow.taskId,
                fieldKey: field.field_key,
                expectedVersion: props.workflow.expectedVersion,
                payload: payload(),
                fileName: file.name,
                contentBase64: await fileBase64(file),
              },
            });
        if (token !== generation) return false;
        draft[field.field_key] = result.fileId;
        changes[field.field_key] = result.fileId;
        message.success('附件已上传，提交表单后生效');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件上传失败');
      } finally {
        uploading.value = '';
      }
      return false;
    }
    return {
      conflicts,
      notice,
      noticeBox,
      resolveConflict,
      workflowHistoryAction,
      historyValue(key: string, value: unknown) {
        const field = props.workflow.fields.find((f) => f.field_key === key);
        return field ? formatValue(field, value) : '—';
      },
      action,
      skip,
      returnNodeKeys,
      needsReason,
      targeted,
      selected,
      qualificationReview,
      meeting,
      meetingChoices,
      decide,
      shownFields: computed(() =>
        props.decisionOnly && qualificationReview.value
          ? []
          : meeting.value
            ? fields.value.filter((f) => f.field_key === 'meeting_feedback')
            : fields.value,
      ),
      submitBlocker,
      submitLabel: computed(() =>
        props.workflow.nodeKey.startsWith('info_')
          ? '保存资料'
          : workflowSubmitLabel(props.workflow, action.value, draft),
      ),
      otherReviewActions,
      retryPreview: () => (previewStale.value ? emit('conflict') : preview()),
      previewError,
      comment,
      uploading,
      fields,
      previewing,
      draft,
      writable,
      mark,
      options,
      display,
      formatValue,
      run,
      upload,
      actionLabel: (a: WorkflowAction) =>
        stages.value.selected.actions.find((item) => item.id === a)?.label,
    };
  },
  template: `
    <div class="workflow-form">
      <div v-if="!hideTitle || workflow.formVersionId" class="workflow-node-heading"><div><span v-if="workflow.formVersionId" class="section-kicker">{{workflow.required ? '必填附表' : '选填附表'}}</span><h3 v-if="!hideTitle">{{ workflow.title }}</h3></div></div>
      <div v-if="notice" ref="noticeBox" role="alert">
        <a-alert type="warning" show-icon :message="conflicts.length ? '以下内容也被他人修改，请选择要保留的值' : notice">
          <template #description v-if="conflicts.length">
            <div v-for="field in conflicts" :key="field.field_key">
              <strong>{{field.label}}</strong>
              <div>
                <a-button type="link" size="small" @click="resolveConflict(field,true)">使用新值</a-button>
                <span>{{formatValue(field,field.value)}}</span>
              </div>
              <div>
                <a-button type="link" size="small" @click="resolveConflict(field,false)">保留我的</a-button>
                <span>{{display(field)}}</span>
              </div>
            </div>
          </template>
        </a-alert>
      </div>
      <a-form v-show="!conflicts.length" layout="vertical" aria-label="当前节点表单" :disabled="busy || !!conflicts.length" @submit.prevent="run">
        <a-form-item v-if="workflow.allowedActions.length > 1 && !qualificationReview && !meeting" label="选择操作">
          <a-radio-group v-model:value="action" :disabled="busy || Boolean(uploading)">
            <a-radio-button v-for="item in workflow.allowedActions" :key="item" :value="item">{{ actionLabel(item) }}</a-radio-button>
          </a-radio-group>
        </a-form-item>
        <a-form-item v-if="workflow.canSkip && action==='submit'">
          <a-checkbox v-model:checked="skip">跳过此项并填写原因</a-checkbox>
        </a-form-item>
        <a-form-item v-if="targeted" label="退回专项" required>
          <a-checkbox-group v-model:value="returnNodeKeys" :options="workflow.returnOptions"/>
        </a-form-item>
        <div v-if="!skip" class="form-grid">
          <a-form-item v-for="field in shownFields" :key="field.field_key" :style="['meeting_feedback','risk_reason'].includes(field.field_key)?{gridColumn:'1 / -1'}:{}" :label="field.label"  :required="field.required">
            <a-radio-group v-if="writable(field) && ['supplier_risk_free','credentials_complete','quality_result','qc_passed','order_decision'].includes(field.field_key)" v-model:value="draft[field.field_key]" :options="options(field)" @change="mark(field)"/>
            <a-button v-else-if="!writable(field) && ['file','image'].includes(field.type) && draft[field.field_key]" type="link" @click="$emit('open',draft[field.field_key])">查看附件</a-button>
            <span v-else-if="!writable(field)" class="readonly-field">{{ display(field) }}</span>
            <a-select v-else-if="field.type === 'select' || field.type === 'reference'" v-model:value="draft[field.field_key]"
              :options="options(field)" show-search option-filter-prop="label" placeholder="请选择" @change="mark(field)" />
            <a-select v-else-if="field.type === 'multi_select'" v-model:value="draft[field.field_key]" mode="multiple"
              :options="options(field)" placeholder="请选择" @change="mark(field)" />
            <a-input v-else-if="field.type === 'date'" v-model:value="draft[field.field_key]" type="date" @change="mark(field)" />
            <a-textarea v-else-if="field.type === 'long_text'" v-model:value="draft[field.field_key]" :placeholder="field.validation?.placeholder" :rows="3" @input="mark(field)" />
            <a-input-number v-else-if="field.type === 'number' || field.type === 'decimal'" v-model:value="draft[field.field_key]"
              :min="field.validation?.min" :max="field.validation?.max" style="width: 100%" @change="mark(field)" />
            <div v-else-if="field.type === 'image' || field.type === 'file'" class="workflow-upload">
              <a-upload :accept="field.field_key.endsWith('_bom_file') ? '.xls,.xlsx' : field.type === 'image' ? 'image/jpeg,image/png,image/webp' : workflow.shared ? '.jpg,.jpeg,.png,.pdf,.xls,.xlsx,.doc,.docx' : '.jpg,.jpeg,.png,.pdf,.xlsx,.docx'"
                :show-upload-list="false" :before-upload="file => upload(file, field)">
                <a-button :loading="uploading === field.field_key">{{ draft[field.field_key] ? '更换附件' : field.field_key.endsWith('_bom_file') ? '上传 Excel' : '选择附件' }}</a-button>
              </a-upload>
              <a-button v-if="draft[field.field_key]" type="link" @click="$emit('open',draft[field.field_key])">查看附件</a-button>
            </div>
            <a-input v-else v-model:value="draft[field.field_key]" :placeholder="field.validation?.placeholder" @input="mark(field)" />
          </a-form-item>
        </div>
        <a-form-item v-if="needsReason" label="操作原因" required><a-textarea v-model:value="comment" :rows="3" :maxlength="1000" /></a-form-item>
        <a-alert v-if="previewError" type="error" :message="previewError" show-icon>
          <template #action><a-button size="small" @click="retryPreview">重试</a-button></template>
        </a-alert>
        <a-alert v-else-if="!meeting && submitBlocker" type="info" :message="submitBlocker" show-icon />
        <a-space v-if="meeting" wrap :size="12">
          <a-button v-if="workflow.nodeKey==='END_KEEP'" type="primary" :disabled="busy" @click="decide()">重新上会</a-button>
          <template v-else>
            <a-button v-if="workflow.allowedActions.includes('update')" :disabled="busy" @click="decide('note')">保存备注</a-button>
            <a-button v-for="choice in meetingChoices" :key="choice.value" :type="choice.value==='selected'?'primary':'default'" :danger="choice.value==='eliminated'" :disabled="busy" @click="decide(choice.value)">{{choice.label}}</a-button>
          </template>
        </a-space>
        <a-space v-else wrap>
          <template v-if="qualificationReview">
            <a-button :disabled="busy || Boolean(uploading) || previewing" @click="action=action==='approve'?'reject':'approve'">{{action==='approve'?'退回':'返回审核'}}</a-button>
            <a-button v-for="item in decisionOnly ? [] : otherReviewActions" :key="item" type="text" :disabled="busy || Boolean(uploading) || previewing || action===item" @click="action=item">{{actionLabel(item)}}</a-button>
          </template>
          <a-button v-if="workflow.allowedActions.length" type="primary" html-type="submit" :loading="busy" :disabled="!!conflicts.length || Boolean(uploading) || previewing || Boolean(previewError) || !selected?.enable || !!submitBlocker">
            {{ skip ? '确认跳过' : submitLabel }}
          </a-button>
        </a-space>

      </a-form>
      <a-collapse v-if="workflow.history?.some(r=>workflow.formVersionId || r.nodeKey===workflow.nodeKey)" ghost>
        <a-collapse-panel key="history" header="填写记录">
          <template v-if="workflow.formVersionId">
            <a-descriptions v-for="r in workflow.history" :key="r.revision" size="small" :column="2" :title="(r.actorName||'填写人')+' · '+new Date(r.at).toLocaleString()">
              <a-descriptions-item v-for="f in workflow.fields" :key="f.field_key" :label="f.label">
                <a-button v-if="['image','file'].includes(f.type)&&r.values[f.field_key]" type="link" @click="$emit('open',r.values[f.field_key])">查看附件</a-button>
                <span v-else>{{formatValue(f,r.values[f.field_key])}}</span>
              </a-descriptions-item>
            </a-descriptions>
          </template>
          <template v-else>
            <a-descriptions v-for="r in workflow.history.filter(row=>row.nodeKey===workflow.nodeKey)" :key="r.id" size="small" :column="1" :title="workflowHistoryAction(r.nodeKey,r.actionType,r.field_diffs).label+' · '+new Date(r.at).toLocaleString()">
              <a-descriptions-item v-for="d in r.field_diffs" :key="d.field_key" :label="workflow.fields.find(f=>f.field_key===d.field_key)?.label || '表单内容'">{{historyValue(d.field_key,d.old_value)}} → {{historyValue(d.field_key,d.new_value)}}</a-descriptions-item>
              <a-descriptions-item v-if="r.comment" label="备注">{{r.comment}}</a-descriptions-item>
            </a-descriptions>
          </template>
        </a-collapse-panel>
      </a-collapse>
    </div>`,
});
