# Stage 01 · 共享数据库与 Package 依赖收敛

版本：1.0.10 | 优先级：P0 | Issue: [#125](https://github.com/chendpoc/senche-erp/issues/125) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
Nest 仍依赖旧云函数内 @senche/warehouse/postgres；数据库迁移、权限和运行配置归属不清。

## 前置依赖
#124；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `apps/server/src/runtime.ts`
- `apps/server/src/stage-two.service.ts`
- `cloudfunctions/sencheWarehouse/postgres`
- `pnpm-workspace.yaml`
- `tools/quality/architecture.ts`

## 功能与技术需求
- [ ] 盘点依赖及 SQL 入口，将共享数据库与契约模块移出运行时入口目录；按需要抽离，不强制每个目录成为独立 Package。
- [ ] 保留单一 schema/migration 权威，迁移校验和与 readiness 对齐；统一 Workspace/Env/App 配置来源，清除不必要硬编码。
- [ ] 普通查询优先经 Stage 00 验证的官方 SDK；复杂查询、批量及原子写入使用 SQL/transaction/RPC；禁止双端重写业务规则。
- [ ] 保留事务、索引、FK、唯一约束、数据范围、幂等和审计；对生产和本地测试路径做契约验证。
- [ ] 修复 pnpm 构建、云函数打包、Nest 镜像及共享类型依赖；删除有证据无引用的旧入口依赖。

## 非目标
不更换数据库，不自行造 ORM；不因目录美观改写已验证 SQL。

## 验收标准
- [ ] Nest 与云函数不依赖对方入口 Package，均可独立构建。
- [ ] 两端共享迁移和数据契约；权限过滤、事务失败回滚、唯一约束回归通过。
- [ ] 配置权威来源唯一；变更迁移有可复现测试及回滚说明。

## 交付物
- 独立 PR、代码及必要 migration、测试和更新后的契约/运维文档。
- 验收矩阵：场景、预期、实际、证据、状态（通过/失败/未验证）。
- 变更与删除清单、风险及回滚说明。

## 全局约束
- 目标版本 1.0.10；审查参考 SHA `4c2094c`，实施必须以最新 main 为准。先读 AGENTS.md、现有 specs、tests、发布文档。
- 双运行时、共享领域、唯一 PostgreSQL；官方 SDK 优先，复杂业务用 SQL/Transaction/RPC；原生云存储最小权限。
- 不增加 ERP 业务功能，不重做 UI，不引入额外基础设施；不为历史数据兼容扩大范围，但不得未经授权破坏生产数据。
- 每阶段独立 PR，不直接推送 release 或发布；无凭据、真实个人资料或邀请码明文进入日志/仓库。
- 保留服务端事务、权限、幂等、Version、审计；不以静态或离线测试替代生产验收。
