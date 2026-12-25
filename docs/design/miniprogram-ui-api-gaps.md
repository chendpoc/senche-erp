# 小程序 UI 重构接口与功能缺口

## 范围与接入约定

设计输入：`.kimi-design/1a2a8664-bad2-8a7e-8000-0ee174c372f1_sample-erp-miniapp.kui/index.kui`，共 67 个画框。本阶段修改小程序 UI、页面和 request/services，不改云函数、数据库或 Web 管理端。

- 已存在的真实业务继续走 `warehouse-api.js` → `server-api.ts` → `sencheWarehouse`，保留会话、权限、幂等、版本、重试和审计。
- 新能力的读取以 `availability: 'unsupported'` 表示待接入，不能与真实空数据混用。
- 新能力的写入以 `UI_API_PENDING` / 501 拒绝，不能伪造保存、名单、进度、审核或库存结果。
- 通用占位位于 `apps/miniprogram/services/ui-request.ts`。

## 新增设计能力

### 多场产品会

实现位置：`apps/miniprogram/services/meeting-api.ts`、`pages/meetings/`、`pages/meeting-session/`。

| 能力 | 当前状态 | 后端需要 |
| --- | --- | --- |
| 场次列表、搜索、状态筛选、分页 | 读取为 `unsupported` | 场次实体、负责人、计划时间、状态、版本、名单与评审计数 |
| 单场筹备、历史、候选样品 | 读取为 `unsupported` | 每场独立有序名单、候选资格、样品投影、评审记录 |
| 新建、编辑、取消 | `UI_API_PENDING` | 权限、版本检查、取消的审计与删除语义 |
| 添加、移除、清空、排序名单 | `UI_API_PENDING` | 筹备状态校验、完整名单事务、重复与排序冲突处理 |
| 开始会议 | `UI_API_PENDING` | 同事务核对筹备状态和非空名单并冻结名单 |
| 逐款保存决定与意见 | `UI_API_PENDING` | `(meetingId, sampleId)` 唯一归属、会议版本与评审版本、评审人和时间 |
| 结束会议 | `UI_API_PENDING` | 同事务核对全部款已评审，结束后只读 |

产品会首页在场次不可用时展示“上会名单”，由用户进入已有名单和演示，隐藏场次筛选和新建操作。旧 `pages/meeting/` 的全局上会名单与演示继续使用真实 `meetingSamples/dossier`，不能当作新场次数据。多场完成后哪一场决定成为样品当前有效结论仍待业务确认，本阶段没有回写 `sample.meetingOutcome` 或全局 dossier。

### 供应商

实现位置：`apps/miniprogram/services/supplier-api.ts`、`pages/suppliers/`、`pages/supplier-detail/`。

体验版从 `master.suppliers.lookup` 读取可选供应商，仅含已启用且非黑名单的供应商。支持名称搜索、风险筛选和分页。小程序的 `supportsMiniStage` 未开放供应商管理列表、详情、审核与启停，管理端能力不能直接用于小程序。恢复管理入口前须验证相应服务端动作。

| 能力 | 当前状态 | 缺口 |
| --- | --- | --- |
| 新建与编辑 | `UI_API_PENDING` | 设计必填 `contactPhone`，现有供应商模型没有持久化字段；不能丢字段后假成功 |
| 全量待审核、资质不全统计 | `unsupported` | 需要全量汇总，不能用当前页数量替代 |
| 资质上传与下载 | `UI_API_PENDING` | 需要供应商专用上传授权、完成回执和鉴权下载；现有样品附件上传不能直接复用 |
| 列表总数与关联样品总数 | 显示本页数量或 `—` | 真实接口未返回 `total`，不能伪造全量计数 |
| 资质附件展示 | 仅展示真实 fileId | 缺原始文件名、MIME、大小、上传状态和失败重试元数据 |
| 黑名单 | 原值显示“黑名单” | 设计仅定义正常/风险筛选，黑名单的筛选与合作限制待确认 |

### 待办

实现位置：`apps/miniprogram/services/todo-api.ts` 和 `pages/samples/` 的待办页。

- 待收样、待确认入库、本人流程任务使用真实样品、批次和 `workflow.listTasks` 组合。
- `listDoneTodos`：体验版按原稿直接展示三组待办。已办读取为 `unsupported`，需要已办数据源、分页和完成定义。
- `listGeneralTodos`：移库、盘点等通用任务读取为 `unsupported`，不能塞入样品流程任务。
- 任意负责人搜索未接线；当前保留“全部人员 / 我提报的 / 我负责的”真实关系筛选。
- 待办不提供客户端“标记完成”，办理仍进入现有表单或收样入库链路。

## 已有云端入口但客户端未完整接线

| 位置/功能 | 当前表现与影响 | 后续接入点 |
| --- | --- | --- |
| `getSampleSheet` | 商品信息表显示待接入 | 云函数已有样品信息表处理路径，需补客户端字段与文件下载适配 |
| `queryTracking` | 物流信息显示待接入 | 云函数已有物流查询处理路径；`mapSample` 也需恢复可见字段投影 |
| `getWorkflowDatasetRows` | 填报记录不能作为真实空列表展示 | `workflow.getDatasetRows` |
| `getWorkflowRuntime`、`completeWorkflow` | 旧流程运行与完成入口保持停用 | `workflow.getRuntime/complete` 及 `flowRequest` 白名单 |
| `getOnsiteRuntime`、`getOnsiteActionResult`、`applyOnsiteAction` | 现场批次运行态与提交不可用 | `onsite.getRuntime/getResult/apply` |
| `reviewMembership`、`assignMemberDuty` | 成员审批与职责指派不显示可用操作 | 云函数 membership 对应 action；`getMembershipAdmin` 还需真实 applications/duties |
| `logScan`、`recordCameraScan` | 扫码可继续，但不声称已记录审计 | 云函数 request-policy 中已有 action；最近查询还需独立读取与跨账号清理 |
| `reviewCreate` | 候选预核仍是 pending 和空候选 | 云函数已有预核路径；正式 `saveSample` 继续执行并由服务端复核，UI 不宣称查重通过 |
| 样品审计分页 | 当前读取最多 100 条，更多显示待接入 | 需要游标或分页查询；Web 审计中心保留完整入口 |
| `getOrCreateSampleQr` | 只读已有二维码/编码 | 无码样品的真实签发接口与权限待接 |
| 台账分享、有效期、附件排除明细 | 只显示真实文件名、大小和本机路径；分享为 `UI_API_PENDING` | 需要分享方式、授权、有效期和导出内容配置；现有 XLSX 列序与 previewToken 不变 |
| 自定义收样时间 | 仅显示实际时间 | `registerReceipts` 当前不接收 `receivedAt`；如需补录，需服务端字段、权限和审计 |
| 从单一样品追加批次 | 无有效 `typeId` 时显示待确认 | 需要明确样品到规格分组及草稿继承规则 |

## 需要业务确认的规则

1. 多场产品会结束后，样品当前有效结论的选择、覆盖与同步规则。
2. 产品会取消是硬删除、软删除还是取消标记，以及审计保留形式。
3. 评审自动保存时机、已评款修改、多人评审与意见展示规则。
4. 候选样品资格、重复加样、排序冲突及开始前资料/资质要求。
5. 供应商黑名单与风险状态的区别、筛选标签和合作限制。
6. 供应商联系电话、资质元数据与“提交审核”状态重置规则。
7. 已办、通用移库/盘点任务来源及待办徽章统计口径。
8. 扫码最近记录的保存范围、跨账号清理和审计策略。
9. 台账四块内容是否允许自定义，以及分享和有效期规则。
10. 无 `typeId` 的旧档案如何追加批次。

## 建议联调顺序

1. 先补候选预核、扫码审计、现场/旧流程等已有云端入口的客户端接线。
2. 再补供应商联系电话与资质上传元数据，开放新建和编辑。
3. 确定产品会场次模型与有效结论规则后，事务化实现场次、名单和评审。
4. 最后补已办/通用待办、分享、最近查询和自定义收样时间。
