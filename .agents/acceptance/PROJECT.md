# PROJECT.md — senche-erp 验收适配器

## 1. Project summary

senche-erp 包含 Web 后台、Nest 服务端与 PostgreSQL 数据层。样品工作台验收必须运行当前工作树的 `apps/web`、`apps/server` 和全部数据库迁移（含 `038_sample_workspace.sql`），通过同源 `/mini/` 与 `/api` 验证真实全栈行为。既有静态预览、云托管和生产数据不属于本方案。

## 2. Environment

- **Baseline:** 任务给定 HEAD `13114fc3bed6e5b31e38609802d5e95532967432`；验收的是其上的当前工作树。开始前记录 HEAD、工作树状态和构建时间，不切换、暂存或还原任何已有改动。
- **Build:** 执行阶段在仓库根目录运行 `pnpm build:web && pnpm build:server`。构建仅用于启动当前交付，不作为验收用例。
- **Disposable database:** 使用 `postgres:16-alpine` 一次性容器，候选映射 `127.0.0.1:55439:5432`；容器名带本轮唯一 `RUN_TAG`。启动后等待 `pg_isready`，创建 `anon`、`authenticated`、`service_role` 三个 `NOLOGIN` 角色，再以 `DATABASE_URL=postgresql://postgres:<一次性测试口令>@127.0.0.1:55439/postgres pnpm db:migrate` 迁移。不得复用宿主机既有数据库或 Docker 容器。
- **Start server:** 确认 `apps/web/dist` 与 `apps/server/dist` 来自当前工作树后，使用 `DATABASE_URL=<上述一次性连接>`、`SENCHE_WORKSPACE_ID=65bfcd63b4754c74`、`SENCHE_PUBLIC_ORIGIN=http://127.0.0.1:49321`、`SENCHE_PHONE_BINDING_SECRET=<本轮生成的 32 位以上测试字符串>`、`PORT=49321`、`NODE_ENV=development` 启动 `pnpm --filter @senche/server start`。清除继承的 `CLOUDBASE_ENV_ID`，不设置 production，不配置云网关。
- **Already-running detection:** 分别检查候选端口是否监听，并检查本轮唯一容器名。49321/55439 在 2026-12-15 计划阶段均空闲；执行前重新检查，冲突时为整轮选择新端口并同步所有配置。
- **Readiness:** 只请求 `/api/health/live`、`/api/health/ready` 和 `/mini/`；ready 必须确认数据库迁移 checksum 完整。需要独立认证预检时请求 `/api/auth/me`，不得把可达性检查写成产品验收证据。
- **Stop:** 只停止本轮记录 PID 的 Nest 进程、按唯一名称删除本轮 Docker 容器、关闭本轮浏览器会话并停止本轮 resource guard。不得停止旧预览、其他代理的进程或无关容器。

## 3. Auth

- **Test accounts:** 在一次性库激活 `system-bootstrap`，另建仓管、外部买手甲/乙、带 `warehouse_sample_reader` 的内部买手、品控与非食品核价账号。角色分别为 `warehouse_operator`、`external_buyer`、`internal_buyer + warehouse_sample_reader`、`quality_control + warehouse_sample_reader`、`pricing_nonfood + warehouse_sample_reader`。
- **Seeding:** 用本轮 `assets/` 中不含凭据的 SQL/脚本建立工作区、部门、角色、两个品类、供应商、货位、至少六条多状态样品、标准流程实例与任务、批次、附件和不同时间的审计/表单事件。样品需包含长名称及外部买手甲/乙分别所有的数据；收样样品使用无配置流程的仓储回退链路，盲审样品使用标准流程的并行 `N6B_PRICING_BOM` / `N6C_QC_AUDIT` 当前节点。
- **Session seeding:** 在本轮临时目录生成每个账号独立的 64hex 原始访问令牌，只把 SHA-256 摘要写入 `sys_user_access_token`（`client_scope='web'`、未撤销、未来过期、`token_version` 与用户一致）。原令牌不得写入命令输出、review notes、DOM、HAR、证据或报告。
- **Web sign-in:** 为各角色建立唯一 `agent-browser --session`；在同源 `/mini/` 下通过权限为 0600 的一次性 storage-state 文件注入 `senche_access`，加载后立即删除该文件。打开受保护路由并读取 `/api/auth/me` 确认身份与角色。不要使用真实用户 Cookie、交互登录或生产凭据。

## 4. Surfaces

### Web — isolated full stack

- **Base URL:** `http://127.0.0.1:49321/mini/`，同源 API 为 `/api`。
- **Driver:** `npx -y agent-browser@0.45.1`，设置 `AGENT_BROWSER_IDLE_TIMEOUT_MS=1800000`，每角色使用独立命名会话。截图、DOM 与网络证据必须来自同一会话。
- **Viewport:** 默认至少 1440×900；固定列还需横向滚动前后两帧，Canvas 需首段/横滚后状态及完整节点 DOM 描述。
- **Network:** 全栈用例开启网络记录，保存聚焦的请求方法、脱敏 URL、状态码、请求体和必要响应字段。原始 HAR 可能含 Cookie，只能留在本轮受控临时目录且不得作为证据；提交前生成移除 Cookie、Authorization、令牌与签名 URL 的文本摘录。
- **Before/after:** 新 UI 不要求旧代码对照。操作前后截图是同一交付内的顺序证据，不标记为代码版本 comparison。
- **Resource guard:** 首个重进程前启动，按本轮 RUN_TAG/PID 登记 Nest 与浏览器；黄色时回收会话，红色时暂停并把未执行项记为 blocked。报告记录峰值层级和清理结果。

## 5. Project probes & quick navigation

- **Routes:** `/samples`、`/samples/detail`、`/samples/:id`、`/inbound?sampleId=<id>`。带 ID 的隐藏菜单路由仍须保留「样品详情」激活态。
- **List:** `form[aria-label="样品筛选"]`、`.sample-name-link`、`.ant-table-body`、`.ant-table-cell-fix-left`、`.ant-table-cell-fix-right`。固定列以滚动前后的实际 `getBoundingClientRect()` 和 computed style 证明，不只看 class。
- **Detail guide:** `form[aria-label="选择样品"]` 中可搜索下拉；分别用样品名和产品编码筛选并进入最终详情。
- **Workspace:** `canvas[role="img"]` 的 aria-label、`.sample-status-timeline`、`form[aria-label="当前节点表单"]`、`.sample-detail-main`。Timeline 以 `time[datetime]` 的实际顺序和首条动作判断倒序。
- **Operations:** 通过真实按钮完成新增、收样、确认入库及冲突重试；保存点击前后的 workspace 响应和聚焦网络记录。冲突证据须同帧包含 409 对应提示与刷新后的可见状态。
- **Authorization:** 以外部买手直接打开他人 `/samples/:id`，检查 403 结果页及网络状态；内部买手检查同仓授权样品。核价、品控分别检查列表、基础详情、Timeline 及响应投影，敏感字段缺失须以结构化 DOM/JSON 判断。

## 6. Known constraints

- 不修改产品代码，不触碰会员邀请改动，不对既有预览或生产环境发请求。所有 fixture、会话和写操作只进入本轮一次性数据库。
- 不读取 `.env`、密钥或真实凭据；测试口令、令牌和签名材料均由本轮生成且不进入日志。截图前检查是否意外出现凭据。
- 静态测试和已有通过结果只写入叙述，不进入验收 plan。截图由指定 checker 逐一打开检查后，相关用例才能判 pass。
- `lh` 0.0.366 在计划阶段执行 `lh acceptance preflight --json` 返回“No authentication found”，未给出 mode/language；本轮按用户中文交流写中文，并在发布/渲染门禁前重新确认可用路径。
