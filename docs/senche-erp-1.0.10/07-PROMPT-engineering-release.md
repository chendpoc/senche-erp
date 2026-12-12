# Stage 07 · 渐进式 CI 与 1.0.10 发布验收

版本：1.0.10 | 优先级：P1 | Issue: [#131](https://github.com/chendpoc/senche-erp/issues/131) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 07，不要自行扩展到其他阶段。先阅读同目录 `07-PRD-engineering-release.md` 以及 GitHub #131。

## 具体目标
离线检查通过不等于生产可用；此前 Demo function sync 失败且分支门禁未确认。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#124 #125 #126 #127 #128 #129 #130）和现有测试；保护未提交的用户改动。
2. 检查以下入口： .github/workflows/business.yml; .github/workflows/quality.yml; .github/workflows/demo-function-sync.yml; tools/quality; scripts/root-release.ts; apps/server/src/health.ts。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 日常开发增量 lint/format 和受影响模块测试；main 执行依赖感知集成检查及必要回归。
- [ ] 合入 release/1.0.10 前执行全量 lint/typecheck/build/business/server/PG/契约、安全与迁移检查；配置有效门禁，禁止失败合入。
- [ ] 修改共享 Package 必须触发两端相关测试；不为小变更强制全量测试；利用现有 pnpm/GitHub Actions。
- [ ] 排查 Demo sync 失败，确认废弃后移除；清理无引用历史代码、配置及文档。
- [ ] 核验生产配置、迁移校验和、Readiness、部署 SHA、真机与 Web 完整流程及回滚步骤；记录验收证据。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 日常增量路径与 release 全量路径有可复现证据；共享模块变更触发关联测试。
- [ ] Release 门禁失败无法合入；构建与 DB 迁移验证通过。
- [ ] 真实目标环境验收邀请码、撤权、样品、入库、扫码、Excel、审计和文件；记录 SHA、部署版本及回滚方案。

## 非目标
不自动发布未验收版本，不泄露生产凭据，不自行清空生产数据库。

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
