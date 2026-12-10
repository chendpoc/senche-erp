function storagePage() {
  const section = (kind: 'category' | 'shelf', title: string, items: Choice[]) =>
    '<section class="panel"><div class="sectionhead"><h2>' +
    title +
    '</h2>' +
    button(kind + '-add', '新增' + title) +
    '</div>' +
    table(
      [title, '操作'],
      items.map((item) =>
        tr(
          escapeText(item.name),
          (kind === 'category' ? button('category-add', '添加子分类', item.id) : '') +
            button(kind + '-rename', '改名', item.id) +
            button(kind + '-remove', '删除', item.id),
        ),
      ),
    ) +
    '</section>';
  const granted = (code: string) => !state!.permissions || state!.permissions.includes(code);
  el('workspace').innerHTML =
    '<h1>分类与货架</h1>' +
    (granted(SencheWeb.permissionCode.warehouseCategoryManage)
      ? section('category', '分类', categories())
      : '') +
    (granted(SencheWeb.permissionCode.warehouseShelfManage)
      ? section('shelf', '货架', state!.shelves)
      : '');
}
async function changeStorage(action: string, id: string) {
  const [kind, operation] = action.split('-');
  const category = kind === 'category';
  const item = (category ? state!.categoryNodes : state!.shelves).find((entry) => entry.id === id);
  const title = category ? '分类' : '货架';
  const name =
    operation === 'remove'
      ? ''
      : prompt(title + '名称', operation === 'rename' ? item?.name : '')?.trim();
  if (operation === 'remove' ? !confirm('确认删除' + title + '「' + item?.name + '」？') : !name)
    return;
  try {
    await (category ? sampleApi.maintainCategory : sampleApi.maintainShelf)(
      [
        operation === 'add'
          ? { operation, parentId: id, name }
          : { operation, id, previousName: item?.name, name },
      ],
      state!.revision,
    );
  } finally {
    if (state) await refresh();
  }
  notice(title + '已更新');
}
