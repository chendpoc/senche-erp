import { computed, ref, onMounted } from 'vue';
import { permissionCode } from '@senche/constants';
import { message } from 'ant-design-vue';
import { request, fileBase64 } from '../../request/admin-api.ts';
import { session } from '../session.ts';

interface WorkbookTemplate {
  id: string;
  name: string;
  workflow_name: string;
  uploaded: boolean;
  enabled: boolean;
  version: number;
  target_node_key: string;
  workflow_version_id: string;
  mode: string;
  layout_type: string;
  fields: { node_keys?: string[] };
  columns_json: {
    field_key: string;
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
    saving = ref(false);
  const manage = session.can(permissionCode.workflowDefManage);
  const chosen = computed(() => templates.value.find((t) => t.id === templateId.value));
  const templateOptions = computed(() => [
    { label: '基础台账', value: '' },
    ...templates.value.map((t) => ({
      label: t.name + ' · V' + t.version + (t.enabled ? '' : '（已停用）'),
      value: t.id,
    })),
  ]);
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
        }))
      : [],
  );
  async function load() {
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
    }
  }
  onMounted(load);
  async function configure(toggle: boolean) {
    const item = editing.value;
    if (!item || saving.value) return;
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
      message.success('模板已更新');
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
  function edit() {
    source.value = undefined;
    editing.value = JSON.parse(JSON.stringify(chosen.value));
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
    templateOptions,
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
    resetTemplate,
  };
}
