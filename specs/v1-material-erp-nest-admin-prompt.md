# **森澈物料 / 样品 ERP（V1 · NestJS 统一底座版）Codex 提示词（Prompt）**

对应需求文档：`specs/v1-material-erp-nest-admin-prd.md`  
使用方式：每次执行一个 Stage，将 **【全局工程约束】** 与对应 **【Stage N 任务指令】** 一并投喂给 Codex；每个 Stage 跑绿全部测试并提交一次 Git Commit 后，再进入下一 Stage。

# **全局工程约束（每次执行均附带）**

```
# Role & Context
你是资深 NestJS 全栈架构师兼 TypeScript 工程师，正在基于 `chendpoc/senche-erp`（`main @ a70277e`）与 `buqiyuan/nest-admin` 架构规范，落地森澈 V1 统一业务 Server（CloudBase Run + CloudBase PostgreSQL）与物料 ERP 核心闭环。

# Hard Guardrails
1. **复用已有资产，绝不推倒重来**：开工前先读 `cloudfunctions/sencheWarehouse/postgres/`（`001`–`015` 迁移、`rbac*.mts`、`auth*.mts`、`bff.mts`）、`warehouse.js`、`export/index.ts` 及 `tests/`。完整保留并继承已验收的逐批入库对账口径（补到待上架/隔离/冲销不计、已处置仍计、缺证据标待核对）与盲审防侧信道规则（混合台账隐藏买手且拒绝按负责人筛选）。
2. **PostgreSQL 唯一数据源 & 可选 Redis**：所有持久化和新增迁移均面向 CloudBase PostgreSQL（严格遵循 Expand-Contract 向前兼容，不破坏旧列）。若环境变量未配置 `REDIS_URL`，验证码、登录限流、防重放 `jti` 与幂等键必须无缝降级至 PostgreSQL 存储，不得因无 Redis 启动失败。
3. **零信任鉴权与并发安全**：
   - 严禁信任 JWT Payload 中的静态 `roles`，每次请求必须实时核验 PostgreSQL 中的 `sys_user.status`、`token_version`、`sys_user_access_token.revoked_at IS NULL` 及有效角色与 `data_scope`。
   - 严禁客户端自报 `openid`、`phone`、`userId` 或 `workspaceId`；仓库归属由服务端启动配置绑定。
   - 所有核心写接口强制使用 PostgreSQL 事务 + 行级乐观锁 `version` + `X-Idempotency-Key` 幂等，并在同一事务内写入 `sys_audit_log`。
   - 手机号仅存 `phone_hmac`（HMAC-SHA256 唯一索引）与 `phone_masked`，禁止日志输出明文手机号、密码或 Token。
4. **V1 范围克制**：本阶段不实现定品后 5 路并行 OA 会签、动态排期、外部 OA 合同对接与微信订阅消息，仅在表结构中保留 `extra_data JSONB`、`workflow_version_id`、`current_node_key` 与 Outbox 扩展位。
5. **交付验收纪律**：每个 Stage 完成后必须补齐单元与集成测试，运行 `pnpm typecheck` 与隔离 PG 测试确保全绿，并输出 `git diff --stat` 与变更说明。
```

# **Stage 1 Prompt：NestJS 统一底座、微信身份桥接与 RBAC / 白名单闭环**

```
# Task: Stage 1 — NestJS 统一 Server 底座 + 微信可信桥接 + RBAC 与白名单秒级撤权

## 目标
在工作区中搭建基于 `buqiyuan/nest-admin` 规范的统一 Node.js Server（如 `apps/server`），打通 CloudBase PostgreSQL 连接、Swagger、健康探针、管理员双通道登录、微信身份桥接与后台白名单秒级撤权闭环。

## 具体要求
1. **NestJS 底座与基础设施**：
   - 初始化 NestJS 12 + TypeScript + `nestjs-pino` + Zod 环境变量启动校验 + Swagger（`/api-docs/`）+ `@nestjs/terminus` 健康探针（`/api/health/live` 与 `/api/health/ready`，就绪探针校验 PostgreSQL 连通与迁移版本）。
   - 对接并复用现有 `001`–`015` PostgreSQL Schema；新增兼容迁移补充 `sys_idempotency_key`、`sys_bridge_jti`（或统一缓存/防重放表）与 Redis 可选降级适配器（无 `REDIS_URL` 时自动落 PG）。
   - 提供 `Dockerfile`（单容器就绪，支持同源托管静态资源与 `/api/*`）。
2. **`AuthModule` 与微信可信身份桥接**：
   - Web 管理员登录：账号/手机号 + `scrypt` 密码哈希 + 一次性图形验证码 + 限流 + `refreshToken` 轮换 + `HttpOnly; Secure; SameSite=Strict` Cookie；保留 60 秒一次性小程序授权码换取 Web 会话接口。
   - 新增轻量微信云函数入口 `authBridge`：在微信可信运行时获取 `wxContext.OPENID`/`UNIONID` 与 `getPhoneNumber(code)`，用共享密钥 `WX_BRIDGE_SIGNING_KEY` 签发 60 秒有效、带 `jti` 的签名断言。
   - `AuthModule` 验签 `authBridge` 断言并原子消费 `jti` -> 计算 `phone_hmac` 校验 `sys_mp_allowlist`（区分 `ALLOWLIST_NOT_FOUND`/`ALLOWLIST_EXPIRED`/`ACCOUNT_DISABLED`）-> 自动建号/关联并继承预设角色与部门 -> 签发令牌写入 `sys_user_access_token`。
3. **`RbacModule` 与 `AllowlistModule`**：
   - 实现部门、角色、菜单（`type: M/C/F` + `client_scope: web/miniprogram/both`）、用户 CRUD 与权限分配接口，保护 `super_admin` 不可禁用删除自身。
   - 实现全局实时查库鉴权 Guard（核验 `status`/`token_version`/`revoked_at`）与 `DataScope` 注入器（`ALL`/`DEPT_AND_CHILD`/`DEPT`/`SELF`/`CUSTOM`）。
   - 实现白名单管理接口（单条新增、编辑有效期/预设角色、Excel 批量导入、解绑微信、换绑手机号、一键停用/撤销），撤权时事务内递增 `token_version` + 吊销 `sys_user_access_token` + 写 `sys_audit_log`。

## 验收与测试
- 编写集成测试验证第一条核心闭环：管理员登录 -> 新增白名单 -> 模拟微信 `authBridge` 断言登录成功 -> 管理员撤权 -> 旧令牌再次请求立即返回 `401 SESSION_REVOKED`。
- 验证无 Redis 环境下服务正常启动且 `/api/health/ready` 返回 200。
```

# **Stage 2 Prompt：主数据、样品提报与「收样 / 确认入库」双阶段闭环**

```
# Task: Stage 2 — 主数据管理、样品提报与「收样 / 确认入库」解耦及逐批对账

## 目标
在 Stage 1 的 NestJS Server 中实现 `MasterDataModule`、`SampleModule` 与 `InboundModule`，完整落地样品从提报、收样登记到确认入库与逐批对账的自洽闭环。

## 具体要求
1. **`MasterDataModule`（基础主数据）**：
   - 多级品类树（`biz_category`）：CRUD、维护 `code_prefix`（品类编码前缀）与 `is_food`（是否食品类，驱动入库保质期必填）。
   - 货架库位（`biz_shelf`）：按仓库/区位管理货架，存在在库样品时禁止删除/停用。
   - 供应商主档（`biz_supplier`，如需新增表则按编号追加 PG 迁移）：名称、统一社会信用代码、工厂地址、联系人、资质附件、风险状态（`normal`/`risky`/`blacklisted`），支持提报时下拉复用。
2. **`SampleModule`（样品提报、查询与资源池）**：
   - 实现样品提报（支持 `courier` 与 `onsite`，对齐《买手&小心》A~N 列），强制校验 `X-Idempotency-Key` 防重复建单；`快递信息`支持提报后随时补录（`supplement`）。
   - 强制在 Repository 层应用 `DataScope`（外部买手 `SELF` 仅看本人，内部买手按授权看同仓）。
   - 实现产品库资源池归档/重启选品接口，以及管理员对离职/撤权买手样品的**批量转派现负责人**接口（保留原提报人不可篡改，写审计日志）。
   - 迁移并暴露 COS/云存储附件签名直传接口（不打包本地私钥）。
3. **`InboundModule`（收样与确认入库双动作解耦）**：
   - **动作一 `POST /api/inbound/receipts`（收样登记）**：扫码/快递单号关联样品生成 `receipt_batch_id`，记录实收件数、收样人；支持未认领包裹池登记与买手认领关联；支持破损/异常/迟到件标为隔离或补到待上架。
   - **动作二 `POST /api/inbound/confirm`（确认入库）**：仅允许对"已收样待入库"且非隔离/冲销批次执行，事务内校验货架有效 -> 按品类前缀自动生成唯一 `产品编码` 与 `二维码` -> 若 `is_food = true` 强制校验必填 `保质期` -> 更新 `biz_sample_unit` 货位与在库态 -> 写入核收时刻与 `收样入库经办人` 审计。
   - **复用并统一 P0 逐批对账引擎**：确保补到待上架/隔离/冲销不计、已处置仍计、缺原始证据标「待核对」，在列表、详情、快查三端完全一致。

## 验收与测试
- 覆盖测试：幂等键防重提报、外部买手越权拦截、未认领包裹认领、食品类确认入库缺保质期被拦截、多次收样（含 1 批隔离）+ 确认入库后的累计入库数与待核对状态断言、离职买手批量转派后原提报人不变。
```

# **Stage 3 Prompt：库存领用临期、台账导入导出、普通扫码与审计模块**

```
# Task: Stage 3 — 库存流转与临期预警、Excel 导入导出、普通扫码与审计查询

## 目标
补齐 V1 物料 ERP 的库存精细流转、食品临期扫描、受保护 Excel 导入导出、普通扫码接口及审计日志查询，使 V1 后端能力 100% 闭环。

## 具体要求
1. **`InventoryModule`（库存流转与临期预警）**：
   - **移库/调货位**：单件/批量变更货架，校验目标货架有效并写移库流水与审计。
   - **借样/领用与归还**：发起领用单（领用人、件数、用途、预计归还日期）扣减在库可用数；归还核销恢复货位与可用数；提供超期未还筛选。
   - **处置与冲销**：退回工厂/销毁/留样封存等处置（保留历史累计入库数）；误入库冲销需仓储主管权限与原因，事务内同步更新对账。
   - **食品临期预警**：使用 NestJS Schedule 定时扫描在库食品保质期，按阈值（30 天/15 天/7 天/已过期）更新临期等级并提供预警列表与汇总计数接口。
2. **`ExcelModule`（复用现有 `exceljs` 资产）**：
   - **台账 XLSX 导出**：校验 `sample:export:xlsx` + `DataScope`；保留三经办人列（`原提报人`/`现负责人`/`收样入库经办人`）仅取授权投影、缺证据留空不兜底；盲审视角隐藏买手列且拒绝按负责人筛选。
   - **V1 基础受保护模板与两阶段导入**：面向《买手&小心》基础台账，导出仅解锁可填列 + 原生下拉 + 隐藏 `_meta` HMAC 签名的 `.xlsx`；实现 `previewImport`（校验签名、拦截 `READONLY_COLUMN_TAMPERED`、输出差异与错误回执 Excel）与 `commitImport`（`atomic`/`partial` 事务落库 + 审计）。
3. **普通扫码与 `AuditModule`**：
   - 实现 `GET /api/qrcode/resolve?code=...&mode=normal`：按角色与 `DataScope` 校验扫码权限，预留 `mode=presentation` 扩展口。
   - 实现 `AuditModule` 审计日志多条件分页查询与导出接口，以及人事只读统计（月度劳务买手入库数）与基础库存概览接口。

## 验收与测试
- 覆盖测试：领用扣减与归还恢复、处置仍计累计入库 vs. 冲销扣减、食品 30/15/7/过期临期打标准确、三经办人投影缺证据留空不兜底、盲审导出买手全空且拒绝负责人筛选、篡改受保护模板只读列被服务端拦截。
```

# **Stage 4 Prompt：双端前端对接（`vue3-antdv-admin` \+ 小程序）与 CloudBase Run 发布就绪**

```
# Task: Stage 4 — Web 后台（`vue3-antdv-admin`）与微信小程序对接及全量验收

## 目标
将 Web 后台切换/对接至精简版 `vue3-antdv-admin`（Vue 3 + TypeScript + Ant Design Vue），同步更新 `apps/miniprogram` 接口层对接 NestJS 统一 Server，完成双端联调与容器化发布准备。

## 具体要求
1. **Web 后台对接（`apps/web`）**：
   - 引入精简版 `vue3-antdv-admin` 壳子（仅保留登录、动态路由、按钮权限指令、用户/角色/菜单/部门/审计日志基础页），对接 Stage 1–3 的 `/api/*`。
   - 实现 V1 物料 ERP 核心业务页面：小程序白名单管理页、品类/货架/供应商主数据页、样品台账与详情页（含批次收样/确认入库/移库/领用归还/处置/临期预警筛选）、产品库资源池与离职批量转派弹窗、Excel 模板下载与两阶段导入向导。
2. **微信小程序对接（`apps/miniprogram`）**：
   - 升级 `services/` 登录与请求拦截器：走 `authBridge` 换取短时签名断言登录统一 Server；全局拦截 `401 SESSION_REVOKED` 清态跳转 `pages/auth-gate`。
   - 按登录返回的 `miniprogram` 权限码动态裁剪工作台与管理页入口；在 `pages/sample-receive` 中明确拆分「收样登记」与「确认入库」操作流；接入临期预警提示与普通扫码接口。
3. **构建与部署就绪**：
   - 配置统一构建脚本（前端打包产物挂载至 NestJS 静态资源目录实现同源发布），完善 `.env.production.example` 与 CloudBase Run 部署说明。

## 验收与测试
- 运行全仓 `pnpm typecheck`、隔离 PG 测试、后端集成测试与前端构建全部通过。
- 输出完整的端到端手测脚本清单（覆盖浏览器 + 微信真机第一条撤权闭环、收样/入库/领用/临期账实对账与受保护 Excel 导入）。
```

