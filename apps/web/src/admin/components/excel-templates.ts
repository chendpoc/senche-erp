import { computed, ref, onMounted } from 'vue';
import { permissionCode } from '@senche/constants';
import { message } from 'ant-design-vue';
import { request, fileBase64 } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { PublishedForm, WorkflowDraft } from '../config-model.ts';

export interface WorkbookTemplate {
  id: string;
  name: string;
  workflow_name: string;
  uploaded: boolean;
  enabled: boolean;
  version: number;
  target_node_key: string;
  target_node_name?: string;
  workflow_number?: number;
  workflow_definition_id?: string;
  node_names?: Record<string, string>;
  workflow_version_id: string;
  mode: string;
  layout_type: string;
  fields: { node_keys?: string[] };
  columns_json: {
    col_index: number;
    column_key: string;
    field_key: string;
    field_label?: string;
    type: string;
    header_label: string;
    is_editable: boolean;
    is_key_column: boolean;
  }[];
}
export function workflowExcel<T>(action: string, input: object) {
  return request<T>('excel/workflow', {
    method: 'POST',
    body: { action: 'excel.' + action, input },
  });
}
export function useTemplates() {
  const templates = ref<WorkbookTemplate[]>([]),
    source = ref<File>(),
    templateId = ref(''),
    editing = ref<WorkbookTemplate>(),
    nodeKey = ref<string>(),
    attachmentField = ref<string>(),
    attachmentId = ref(''),
    saving = ref(false),
    loading = ref(false),
    editLoading = ref(false),
    workflowOptions = ref<{ value: string; label: string }[]>([]),
    editGraph = ref<WorkflowDraft>(),
    editForms = ref<PublishedForm[]>([]);
  const manage = session.can(permissionCode.workflowDefManage);
  const chosen = computed(() => templates.value.find((t) => t.id === templateId.value));
  const fileFields = computed(
    () =>
      chosen.value?.columns_json
        .filter((c) => c.is_editable && ['image', 'file'].includes(c.type))
        .map((c) => ({ label: c.header_label, value: c.field_key })) ?? [],
  );
  const nodeOptions = computed(() =>
    chosen.value
      ? [chosen.value.target_node_key, ...(chosen.value.fields.node_keys ?? [])].map((value) => ({
          value,
          label: chosen.value!.node_names?.[value] ?? value,
        }))
      : [],
  );
  async function load() {
    loading.value = true;
    try {
      let page = 1;
      const all: WorkbookTemplate[] = [];
      while (true) {
        const result = await workflowExcel<{
          rows: WorkbookTemplate[];
          hasMore?: boolean;
        }>('listTemplates', { page: page++, pageSize: 100, includeDisabled: manage });

        all.push(...result.rows);
        if (!result.hasMore) break;
      }
      templates.value = all;
    } catch (error) {
      message.error(error instanceof Error ? error.message : '模板读取失败');
    } finally {
      loading.value = false;
    }
  }
  onMounted(load);
  async function configure(toggle: boolean) {
    const item = toggle ? chosen.value : editing.value;
    if (!item || saving.value || editLoading.value) return;
    if (!toggle && !item.name.trim()) return message.warning('请填写模板名称');
    if (!toggle && !item.target_node_key) return message.warning('请选择办理节点');
    saving.value = true;
    try {
      const { id, enabled, version: expectedVersion } = item;
      await workflowExcel(
        toggle ? 'toggleTemplate' : 'saveTemplate',
        toggle
          ? { id, enabled: !enabled, expectedVersion }
          : {
              ...item,
              expectedVersion,
              contentBase64: source.value ? await fileBase64(source.value) : undefined,
            },
      );
      editing.value = undefined;
      source.value = undefined;
      message.success(toggle ? (enabled ? '模板已停用' : '模板已启用') : '模板已更新');
      await load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '模板更新失败');
    } finally {
      saving.value = false;
    }
  }
  async function uploadAttachment(event: Event) {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;
    saving.value = true;
    try {
      const result = await workflowExcel<{ fileId: string }>('stageAttachment', {
        templateId: templateId.value,
        fieldKey: attachmentField.value,
        fileName: file.name,
        contentBase64: await fileBase64(file),
      });
      attachmentId.value = result.fileId;
    } catch (error) {
      message.error(error instanceof Error ? error.message : '附件上传失败');
    } finally {
      saving.value = false;
      target.value = '';
    }
  }
  const editNodeOptions = computed(() =>
    (editGraph.value?.nodes ?? [])
      .filter((n) => n.form_version_id)
      .map((n) => ({ value: n.node_key, label: n.title })),
  );
  const editFieldOptions = computed(() => {
    const node = editGraph.value?.nodes.find((n) => n.node_key === editing.value?.target_node_key);
    return (editForms.value.find((f) => f.id === node?.form_version_id)?.snapshot.fields ?? []).map(
      (f) => ({ value: f.field_key, label: f.label }),
    );
  });
  async function selectWorkflowVersion(id: string) {
    if (!editing.value) return;
    const item = editing.value;
    editLoading.value = true;
    try {
      const graph = await request<WorkflowDraft>('config/workflow/get', { params: { id } });
      if (editing.value !== item) return;
      item.workflow_version_id = id;
      editGraph.value = graph;
      if (!editNodeOptions.value.some((o) => o.value === item.target_node_key))
        item.target_node_key = '';
    } catch (error) {
      message.error(error instanceof Error ? error.message : '流程版本读取失败');
    } finally {
      editLoading.value = false;
    }
  }
  async function edit() {
    if (!chosen.value || editLoading.value) return;
    source.value = undefined;
    editing.value = JSON.parse(JSON.stringify(chosen.value));
    const item = editing.value!;
    editLoading.value = true;
    editGraph.value = undefined;
    workflowOptions.value = [
      {
        value: item.workflow_version_id,
        label: item.workflow_name + ' · V' + item.workflow_number,
      },
    ];
    try {
      const [detail, forms] = await Promise.all([
        item.workflow_definition_id
          ? request<{ versions: { id: string; number: number }[] }>('config/workflow/detail', {
              params: { id: item.workflow_definition_id },
            })
          : Promise.resolve(undefined),
        request<PublishedForm[]>('config/workflow/options'),
      ]);
      if (editing.value !== item) return;
      if (detail)
        workflowOptions.value = detail.versions.map((v) => ({
          value: v.id,
          label: item.workflow_name + ' · V' + v.number,
        }));
      editForms.value = forms;
      await selectWorkflowVersion(item.workflow_version_id);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '模板关联配置读取失败');
    } finally {
      editLoading.value = false;
    }
  }
  function resetTemplate() {
    nodeKey.value = undefined;
    attachmentField.value = undefined;
    attachmentId.value = '';
  }
  return {
    manage,
    selectSource(event: Event) {
      source.value = (event.target as HTMLInputElement).files?.[0];
    },
    chosen,
    templates,
    loading,
    load,
    source,
    templateId,
    editing,
    nodeKey,
    fileFields,
    nodeOptions,
    attachmentField,
    attachmentId,
    saving,
    configure,
    uploadAttachment,
    edit,
    editLoading,
    workflowOptions,
    editNodeOptions,
    editFieldOptions,
    selectWorkflowVersion,
    resetTemplate,
  };
}
