# 开发入口

仓库根目录用 .nvmrc，核对 git status -sb，保留无关改动。开发、子任务、评审和 PR 在主目录切普通分支。

- `node scripts/context.ts task 库存 --dev` 可换审核、权限、台账、签收重试或入库重试。单点复现与复测用 --fix，跨层排障 --debug，评审 --review。已有状态和证据不重读，合并独立查询。
- 其他场景查[业务索引](docs/architecture.md)和[按需命令](docs/context-plan.md#任务命令)。测试用 `node scripts/context.ts run 命令 参数…`，失败查日志。仅按任务加载相关技能。
- Web 先按[模块索引](docs/web-admin/README.md)核对总纲、需求编号、计划和验收。跨端冲突先记录解决，变更同步文档。

## 业务边界

- 文案只帮助判断、操作、避错和排障。用业务动词，阻塞说明缺项和处理方法，保留风险与审计，删除机制、版本和权限逻辑说明。
- 服务端实时鉴权、隔离工作区并投影盲审。区分实收、确认入库、当前库存。保留逐批事务、幂等、版本检查、同事务审计、跨端错误码与状态、XLSX 列序。旧流程沿用冻结版本，独立资料校验记录、样品和模板版本。涉及这些规则须查完整链路。

## 验证与发布

按 [CONTRIBUTING.md](CONTRIBUTING.md) 执行检查，摘要不替代门禁。PostgreSQL 只用一次性 PG_TEST_URL。共享代码变更后 pnpm build:mini-packages 并同步提交生成物。保留 project.config.json 排除上传签名密钥。合入后同步本地 main。正式云函数只部署 sencheWarehouse。CI 成功后同提交 prepare/verify 客户端，再交付微信预览码。
