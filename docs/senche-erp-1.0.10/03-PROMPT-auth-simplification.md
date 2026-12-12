# Stage 03 · 小程序认证与 Web Session 简化

版本：1.0.10 | 优先级：P0 | Issue: [#127](https://github.com/chendpoc/senche-erp/issues/127) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 03，不要自行扩展到其他阶段。先阅读同目录 `03-PRD-auth-simplification.md` 以及 GitHub #127。

## 具体目标
现有自建小程序 token/refresh、手机号 OpenAPI、authBridge 与跨服务断言产生复杂度；Web logout 存在过期 access 边界。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#126）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/miniprogram/services/server-api.ts; apps/server/src/auth.module.ts; apps/server/src/auth.guard.ts; apps/web/src/admin/session.ts; cloudfunctions/authBridge; sql/029_session_policy.sql。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 小程序所有业务 Action 以 cloud.getWXContext 可信身份解析用户，逐请求检查准入及 RBAC；不接受 event 中的身份声明。
- [ ] 邀请码验证完成后移除小程序 access/refresh、自动刷新、手机号授权、跨服务签名断言与无引用 authBridge；保留必要 Web 认证。
- [ ] Web 优先采用 Stage 00 验证的 CloudBase Auth，否则保持简洁 HttpOnly/Secure/SameSite Cookie Session 与 Origin 校验。
- [ ] 修复过期 Access Token 下 logout、refresh/logout 并发、凭据撤销及失败提示；服务端退出不可被刷新恢复。
- [ ] 区分小程序返回入口/本地退出与管理员解绑；平台自动身份仍有效，普通退出不是撤销准入。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 伪造 APPID/OPENID 或无可信上下文的请求被拒绝。
- [ ] 停用/解绑/撤权立即在下一次请求生效，无小程序自建 token。
- [ ] Web 过期 access、重复 logout、并发 refresh/logout 的测试通过；退出后旧凭据不能恢复。
- [ ] 旧认证入口与依赖无引用且回归通过后删除。

## 非目标
不强制统一两端认证协议；不自行实现平台已有认证能力。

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
