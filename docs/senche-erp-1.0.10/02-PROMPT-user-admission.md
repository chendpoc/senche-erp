# Stage 02 · 一次性邀请码与 OPENID 用户准入

版本：1.0.10 | 优先级：P0 | Issue: [#126](https://github.com/chendpoc/senche-erp/issues/126) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 02，不要自行扩展到其他阶段。先阅读同目录 `02-PRD-user-admission.md` 以及 GitHub #126。

## 具体目标
真实需求是管理员决定谁可进入 ERP，不需要手机号授权或同微信多手机号切换。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#125）和现有测试；保护未提交的用户改动。
2. 检查以下入口：cloudfunctions/sencheWarehouse/postgres/sql/007_auth.sql; sql/029_session_policy.sql; apps/server/src/rbac.module.ts; apps/web/src/admin/pages/access.ts; apps/miniprogram/pages/auth-gate/index.ts。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 复用 sys_user 作为准入权威，sys_user_identity 记录 APPID+OPENID 与 User ID；保证唯一身份关联及一个账号的绑定策略。
- [ ] 新增邀请记录：目标用户、摘要、有效期、核销/撤销时间、创建人；高熵随机码、限速、原子核销，不记录明文。
- [ ] Web 管理员创建用户、分配部门角色、生成/撤销邀请、启停账号及解绑微信；所有操作有权限校验和审计。
- [ ] 小程序未绑定展示邀请码入口；从可信上下文取身份并核销；成功后读取用户资料和权限，不接受客户端声明的 User ID。
- [ ] 停用/解绑/撤权在下一次受保护请求生效；不允许公开注册或绕过邀请；旧手机号白名单在替代验证后清理。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 有效邀请码仅一次成功，并发核销只有一方成功；过期、撤销、已用、错误、身份冲突全部拒绝。
- [ ] 未绑定及停用用户不能访问任何受保护业务；管理员权限隔离正确。
- [ ] 同一用户在 Web 与小程序读取一致的业务身份和角色；审计不泄露邀请码。

## 非目标
不做多手机号切换，不要求手机号；邀请码通过可信渠道交付，不能将邀请码持有视为实名证明。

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
