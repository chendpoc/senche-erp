async function insights(
  month = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" })
    .format(new Date())
    .slice(0, 7),
) {
  const owner = scopeOf();
  const can = (key: string) => state?.permissions?.includes(key);
  let html = "<h1>业务看板</h1>";
  if (can(SencheWeb.permissionCode.samplePresentationView))
    html +=
      '<section class="panel"><h2>产品会投屏</h2><form id="meeting-card"><label>样品码<input required name="code"></label><button>查看产品卡</button></form><div id="meetingResult"></div></section>';
  if (can(SencheWeb.permissionCode.statsHrView)) {
    const result = await flowApi.statsHrMonthlyInbound<{ rows: FlowRecord[] }>([
      { month },
    ]);
    html +=
      '<section class="panel"><h2>劳务买手入库</h2><form id="business-insights"><label>月份<input type="month" required name="month" value="' +
      escapeText(month) +
      '"></label><button>查询</button></form>' +
      table(
        ["买手", "入库数量"],
        result.rows.map((r) =>
          tr(escapeText(r.buyer_name), escapeText(r.inbound_count)),
        ),
      ) +
      "</section>";
  }
  if (can(SencheWeb.permissionCode.statsExecView)) {
    const result = await flowApi.statsExecDashboard<Record<string, FlowRecord[]>>([{}],
    );
    const sections = [
      { key: "categories", title: "品类定品情况" },
      { key: "buyers", title: "买手提报" },
      { key: "resource_pool", title: "产品库资源池" },
    ];
    const labels: Record<string, string> = {
      category_id: "品类编号",
      category_name: "品类",
      total: "总数",
      total_count: "总数",
      selected: "定品数",
      selected_count: "定品数",
      selected_ratio: "定品比例",
      buyer_id: "买手编号",
      buyer_name: "买手",
      submitted_count: "提报数",
      sample_code: "样品码",
      sample_name: "样品名称",
      received_at: "入库时间",
      submission_count: "提报数",
      sample_id: "样品编号",
      name: "样品",
      code: "样品码",
      status: "状态",
      stage_code: "阶段",
      updated_at: "更新时间",
    };
    for (const { key, title } of sections) {
      const rows = result[key] || [];
      const keys = Object.keys(rows[0] || {});
      html +=
        '<section class="panel"><h2>' +
        title +
        "</h2>" +
        (keys.length
          ? table(
              keys.map((k) => labels[k] || k),
              rows.map((row) => tr(...keys.map((k) => escapeText(row[k])))),
            )
          : "<p>暂无记录</p>") +
        "</section>";
    }
  }
  if (tab === "insights" && owner === scopeOf())
    el("workspace").innerHTML = html;
}
async function productCard(code: string) {
  const owner = scopeOf();
  const r = await flowApi.qrcodeResolve<{
    available: boolean;
    message?: string;
    sample?: FlowRecord;
  }>([{ code: code.trim(), mode: "presentation" }]);
  if (tab !== "insights" || scopeOf() !== owner) return;
  const sample = r.sample;
  if (!r.available || !sample) {
    el("meetingResult").textContent = r.message || "当前样品不可展示";
    return;
  }
  const parameters = sample.parameters as FlowRecord | undefined;
  el("meetingResult").innerHTML =
    "<h2>" +
    escapeText(sample.name) +
    "</h2>" +
    table(
      ["项目", "内容"],
      Object.entries({
        样品码: sample.code,
        当前阶段: sample.stage_code,
        核价状态: sample.pricing_complete ? "已核价" : "待核价",
        买手报价: sample.buyer_quoted_price,
        核价指导价: sample.pricing_guidance_price,
        最终价格: sample.final_price,
        ...parameters,
      }).map(([key, value]) => tr(escapeText(key), escapeText(value ?? "—"))),
    );
}
const flowView = {
  insights,
  productCard,
  render: renderDesign,
  click: clickDesign,
  submit: submitDesign,
  reset() {
    designs = [];
    formDesigns = [];
    selectedDesign = "";
    selectedForm = "";
    selectedField = "";
    selectedNode = "";
    roleOverride = "";
  },
};
interface Window {
  flowView: typeof flowView;
}
Object.assign<Window, { flowView: typeof flowView }>(window, { flowView });
