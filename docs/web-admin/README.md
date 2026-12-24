# 森澈样品 ERP · Web 管理后台 V1.0

> 启用[样品独立管理](../../specs/sample-independent.md)后，样品属性只管理 Excel 台账，详情使用固定八类表单与既有岗位权限，不开放低代码、节点和流程配置。资质审核、报价审核、产品会和库存各自记录，登记收样后直接确认入库。以下样品流程节点、冻结模板及待办规则仅适用于切换前的工作区。

V1.0 是产品范围，工程版本 1.0.11 是本次盘点基线。先读[产品总纲](PRD.md)，按下表找业务规则，再从需求末尾进入[实施计划](PLAN.md)和[验收矩阵](acceptance.md)。

- Web 六模块按权限裁剪，默认样品列表，详情办理。无工作台、独立仓储中心、未认领包裹池、借样领用或临期预警视图。优先复用 Vue、Ant Design Vue 和已有接口，按需查询，避免逐条请求、重复校验、无依据兜底和预先抽象。
- 范围遵循总纲，业务语义遵循专项契约。实施前用 `node scripts/context.ts topic SMP-009` 等需求编号核对实现、计划与验收。

| 入口 | 范围 | 任务数 |
|---|---|---:|
| [公共规范](PRD.md#web-001) | 导航、权限回退、列表与旧入口 | 4 |
| [供应商](modules/01-suppliers.md) | 档案、资质、风险、关联样品 | 4 |
| [样品](modules/02-samples.md) | 提报、三区详情、业务办理、库存、归档与交接 | 13 |
| [货架与分类](modules/03-shelves-categories.md) | 库位、二维码、品类树、编码 | 5 |
| [流程与模板](modules/04-workflow-templates.md) | 流程、表单、字段授权、Excel | 8 |
| [组织与权限](modules/05-organization-rbac.md) | 成员、邀请、角色、数据范围与撤权 | 6 |
| [操作审计](modules/06-audit.md) | 事件、快照、检索、脱敏 | 3 |

## 2026-12-15 盘点

[main@13114fc](https://github.com/chendpoc/senche-erp/commit/13114fc3bed6e5b31e38609802d5e95532967432) 为已合并基线。共 43 项，42 项 P0、1 项 P1。状态按完整任务的主要缺口归类，不能据此换算完成率或开发人日。

| 状态 | 项数 | 判定 |
|---|---:|---|
| 已实现，已有验证证据 | 0 | 整项达到验收要求并附对应版本证据 |
| 已实现，待补验收 | 0 | 已合并覆盖整项，仍缺目标环境验证 |
| 部分实现 | 28 | 有页面、接口或数据能力可复用，仍有缺口 |
| 开发中，未合并 | 9 | 本地已有相关变更，未计入 main |
| 未实现 | 3 | 未发现完整的 Web 资质详情、审核办理或类别详情统计入口 |
| 需确认业务规则 | 3 | 收样登记、数量与短收处理依赖业务决定。其余任务涉及的局部待定项以总纲为准 |

## 复用依据

- [#173](https://github.com/chendpoc/senche-erp/pull/173) 和 [#174](https://github.com/chendpoc/senche-erp/pull/174) 已有[实物汇总](../../tests/mini-stock.test.ts)、[分架查询](../../tests/shelf-stock.test.ts)和[入库事务](../../apps/server/test/inbound.test.ts)测试。
- [#175](https://github.com/chendpoc/senche-erp/pull/175) 和 [#176](https://github.com/chendpoc/senche-erp/pull/176) 已有[跨页与交接](../../tests/sample-pages.test.ts)和[批次游标与版本](../../tests/pending-receipts.test.ts)测试。[正式门禁](https://github.com/chendpoc/senche-erp/actions/runs/49470743813)对应基线提交，未覆盖全部新版页面验收。
- [路由](../../apps/web/src/admin/router/routes/modules/index.ts)、[页面](../../apps/web/src/admin/pages/)及[服务端模块](../../apps/server/src/)是当前代码入口。基线已有独立入库、主数据、扫码与台账页面，尚需按目标导航整合。
- 初查 `codex/member-invites` 时，邀请与样品功能均在工作区。复核时 `codex/sample-workspace@a0a0d0c` 已包含三区详情、流程表单、审计及 038～039，成员邀请与 037 仍为本地改动。两组均不在上述 main 基线。核对工作区差异后再拆后续 PR，不把本地文件当作正式接口或已执行迁移。

## 维护约定

范围变更先改总纲或模块规则，再改对应任务与验收用例。保留既有编号，新需求追加编号。更新状态时记录依据、提交及未验证范围，重新汇总上表。开发规范与验证命令见[仓库入口](../../AGENTS.md)。

## 1.0.12 集成范围

本次集成六模块导航、样品三区与分批办理、主数据维护与审核、成员邀请、角色、审计和配置中心。上表保留 1.0.11 盘点快照，验收时按[矩阵](acceptance.md)逐项记录环境和版本。

- 升级顺序为 037–046 迁移、服务端、Web 与小程序。保留已部署迁移及旧字段语义，累计实收包括已关联隔离件，隔离量单列，待入库排除隔离件。
- 邀请按[双端邀请契约](../../specs/member-invites.md)免手机号加入，已有成员使用定向绑定。发码权限微调限已授权的样品导出。
- Web 基础台账与四套流程工作簿通过 CloudBase RPC 办理，模板、导入原件、导出文件和回执使用私有云存储。发布前需应用 [047 迁移](../../packages/database/src/sql/047_excel_cloud.sql) 并验证真实云存储。
- 本地页面联调、CI、微信真机与正式发布分别记录，禁止用本地结果代替线上验收。
