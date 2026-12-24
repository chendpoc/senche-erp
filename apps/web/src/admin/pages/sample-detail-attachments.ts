import { computed, ref } from 'vue';
import { message } from 'ant-design-vue';
import { download } from '../../request/admin-api.ts';
import type { DetailContext } from './sample-detail-context.ts';

export function useDetailAttachments({
  workspace,
  sample,
  revision,
}: Pick<DetailContext, 'workspace' | 'sample' | 'revision'>) {
  const attachmentPreview = ref<{ url: string; name: string }>();
  function closeAttachmentPreview() {
    if (attachmentPreview.value) URL.revokeObjectURL(attachmentPreview.value.url);
    attachmentPreview.value = undefined;
  }
  async function downloadAttachment(fileId: string) {
    const current = revision.value;
    try {
      await download('attachments/download', { key: fileId }, '附件', (blob, name) => {
        if (current !== revision.value) return;
        closeAttachmentPreview();
        attachmentPreview.value = { url: URL.createObjectURL(blob), name };
      });
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '附件打开失败');
    }
  }
  return {
    attachmentLabels: computed(() => {
      let position = 0,
        documentIndex = 0;
      return workspace.value?.attachments.map((file) => {
        if (file.kind === 'document') {
          const doc = sample.value?.material?.documents?.[documentIndex++];
          return doc ? [doc.kind, doc.name].filter(Boolean).join(' · ') : '文件附件';
        }
        if (file.kind === 'product')
          return sample.value?.material?.photoKinds?.[position++] || '未分类图片';
        return file.kind === 'qualification'
          ? '资质'
          : file.kind === 'receipt'
            ? '收样凭证'
            : '资料';
      });
    }),
    downloadAttachment,
    attachmentPreview,
    closeAttachmentPreview,
  };
}
