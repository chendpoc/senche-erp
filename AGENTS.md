# 开发入口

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
