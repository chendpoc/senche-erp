function samples() {
  el('workspace').innerHTML =
    '<div class="sectionhead"><h1>样品台账</h1>' +
    (!state!.permissions || state!.permissions.includes(SencheWeb.permissionCode.sampleRecordCreate)
      ? button('new', '登记样品', '', 'primary')
      : '') +
    (!el('excelTab').hidden ? button('xlsx-open', '下载模板或导入') : '') +
    '</div><section class="panel"><div class="filters"><input id="search" aria-label="搜索样品" placeholder="搜索名称、编号或厂家" value="' +
    escapeText(listSearch) +
    '">' +
    select('listCategory', categories(), '全部分类', listCategory) +
    button('refresh', '刷新') +
    '</div><div id="rows"></div></section>';
  const filter = document.querySelector<HTMLSelectElement>('[name=listCategory]')!;
  filter.setAttribute('aria-label', '筛选分类');
  filter.onchange = () => {
    listCategory = filter.value;
    rows();
  };
  el<HTMLInputElement>('search').oninput = (e) => {
    listSearch = (e.target as HTMLInputElement).value;
    rows();
  };
  rows();
}
function rows() {
  const path = state!.categoryNodes.find((c) => c.id === listCategory)?.path;
  const matches = state!.samples.filter(
    (s) =>
      (!path || path.every((v, i) => s.category[i] === v)) &&
      [s.name, s.code, s.supplier].some((v) =>
        v?.toLowerCase().includes(listSearch.trim().toLowerCase()),
      ),
  );
  el('rows').innerHTML =
    '<p>' +
    matches.length +
    ' 条活动样品</p>' +
    table(
      ['样品 / 编号', '分类', '厂家', '数量', '状态', '负责人', '操作'],
      matches.map((s) =>
        tr(
          '<b>' + escapeText(s.name) + '</b><small>' + escapeText(s.code) + '</small>',
          escapeText(s.category.join(' / ')),
          escapeText(s.supplier),
          escapeText(s.quantity),
          '<span class="status">' + escapeText(s.statusLabel) + '</span>',
          escapeText(s.ownerName),
          (s.canEdit &&
          (!state!.permissions ||
            state!.permissions.includes(SencheWeb.permissionCode.sampleRecordUpdate))
            ? button('edit', '编辑', s.id)
            : '') +
            ' ' +
            (state!.user.sampleExport ? button('single', '导出', s.id) + ' ' : '') +
            ((
              state!.permissions
                ? state!.permissions.includes(SencheWeb.permissionCode.sampleRecordDelete)
                : state!.user.role === 'admin'
            )
              ? button('archive', '归档', s.id, 'danger')
              : ''),
        ),
      ),
    );
}
const pendingPrefix = () =>
  [
    'senche-web-create',
    state!.workspace.id,
    state!.workspace.memberId,
    state!.workspace.accountId,
    '',
  ].join('.');
async function resolvePending() {
  const prefix = pendingPrefix();
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(prefix))) {
    const previous = key.slice(prefix.length);
    const args = [previous, state!.workspace];
    let outcome = await sampleApi.getCreateRequestResult<{ status: string; id?: string }>(args);
    if (outcome.status === 'pending') {
      if (!confirm('上次登记结果待核对。是否结束原请求后重新登记？')) return false;
      outcome = await sampleApi.sealCreateRequest([...args, 'closedBeforeCommit']);
    }
    if (outcome.status === 'pending') throw Error('上次登记尚未确认，请稍后核对');
    localStorage.removeItem(key);
    if (outcome.status === 'committed') {
      await refresh();
      notice('上次登记已成功：' + outcome.id);
      return false;
    }
  }
  return true;
}
async function openForm(id: string) {
  if (!id && !(await resolvePending())) return;
  const detail = id ? await sampleApi.getSample<{ sample: Sample; revision: number }>([id]) : null;
  if (id && (!detail?.sample || detail.sample.deleted)) {
    await refresh();
    throw Error('该样品已归档或不存在');
  }
  editing = detail?.sample;
  revision = detail?.revision ?? state!.revision;
  requestId = crypto.randomUUID();
  review = '';
  const s = editing;
  el('formError').textContent = '';
  el('formTitle').textContent = s ? '编辑样品 · ' + s.code : '登记样品';
  el('sampleFields').innerHTML =
    input('name', '样品名称', s?.name, true) +
    input('supplier', '厂家', s?.supplier, true) +
    '<label>样品分类<select name="categoryId" required><option value="">选择分类</option>' +
    options(categories(), s?.categoryId) +
    '</select></label>' +
    (s
      ? ''
      : '<label>规格档案' +
        select(
          'typeId',
          state!.types
            .filter((t) => t.selectable)
            .map((t) => ({ id: t.id, name: t.name + ' · ' + t.spec })),
          '新建规格档案',
        ) +
        '</label>') +
    input('spec', '规格', s?.spec) +
    input('brand', '品牌', s?.brand) +
    input(
      'quantity',
      '申报数量',
      s?.quantity ?? 1,
      true,
      'number',
      'min="1" max="10000" ' + (s && s.status !== 'pending' ? 'readonly' : ''),
    ) +
    input(
      'carrier',
      '快递公司',
      s?.carrier,
      true,
      'text',
      s && s.status !== 'pending' ? 'readonly' : '',
    ) +
    input(
      'trackingNo',
      '运单号',
      s?.trackingNo,
      true,
      'text',
      s && s.status !== 'pending' ? 'readonly' : '',
    ) +
    '<label>样品说明<textarea name="description">' +
    escapeText(s?.description) +
    '</textarea></label>';
  el<HTMLDialogElement>('editor').showModal();
}
async function save() {
  const fields = formData(el<HTMLFormElement>('sampleForm'));
  const data = {
    ...fields,
    category: state!.categoryNodes.find((c) => c.id === fields.categoryId)?.path,
    quantity: Number(fields.quantity),
    ...(editing ? {} : { images: [] }),
  };
  const intent = {
    intent: fields.typeId ? 'useExisting' : 'createNew',
    review,
    scope: state!.workspace,
  };
  const key = pendingPrefix() + requestId;
  if (!editing) localStorage.setItem(key, 'pending');
  const result = await sampleApi.saveSample<{
    status?: string;
    reviewToken?: string;
    candidates?: { name: string; spec: string }[];
    id?: string;
  }>([data, editing?.id || '', requestId, intent], revision);
  if (result.status === 'needsReview') {
    localStorage.removeItem(key);
    const names =
      result.candidates?.map((c) => c.name + ' · ' + c.spec).join('、') || '候选档案已变化';
    if (window.confirm(names + '。确认这是不同规格，要继续新建档案？')) {
      review = result.reviewToken || '';
      await save();
    }
    return;
  }
  if (!result.id) throw new Error('提交结果需核对，请刷新台账');
  localStorage.removeItem(key);
  el<HTMLDialogElement>('editor').close();
  await refresh();
  notice('已保存样品');
}
