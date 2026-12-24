# 样品开发索引

[独立资料规则](../specs/sample-independent.md)适用于启用档案的工作区。Web 需求编号与验收见[模块索引](web-admin/README.md)。表中路径相对 Web 的 `apps/web/src/admin/`、小程序的 `apps/miniprogram/`、测试的 `tests/`（未标后缀时省略 .test.ts）。

| 修改目标 | 首读 | 验证 |
|---|---|---|
| 审核摘要、报价与 BOM | `task 审核 --dev`，双端和结论写入用 --debug | dossier-contract |
| 库存分架与旧快照 | `task 库存 --dev`，货架与 SQL 用 --debug | shelf-stock |
| 导出权限、授权撤销 | `task 权限 --dev`，网关投影用 --debug | sample-xlsx |
| 小程序台账预览、下载 | `task 台账 --dev`，请求与准入用 --debug | shared-mini-stage |
| 分组名称、操作记录、审核和产品会选项 | `packages/constants/src/dossier.ts` | dossier-contract |
| 条件字段、审核摘要、保存版本 dossierVersion | `packages/utils/src/dossier.ts` | dossier-contract |
| 八组资料编辑、审核、重新上会 | Web `components/dossier-detail.ts`，小程序 `components/dossier/` | postgres-dossier |
| 样品库分页 getLibraryPage 与在用样品筛选 | 小程序 `pages/samples/index.ts`、`services/warehouse-api.js`，数据库 `sql/115_dossier_page.sql` | library-page、postgres-dossier、shared-mini-stage |
| 样品提报、编辑 saveSample | 小程序 `pages/sample-form/index.js`、`services/warehouse-api.js` | cloud-create-request.test.js、mini-cloud-call |
| 档案版本冲突 VERSION_CONFLICT | 小程序 `services/dossier.ts`、`packages/utils/src/dossier.ts`、数据库 `sql/109_sample_dossier.sql`，查最新定义 | dossier-contract、postgres-dossier |
| 名单、筛选、展示 | 双端 `components/dossier-list` | postgres-dossier、meeting |
| Web 样品详情加载、切换、重试 | `pages/sample-detail.ts` 负责状态，`pages/sample-detail-template.ts` 负责布局、时间线和节点入口 | web-sample-templates、web-sample-information-tabs |
| Web 产品资料、资质、附件展示 | `pages/sample-detail-product-template.ts` | web-sample-templates |
| Web 收样质检、确认入库、移库、批次表 | `pages/sample-detail-stock-template.ts`、`pages/sample-detail-batches-template.ts`，操作看 `pages/sample-detail-inventory.ts` | web-sample-templates、sample-workspace-page |
| Web 节点表单、草稿冲突、上传 | `components/sample-workflow-form.ts` 处理状态，`components/sample-workflow-form-template.ts` 负责展示 | web-sample-templates、sample-stages |
| 详情页库存、附件、旧节点 | Web `pages/sample-detail-{inventory,attachments,workflow}.ts`，小程序 `pages/sample-detail/` 下同名模块，现场办理看 onsite，模拟审核看 published | sample-detail-modes、sample-workspace-page、onsite-action-client、workflow-approval-client |
| 登记收样、样品入库、签收重试、分架库存 registerReceipts / confirmReceipts | Web `pages/inbound.ts`，小程序 `pages/sample-receive/` | mini-stock、shelf-stock、postgres-cross-client-loop |
| 台账、BOM、档案导出 | Web `pages/excel.ts`、`components/bom-list.ts`、`components/sample-export.ts` | postgres-excel-workbook、sample-export-page、sample-xlsx |

## 通用入口

| 修改目标 | 首读 | 验证 |
|---|---|---|
| 小程序路由、云请求 | 小程序 `app.json`、`services/warehouse-api.js`、`request/cloud.ts` | mini-cloud-call |
| 云函数分派 | `cloudfunctions/sencheWarehouse/` 下 index.js、handler.js、actions/，`packages/database/src/warehouse/api.ts` | cloud-warehouse.test.js |
| Web 构建、请求 | `apps/web/build.ts`、`apps/web/src/request/` | pnpm build:web |
| 服务端入库 | `apps/server/src/main.ts`、`apps/server/src/inbound.module.ts` | pnpm test:server |

## 小程序服务端

云函数 `cloudfunctions/sencheWarehouse/index.js` 先校验调用来源。以下路径相对 `packages/database/src/`。

| 修改目标 | 首读 | 验证 |
|---|---|---|
| 微信身份、会话和即时撤权 | native-auth.ts、shared-native-auth.ts | session-policy、postgres-invitation |
| 照片预留和完成 | shared-native-photo.ts | cloud-runtime-target、shared-native-photo |
| 样品创建、快照与表格预检 | shared-create.ts、shared-warehouse-read.ts | postgres-shared-create、postgres-shared-warehouse-read |
| 节点、档案和核验附件 | shared-mini-node.ts | shared-mini-stage、postgres-cross-client-loop |
| 物料、库存和台账 | shared-mini-stage.ts | shared-mini-stage、postgres-mini-workflow |

## 查写入或权限问题时再追踪

- Web 从 `dossier.ts` 到 `apps/server/src/sample-workflow.service.ts`。小程序从 `services/dossier.ts` 经云函数到 `packages/database/src/shared-mini-node.ts`。currentNode 和 executeAction 仍承载档案请求。
- 两端汇入 senche_dossier_v1 / dossier_run。查 `packages/database/src/sql/` 中对应函数的最新定义，109–113 是切换、历史核验、台账与 BOM 的起点。服务端决定可见字段、可写范围、版本冲突和审计。不要修改已发布迁移。
- 修改共享代码后运行 `pnpm build:mini-packages`，同步提交生成物。业务测试按 CONTRIBUTING.md 运行，数据库测试仅用一次性库。

## 签收重试 / 入库重试

- 页面 `apps/miniprogram/pages/sample-receive/index.js` `retryStock` `receiveAndStock` `onAdmissionLost` `resumeBatch` 已确认跳过，权限有效且有批次号只补确认。无号且原命令仍在时同键重试，结果未知不等于登记失败。失去准入会清空命令，重新进入先查待入库批次。
- 客户端 `apps/miniprogram/services/warehouse-api.js` `registerReceipts` `confirmReceipts` 登记键 commandId:row.id，确认键追加 :confirm。
- 云函数 `cloudfunctions/sencheWarehouse/index.js` `supportsSharedMiniStage(context.ENV` 按环境和动作选择共享分支。
- 共享服务 `packages/database/src/shared-mini-stage.ts` `event.action === 'inbound.receipts'` `confirmed.status === 401` 确认普通失败返回批次和 confirmError，401 或 SESSION_REVOKED 直接返回失败。
- 身份校验 `packages/database/src/shared-sql/131_mini_submit_scope.sql` `IF operation IN ('samples.create','inbound.receipts'` 携带 submitScope 时核对工作区、成员与账号。
- 迁移 `stage_inbound_v1` `stage_inbound_legacy_v1` `stage_material_v1` `senche_native_material_v1` `inbound.receipts` `inbound.confirm`
- 页面测试 `tests/receipt-sheet.test.ts` `批量入库第二件超时，重试只确认原批次` `合并签收返回部分成功时，只重试已登记的批次`
- 共享服务测试 `tests/shared-mini-stage.test.ts` `one receipt call preserves the two transaction keys and reports partial completion`
- 数据库候选测试 `tests/postgres-sample-operation-audit.test.ts` `receipt and confirmation notes appear in the sample workspace timeline once`
