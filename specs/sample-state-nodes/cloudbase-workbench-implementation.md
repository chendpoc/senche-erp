# 样品流程工作台实施范围

用户已确定 React Flow、CloudBase 文档数据库和云函数 API，并要求形成专业 ToB 后台风格。本轮以产品会分流、四岗并行、总办复核为可验收切片，每项规则沿用 [流程编辑器技术方案](configurable-workflow-design.md)。

## 编辑器视觉

工作台面向配置管理员和日常运营。顶部定位应用、模块和保存状态，中间画布用于编辑流程，左侧管理节点或表单字段，右侧填写选中项属性。紧凑排版适合频繁操作，空白留给画布和重要反馈。按钮以「试跑」为主操作，保存、检查、撤销分组呈现。

工业式后台以深松绿 `#102B23` 表示应用导航，主操作为 `#13624C`，正文为 `#182F27`，面板白色，画布灰绿 `#EFF4F0`。状态使用颜色与内容双重提示。琥珀表示留样或待办，绿色表示推进，红色用于淘汰或危险操作，退回同时使用虚线及文字。中文使用 PingFang SC 或 Microsoft YaHei，数字和编号使用等宽衬线之外的等宽字体。

## CloudBase 边界

沿用当前 `sencheWarehouse` 事件云函数的微信身份校验及网页管理员会话。在已有白名单中增加 `workflow.*` 业务 API，工作流状态进入专用文档集合。服务端从当前仓库范围生成数据键，客户端不能指定集合和仓库。API 初期限制为启用的管理员办单，后续角色分派按业务评审确认。

每个仓库维持一个产品选品模板及其版本。每个关联样品的流程实例单独存储，包含固定的模板快照、当前节点、并行子任务、表单提交、样品扩展字段和审计。使用 CloudBase SDK 的文档版本条件写入，一个实例的一次推进在同一文档内原子提交。仓储样品只做存在性与归档检查，真实库存和仓库已有字段由原服务维护。

| 命令 | 内容 |
| --- | --- |
| `workflow.getDraft` / `workflow.saveDraft` | 查询与保存模板草稿，编辑带预期版本 |
| `workflow.publish` | 检查结构后冻结版本，供新发起事项使用 |
| `workflow.getInstance` / `workflow.start` | 按样品读取或发起实例，新实例固定当前发布版本 |
| `workflow.complete` | 当前节点或并行任务提交，验证字段、按规则选分支、写入扩展字段、推进节点 |

继续校验未知字段、缺失连接、非人工循环、失效表单引用，以及必填与选项。一次办理需提交预期版本和操作号。相同操作号重复回放时返回确认结果，内容改变或旧版本写入时返回明确错误。只在四岗全完成时推进总办，指定岗位退回后只重开该岗位。

## 实施顺序

1. 将 ToB 风格落在现有 React Flow 原型，并验证画布、表单和试跑还能办理。
2. 实现云函数服务、CloudBase SDK 存储适配和针对状态推进的离线并发验证。按项目已有编译流程产出云函数包。
3. 用 CLI 核对目标环境与专用集合，基于当前发布的配对规则完成可授权的云端验证。在线检查包括函数读回、样品实例重开、角色拒绝与状态原号重试。实际云端结果应与本地测试分别记录。

## 调用与启用

云函数保留事件格式 `{ action, args: [input] }`，返回 `{ ok, data }` 或稳定错误码。微信端通过仓库既有云函数名称和发布参数调用。网页可经已有同源管理员请求入口调用。原型页面用本地示例验证编辑交互，线上入口接线和真实微信身份尚待联调。

| 操作 | 输入（`args[0]`） |
| --- | --- |
| `workflow.getDraft` | `{}` |
| `workflow.saveDraft` | `{ expectedRevision, requestId, draft }` |
| `workflow.publish` | `{ expectedRevision, requestId }` |
| `workflow.start` | `{ sampleId, templateVersion, requestId }` |
| `workflow.getInstance` | `{ sampleId }` |
| `workflow.complete` | `{ sampleId, nodeId, expectedRevision, requestId, values?, taskId?, reason?, reopenTaskIds? }` |

写入成功返回操作版本，可重新查询读取当前状态。网络超时后沿用原操作号和原内容。新版本冲突先读回，再按新版本提交新的操作号。进入并行组时待办由子任务生成，最后一项完成后推进。指定岗位退回必须有原因，且只可重开上轮已完成的本组岗位。

启用前使用 CLI 已授权账号核对 CloudBase 环境和现有函数。专用演示版本使用集合 `senche_demo_workflows`，由管理员创建并设客户端读写为禁止。函数环境变量 `SENCHE_WORKFLOW_COLLECTION` 只能配置到与部署模式对应的集合名。未配置时 API 返回 `WORKFLOW_SETUP`。部署沿用[专用演示发布规范](../../docs/demo-cloud-release.md)及同 SHA 构建要求。集合权限参见 [CloudBase 文档型数据库](https://cloud.tencent.com/document/product/876/46897)与[安全规则](https://cloud.tencent.com/document/product/876/41802)。

模板文档保留可编辑草稿和当前已发布版本。每个实例保存启动时的定义快照，发布新版不会改动在途实例。附加表单数据写入实例关联的样品扩展字段。当前实现允许 `packaging` 和 `description`，后者也是流程扩展说明。复用既有仓库字段需要单独的跨文档原子写入验证。

## 本地验收记录

- React Flow 原型的 ToB 视觉已在桌面 Chrome 验证。真实拖拽与连线、条件编辑撤销、并行组折叠、挂表、本地草稿恢复及表单写回预览可用。
- `npm --prefix tools run typecheck`、`npm --prefix tools run build:tracking`、`npm --prefix tools run check` 已通过。业务回归通过 413 项，其中流程新增 5 项覆盖分流与定向返工、并发及重放、模板版本固定、SDK 条件写入适配和云函数身份门禁。
- CLI 初次授权页面返回成功，但函数列表仍返回 `AUTH_FAILED`。目前尚无实际环境读回、集合权限验证、部署成功或云端办结记录。
