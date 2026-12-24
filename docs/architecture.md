# 样品开发索引

[独立资料规则](../specs/sample-independent.md)适用于启用档案的工作区。Web 需求编号与验收见[模块索引](web-admin/README.md)。表中路径相对 Web 的 `apps/web/src/admin/`、小程序的 `apps/miniprogram/`、测试的 `tests/`（省略 .test.ts）。

| 修改目标 | 首读 | 验证 |
|---|---|---|
| 分组名称、操作记录、审核和产品会选项 | `packages/constants/src/dossier.ts` | dossier-contract |
| 条件字段、审核摘要、保存版本 | `packages/utils/src/dossier.ts` | dossier-contract |
| 八组资料编辑、审核、重新上会 | Web `components/dossier-detail.ts`，小程序 `components/dossier/` | postgres-dossier |
| 样品库分页与在用样品筛选 | 小程序 `pages/samples/index.ts`、`services/warehouse-api.js`，数据库 `sql/115_dossier_page.sql` | library-page、postgres-dossier、shared-mini-stage |
| 名单、筛选、展示 | 双端 `components/dossier-list` | postgres-dossier、meeting |
| 详情页库存、附件、旧节点 | Web `pages/sample-detail-{inventory,attachments,workflow}.ts`，小程序 `pages/sample-detail/` 下同名模块，现场办理看 onsite，模拟审核看 published | sample-detail-modes、sample-workspace-page、onsite-action-client、workflow-approval-client |
| 收样、入库、分架库存 | Web `pages/inbound.ts`，小程序 `pages/sample-receive/` | mini-stock、shelf-stock、postgres-cross-client-loop |
| 台账、BOM、档案导出 | Web `pages/excel.ts`、`components/bom-list.ts`、`components/sample-export.ts` | postgres-excel-workbook、sample-export-page、sample-xlsx |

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
- 修改共享代码后运行 `pnpm build:mini-packages`，同步提交生成物。业务测试按 AGENTS.md 运行，数据库测试仅用一次性库。
