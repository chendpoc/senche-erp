async function accessAction(action: string, id: string) {
  if (action === 'iam-prev' || action === 'iam-next') {
    accessPage += action === 'iam-next' ? 1 : -1;
    return renderAccessList();
  }
  if (action === 'iam-role-new' || action === 'iam-role-edit')
    return roleEditor(roleRows.find((row) => row.id === id));
  const row = accessRows.find((item) => item.id === id);
  if (action === 'iam-edit' || action === 'iam-new' || action === 'iam-import')
    return accessEditor(row, action === 'iam-import');
  if (!row) return;
  if (action === 'iam-rebind') {
    const phone = prompt('输入新的中国大陆手机号，原会话将失效');
    if (!phone) return;
    await access.allowlistRebindPhone([{ id, version: row.version, phone }]);
  } else {
    const unbind = action === 'iam-unbind';
    if (
      !confirm(
        (unbind ? '解绑微信' : '停用准入') + '并使 ' + row.phone_masked + ' 的当前会话失效？',
      )
    )
      return;
    await (unbind ? access.allowlistUnbindWechat : access.allowlistRevoke)([
      { id, version: row.version },
    ]);
  }
  await renderAccessList();
}
async function submitAccessForm(form: HTMLFormElement) {
  const values = formData(form);
  if (form.id === 'iam-filter') {
    accessPage = 1;
    accessSearch = values.search.trim();
    accessStatus = values.status;
    return renderAccessList();
  }
  if (form.id === 'iam-role') {
    const row = roleRows.find((r) => r.id === form.dataset.id);
    await (row ? access.rbacRolesUpdate : access.rbacRolesCreate)([
      {
        id: row?.id || values.id,
        ...(row ? { version: row.version } : {}),
        name: values.name,
        ...(values.data_scope
          ? {
              data_scope: values.data_scope,
              dept_ids: checkedValues(form, 'dept_ids'),
              shelf_ids: checkedValues(form, 'shelf_ids'),
            }
          : row
            ? {}
            : { data_scope: 'SELF' }),
        menu_ids: checkedValues(form, 'menu_ids'),
      },
    ]);
    return renderRoleManager();
  }
  const defaults = {
    dept_id: values.dept_id || null,
    preset_role_ids: checkedValues(form, 'preset_role_ids'),
  };
  if (form.id === 'iam-batch') {
    const file = form.querySelector<HTMLInputElement>('[name=file]')?.files?.[0];
    if (!file || file.size > 1048576 || !/\.(csv|xlsx)$/i.test(file.name))
      throw new Error('请选择不超过 1 MiB 的 CSV 或 XLSX 文件');
    const format = /\.csv$/i.test(file.name) ? 'csv' : 'xlsx';
    const content =
      format === 'csv'
        ? await file.text()
        : btoa(
            Array.from(new Uint8Array(await file.arrayBuffer()), (v) =>
              String.fromCharCode(v),
            ).join(''),
          );
    const result = await access.allowlistBatchImport<{
      added: number;
      duplicates: number;
      errors: { row: number; message: string }[];
    }>([{ ...defaults, format, content }]);
    await renderAccessList();
    el('iam-edit-panel').innerHTML =
      '<h2>导入结果</h2><p>新增 ' +
      result.added +
      ' 条，重复 ' +
      result.duplicates +
      ' 条</p>' +
      table(
        ['行号', '问题'],
        result.errors.map((e) => tr(escapeText(e.row), escapeText(e.message))),
      );
    return;
  }
  const row = accessRows.find((r) => r.id === form.dataset.id);
  await (row ? access.allowlistUpdate : access.allowlistCreate)([
    {
      ...defaults,
      name: values.name.trim() || null,
      expires_at: values.expires
        ? new Date(values.expires + 'T23:59:59+08:00').toISOString()
        : null,
      ...(row
        ? {
            id: row.id,
            version: row.version,
            sync_user: values.sync_user === 'on',
            active: values.active === 'on',
          }
        : { phone: values.phone }),
    },
  ]);
  await renderAccessList();
}

const accessView = {
  renderAccessList,
  renderRoleManager,
  requestCaptcha,
  submitAccessForm,
  accessAction,
  challenge: () => captchaChallenge,
  reset() {
    accessPage = 1;
    accessSearch = '';
    accessStatus = '';
    accessRows = [];
    roleRows = [];
  },
};
interface Window {
  sencheAccess: typeof accessView;
}
Object.assign<Window, { sencheAccess: typeof accessView }>(window, {
  sencheAccess: accessView,
});
