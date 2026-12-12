# Stage 07 · 渐进式 CI 与 1.0.10 发布验收

版本：1.0.10 | 优先级：P1 | Issue: [#131](https://github.com/chendpoc/senche-erp/issues/131) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
离线检查通过不等于生产可用；此前 Demo function sync 失败且分支门禁未确认。

## 前置依赖
#124 #125 #126 #127 #128 #129 #130；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `.github/workflows/business.yml`
- `.github/workflows/quality.yml`
- `.github/workflows/demo-function-sync.yml`
- `tools/quality`
- `scripts/root-release.ts`
- `apps/server/src/health.ts`

## 功能与技术需求
- [ ] 日常开发增量 lint/format 和受影响模块测试；main 执行依赖感知集成检查及必要回归。
- [ ] 合入 release/1.0.10 前执行全量 lint/typecheck/build/business/server/PG/契约、安全与迁移检查；配置有效门禁，禁止失败合入。
- [ ] 修改共享 Package 必须触发两端相关测试；不为小变更强制全量测试；利用现有 pnpm/GitHub Actions。
- [ ] 排查 Demo sync 失败，确认废弃后移除；清理无引用历史代码、配置及文档。
- [ ] 核验生产配置、迁移校验和、Readiness、部署 SHA、真机与 Web 完整流程及回滚步骤；记录验收证据。

## 非目标
不自动发布未验收版本，不泄露生产凭据，不自行清空生产数据库。

## 验收标准
- [ ] 日常增量路径与 release 全量路径有可复现证据；共享模块变更触发关联测试。
- [ ] Release 门禁失败无法合入；构建与 DB 迁移验证通过。
- [ ] 真实目标环境验收邀请码、撤权、样品、入库、扫码、Excel、审计和文件；记录 SHA、部署版本及回滚方案。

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
