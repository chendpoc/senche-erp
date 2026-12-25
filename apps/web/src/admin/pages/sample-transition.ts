import { h } from 'vue';
import { Input, message, Modal } from 'ant-design-vue';
import { request } from '../../request/admin-api.ts';
import type { Sample } from '../model.ts';

export function transitionSample(
  row: Pick<Sample, 'id' | 'name' | 'version'>,
  action: 'archive' | 'restart',
  reload: () => Promise<void>,
) {
  let reason = '';
  Modal.confirm({
    title: (action === 'archive' ? '归档样品 · ' : '重新启用 · ') + row.name,
    content:
      action === 'archive'
        ? h(Input, {
            placeholder: '归档原因',
            maxlength: 200,
            'onUpdate:value': (value: string) => (reason = value.trim()),
          })
        : undefined,
    async onOk() {
      if (action === 'archive' && !reason) {
        message.warning('请填写归档原因');
        return Promise.reject();
      }
      try {
        await request(`samples/${row.id}/${action}`, {
          method: 'POST',
          body: { version: row.version, reason: reason || undefined },
        });
        message.success('状态已更新');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '状态更新失败');
      }
      await reload();
    },
  });
}
