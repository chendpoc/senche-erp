# Stage 01 · 共享数据库与 Package 依赖收敛

版本：1.0.10 | 优先级：P0 | Issue: [#125](https://github.com/chendpoc/senche-erp/issues/125) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 01，不要自行扩展到其他阶段。先阅读同目录 `01-PRD-database-shared-packages.md` 以及 GitHub #125。

## 具体目标
Nest 仍依赖旧云函数内 @senche/warehouse/postgres；数据库迁移、权限和运行配置归属不清。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#124）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/server/src/runtime.ts; apps/server/src/stage-two.service.ts; cloudfunctions/sencheWarehouse/postgres; pnpm-workspace.yaml; tools/quality/architecture.ts。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 盘点依赖及 SQL 入口，将共享数据库与契约模块移出运行时入口目录；按需要抽离，不强制每个目录成为独立 Package。
- [ ] 保留单一 schema/migration 权威，迁移校验和与 readiness 对齐；统一 Workspace/Env/App 配置来源，清除不必要硬编码。
- [ ] 普通查询优先经 Stage 00 验证的官方 SDK；复杂查询、批量及原子写入使用 SQL/transaction/RPC；禁止双端重写业务规则。
- [ ] 保留事务、索引、FK、唯一约束、数据范围、幂等和审计；对生产和本地测试路径做契约验证。
- [ ] 修复 pnpm 构建、云函数打包、Nest 镜像及共享类型依赖；删除有证据无引用的旧入口依赖。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] Nest 与云函数不依赖对方入口 Package，均可独立构建。
- [ ] 两端共享迁移和数据契约；权限过滤、事务失败回滚、唯一约束回归通过。
- [ ] 配置权威来源唯一；变更迁移有可复现测试及回滚说明。

## 非目标
不更换数据库，不自行造 ORM；不因目录美观改写已验证 SQL。

## 最终汇报格式
- 基线 SHA / 分支 / Issue
- 实际变更（路径及原因）与删除清单
- 测试命令、退出状态、证据链接
- 已通过 / 失败 / 未验证的验收项
- 安全与回滚风险、下一阶段交接
- 只有证据充分时才标记 Issue 完成

## 全局约束
- 目标版本 1.0.10；审查参考 SHA `4c2094c`，实施必须以最新 main 为准。先读 AGENTS.md、现有 specs、tests、发布文档。
- 双运行时、共享领域、唯一 PostgreSQL；官方 SDK 优先，复杂业务用 SQL/Transaction/RPC；原生云存储最小权限。
- 不增加 ERP 业务功能，不重做 UI，不引入额外基础设施；不为历史数据兼容扩大范围，但不得未经授权破坏生产数据。
- 每阶段独立 PR，不直接推送 release 或发布；无凭据、真实个人资料或邀请码明文进入日志/仓库。
- 保留服务端事务、权限、幂等、Version、审计；不以静态或离线测试替代生产验收。
