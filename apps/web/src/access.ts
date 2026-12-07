interface AccessRow extends Choice {
  version: number;
  phone_masked: string;
  preset_name?: string;
  dept_id?: string;
  preset_role_ids: string[];
  active: boolean;
  expires_at?: string;
  bound_user_id?: string;
}
interface RoleRow extends Choice {
  version: number;
  data_scope: string;
  menu_ids: string[];
  dept_ids: string[];
  shelf_ids: string[];
}
interface AccessPage<T> {
  rows: T[];
  hasMore: boolean;
}
let accessPage = 1;
let accessSearch = "";
let accessStatus = "";
let accessRows: AccessRow[] = [];
let roleRows: RoleRow[] = [];
let captchaChallenge = "";

async function requestCaptcha() {
  const result = await api<{ challengeId: string; image: string }>(
    "auth.captcha",
  );
  if (!result.image.startsWith("data:image/png;base64,"))
    throw new Error("验证码加载失败");
  captchaChallenge = result.challengeId;
  const image = el<HTMLImageElement>("captchaImage");
  image.src = result.image;
  image.hidden = false;
}
document
  .getElementById("passwordLogin")
  ?.addEventListener("toggle", (event) => {
    if ((event.target as HTMLDetailsElement).open) void task(requestCaptcha);
  });

async function choicesFor(action: string): Promise<Choice[]> {
  const list: Choice[] = [];
  for (let page = 1; ; page++) {
    const result = await api<AccessPage<Choice>>(action, [
      { page, pageSize: 100 },
    ]);
    list.push(...result.rows);
    if (!result.hasMore) return list;
  }
}
function checkboxes(
  key: string,
  title: string,
  items: Choice[],
  selected: string[] = [],
) {
  return (
    "<fieldset><legend>" +
    escapeText(title) +
    "</legend>" +
    items
      .map(
        (item) =>
          '<label><input type="checkbox" name="' +
          key +
          '" value="' +
          escapeText(item.id) +
          '" ' +
          (selected.includes(item.id) ? "checked" : "") +
          " /> " +
          escapeText(item.name) +
          "</label>",
      )
      .join("") +
    "</fieldset>"
  );
}
function checkedValues(form: HTMLFormElement, key: string) {
  return new FormData(form).getAll(key).map(String);
}
function accessCan(code: string) {
  return state?.permissions?.includes(code) === true;
}

async function renderAccessList() {
  const result = await api<AccessPage<AccessRow>>("allowlist.list", [
    {
      page: accessPage,
      pageSize: 25,
      search: accessSearch,
      ...(accessStatus ? { active: accessStatus === "active" } : {}),
    },
  ]);
  accessRows = result.rows;
  const manage = accessCan("mp:allowlist:manage");
  el("workspace").innerHTML =
    '<h1>小程序登录白名单</h1><form class="filters" id="iam-filter">' +
    input("search", "搜索姓名或手机号", accessSearch) +
    select(
      "status",
      [
        { id: "active", name: "已启用" },
        { id: "disabled", name: "已停用" },
      ],
      "全部状态",
      accessStatus,
    ) +
    '<button>查询</button></form><section class="panel">' +
    (manage
      ? button("iam-new", "新增成员") + button("iam-import", "批量导入")
      : "") +
    table(
      ["手机号", "姓名", "有效期至", "绑定状态", "准入状态", "操作"],
      result.rows.map((row) =>
        tr(
          escapeText(row.phone_masked),
          escapeText(row.preset_name || row.name || "—"),
          escapeText(row.expires_at?.slice(0, 10) || "长期"),
          row.bound_user_id ? "已绑定" : "待绑定",
          row.active ? "已启用" : "已停用",
          manage
            ? button("iam-edit", "编辑", row.id) +
                button("iam-rebind", "换绑号码", row.id) +
                (row.bound_user_id
                  ? button("iam-unbind", "解绑微信", row.id)
                  : "") +
                (row.active ? button("iam-revoke", "停用", row.id) : "")
            : "—",
        ),
      ),
    ) +
    (accessPage > 1 ? button("iam-prev", "上一页") : "") +
    (result.hasMore ? button("iam-next", "下一页") : "") +
    '</section><section id="iam-edit-panel"></section>';
}
async function accessEditor(row?: AccessRow, importing = false) {
  const { roles, departments } = await api<{
    roles: Choice[];
    departments: Choice[];
  }>("allowlist.options");
  const formId = importing ? "iam-batch" : "iam-save";
  const expiry = row?.expires_at
    ? new Date(row.expires_at).toISOString().slice(0, 10)
    : "";
  el("iam-edit-panel").innerHTML =
    '<form id="' +
    formId +
    '" class="panel" data-id="' +
    escapeText(row?.id || "") +
    '"><h2>' +
    (importing
      ? "批量导入白名单"
      : row
        ? "编辑 " + escapeText(row.phone_masked)
        : "新增白名单成员") +
    "</h2>" +
    (importing
      ? '<label>CSV 或 Excel 文件（不超过 1 MiB）<input type="file" name="file" accept=".csv,.xlsx" required /></label>'
      : (row ? "" : input("phone", "手机号", "", true, "tel")) +
        input("name", "姓名", row?.preset_name || row?.name) +
        input("expires", "有效期至", expiry, false, "date")) +
    "<label>部门" +
    select("dept_id", departments, "选择部门", row?.dept_id || "root") +
    "</label>" +
    checkboxes("preset_role_ids", "预设角色", roles, row?.preset_role_ids) +
    (row
      ? '<label><input type="checkbox" name="active" ' +
        (row.active ? "checked" : "") +
        " /> 启用准入</label>" +
        '<label><input type="checkbox" name="sync_user" /> 同步更新已绑定成员的部门和角色</label>'
      : "") +
    '<button class="primary">保存</button></form>';
}
async function renderRoleManager() {
  const roles = (await choicesFor("rbac.roles.list")) as RoleRow[];
  roleRows = roles;
  el("workspace").innerHTML =
    '<h1>角色权限</h1><section class="panel">' +
    button("iam-role-new", "新增角色") +
    table(
      ["角色", "数据范围", "操作"],
      roles.map((role) =>
        tr(
          escapeText(role.name),
          escapeText(role.data_scope),
          button("iam-role-edit", "配置权限", role.id),
        ),
      ),
    ) +
    '</section><section id="iam-edit-panel"></section>';
}
async function roleEditor(row?: RoleRow) {
  const { menus, departments, shelves, canSetScope } = await api<{
    menus: Choice[]; departments: Choice[]; shelves: Choice[]; canSetScope: boolean;
  }>("rbac.roles.options", [row ? { roleId: row.id } : {}]);
  const scopes = [
    { id: "ALL", name: "全部" },
    { id: "DEPT_AND_CHILD", name: "本部门及下级" },
    { id: "DEPT", name: "本部门" },
    { id: "SELF", name: "本人负责" },
    { id: "CUSTOM", name: "指定部门或货架" },
  ];
  el("iam-edit-panel").innerHTML =
    '<form id="iam-role" class="panel" data-id="' +
    escapeText(row?.id || "") +
    '"><h2>角色配置</h2>' +
    (row ? "" : input("id", "角色标识", "", true)) +
    input("name", "名称", row?.name, true) +
    "<label>数据范围" +
    (canSetScope
      ? select("data_scope", scopes, "选择范围", row?.data_scope || "SELF")
      : escapeText(scopes.find(s => s.id === (row?.data_scope || "SELF"))!.name)) +
    "</label>" +
    checkboxes("menu_ids", "功能权限", menus, row?.menu_ids) +
    (canSetScope ? checkboxes("dept_ids", "自定义范围 · 部门", departments, row?.dept_ids) +
      checkboxes("shelf_ids", "自定义范围 · 货架", shelves, row?.shelf_ids) : "") +
    '<button class="primary">保存角色</button></form>';
}
async function accessAction(action: string, id: string) {
  if (action === "iam-prev" || action === "iam-next") {
    accessPage += action === "iam-next" ? 1 : -1;
    return renderAccessList();
  }
  if (action === "iam-role-new" || action === "iam-role-edit")
    return roleEditor(roleRows.find((row) => row.id === id));
  const row = accessRows.find((item) => item.id === id);
  if (action === "iam-edit" || action === "iam-new" || action === "iam-import")
    return accessEditor(row, action === "iam-import");
  if (!row) return;
  if (action === "iam-rebind") {
    const phone = prompt("输入新的中国大陆手机号，原会话将失效");
    if (!phone) return;
    await api("allowlist.rebindPhone", [{ id, version: row.version, phone }]);
  } else {
    const unbind = action === "iam-unbind";
    if (
      !confirm(
        (unbind ? "解绑微信" : "停用准入") +
          "并使 " +
          row.phone_masked +
          " 的当前会话失效？",
      )
    )
      return;
    await api(unbind ? "allowlist.unbindWechat" : "allowlist.revoke", [
      { id, version: row.version },
    ]);
  }
  await renderAccessList();
}
async function submitAccessForm(form: HTMLFormElement) {
  const values = formData(form);
  if (form.id === "iam-filter") {
    accessPage = 1;
    accessSearch = values.search.trim();
    accessStatus = values.status;
    return renderAccessList();
  }
  if (form.id === "iam-role") {
    const row = roleRows.find((r) => r.id === form.dataset.id);
    await api(row ? "rbac.roles.update" : "rbac.roles.create", [
      {
        id: row?.id || values.id,
        ...(row ? { version: row.version } : {}),
        name: values.name,
        ...(values.data_scope ? {
          data_scope: values.data_scope,
          dept_ids: checkedValues(form, "dept_ids"),
          shelf_ids: checkedValues(form, "shelf_ids"),
        } : row ? {} : { data_scope: "SELF" }),
        menu_ids: checkedValues(form, "menu_ids"),
      },
    ]);
    return renderRoleManager();
  }
  const defaults = {
    dept_id: values.dept_id || null,
    preset_role_ids: checkedValues(form, "preset_role_ids"),
  };
  if (form.id === "iam-batch") {
    const file =
      form.querySelector<HTMLInputElement>("[name=file]")?.files?.[0];
    if (!file || file.size > 1048576 || !/\.(csv|xlsx)$/i.test(file.name))
      throw new Error("请选择不超过 1 MiB 的 CSV 或 XLSX 文件");
    const format = /\.csv$/i.test(file.name) ? "csv" : "xlsx";
    const content =
      format === "csv"
        ? await file.text()
        : btoa(
            Array.from(new Uint8Array(await file.arrayBuffer()), (v) =>
              String.fromCharCode(v),
            ).join(""),
          );
    const result = await api<{
      added: number;
      duplicates: number;
      errors: { row: number; message: string }[];
    }>("allowlist.batchImport", [{ ...defaults, format, content }]);
    await renderAccessList();
    el("iam-edit-panel").innerHTML =
      "<h2>导入结果</h2><p>新增 " +
      result.added +
      " 条，重复 " +
      result.duplicates +
      " 条</p>" +
      table(
        ["行号", "问题"],
        result.errors.map((e) => tr(escapeText(e.row), escapeText(e.message))),
      );
    return;
  }
  const row = accessRows.find((r) => r.id === form.dataset.id);
  await api(row ? "allowlist.update" : "allowlist.create", [
    {
      ...defaults,
      name: values.name.trim() || null,
      expires_at: values.expires
        ? new Date(values.expires + "T23:59:59+08:00").toISOString()
        : null,
      ...(row
        ? {
            id: row.id,
            version: row.version,
            sync_user: values.sync_user === "on",
            active: values.active === "on",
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
    accessSearch = "";
    accessStatus = "";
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
