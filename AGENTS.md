# 开发入口

样品、审核、库存、台账先看[业务索引](docs/architecture.md)，按行定位规则、实现和测试。默认只读相关段落。

| 目录 | 从这里开始 |
| --- | --- |
| apps/miniprogram | app.json 注册页面，services/warehouse-api.js 暴露业务接口，request/cloud.ts 调用云函数 |
| apps/web | src/admin/ 放 Vue 管理后台，src/request/ 发起请求，build.ts 和 Vite 构建静态客户端 |
| apps/server | src/main.ts 启动 Nest 服务，src/inbound.module.ts 处理入库 |
| cloudfunctions/sencheWarehouse | index.js 接入云函数，handler.js 和 actions/ 分派动作，packages/database/src/warehouse/api.ts 执行业务 |
| packages | constants、types、utils、request 和 database 提供共享常量、契约、纯函数、响应解析与 PostgreSQL 实现 |
| scripts、tools/quality | 构建与预览命令、提交树检查及质量测试 |
| specs、docs | 业务契约、当前运行与发布说明 |

默认跳过 miniprogram_npm/、docs/archive/、demos/、dist/、pnpm-lock.yaml。修改演示或依赖时按需读取对应文件。

## 业务界面与文案

业务界面只展示帮助用户判断现状、选择下一步、避免误操作或解决问题的信息。默认删除复述界面、解释实现机制、技术版本和权限判定逻辑的文案。用明确的业务动词命名操作，阻塞时说明缺什么、如何处理。保留必要的风险提示和审计信息。优先复用成熟组件与标准交互。

## Web 管理后台

- 从[范围与模块索引](docs/web-admin/README.md)进入[产品总纲](docs/web-admin/PRD.md)。实施前定位需求编号，对照[实施计划](docs/web-admin/PLAN.md)、已有能力和[验收矩阵](docs/web-admin/acceptance.md)。
- 固定六个一级模块，按权限裁剪。样品列表为默认首页，详情承载业务操作。无工作台、独立仓储作业中心、未认领包裹池、借样领用或临期预警视图。
- 实现力求精练、简单、高效。优先复用 Vue、Ant Design Vue 和已有接口。按需查询，避免逐条请求、重复校验、无依据的兜底和预先抽象。
- 服务端实时鉴权并执行盲审投影。区分实收、确认入库与当前库存，逐批事务写入，保留幂等、更新版本检查与同事务审计。旧流程实例沿用冻结版本，独立资料按记录、样品和模板版本校验。
- Web 范围以新 PRD 为准，现有业务语义遵循专项契约。跨端冲突先记录并解决，禁止静默改义。范围、规则或验收变化时同步更新对应文档。

## 验证

使用 .nvmrc 固定版本。在仓库根目录运行：

- 单个业务文件：`node --test tests/warehouse-route.test.ts`。
- 单个 PostgreSQL 文件：配置一次性测试库 PG_TEST_URL 后运行 `node --test tests/postgres-auth.test.ts`。
- 类型和回归：`pnpm typecheck`、`pnpm test:business`、`pnpm test:postgres`、`pnpm test:server`。
- 构建和质量：`pnpm build:web`、`pnpm build:function`、`pnpm test:quality`。提交和 CI 按 CONTRIBUTING.md 验证。

## 架构与发布约束

- 服务端决定权限、工作区隔离与盲审投影。保留跨端错误码、状态、XLSX 列序和逐批入库事务语义。
- 保留 project.config.json 对本地上传签名密钥的打包排除。
- 在现有主目录切换普通分支。开发、评审、子任务和 PR 都使用此目录。
- 合入后同步本地 main。正式环境只部署 sencheWarehouse，不再同步专用演示函数。CI 成功后用同一提交 prepare/verify 客户端，再交付微信预览码。
