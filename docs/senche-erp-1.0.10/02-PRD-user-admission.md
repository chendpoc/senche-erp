# Stage 02 · 一次性邀请码与 OPENID 用户准入

版本：1.0.10 | 优先级：P0 | Issue: [#126](https://github.com/chendpoc/senche-erp/issues/126) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
真实需求是管理员决定谁可进入 ERP，不需要手机号授权或同微信多手机号切换。

## 前置依赖
#125；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `cloudfunctions/sencheWarehouse/postgres/sql/007_auth.sql`
- `sql/029_session_policy.sql`
- `apps/server/src/rbac.module.ts`
- `apps/web/src/admin/pages/access.ts`
- `apps/miniprogram/pages/auth-gate/index.ts`

## 功能与技术需求
- [ ] 复用 sys_user 作为准入权威，sys_user_identity 记录 APPID+OPENID 与 User ID；保证唯一身份关联及一个账号的绑定策略。
- [ ] 新增邀请记录：目标用户、摘要、有效期、核销/撤销时间、创建人；高熵随机码、限速、原子核销，不记录明文。
- [ ] Web 管理员创建用户、分配部门角色、生成/撤销邀请、启停账号及解绑微信；所有操作有权限校验和审计。
- [ ] 小程序未绑定展示邀请码入口；从可信上下文取身份并核销；成功后读取用户资料和权限，不接受客户端声明的 User ID。
- [ ] 停用/解绑/撤权在下一次受保护请求生效；不允许公开注册或绕过邀请；旧手机号白名单在替代验证后清理。

## 非目标
不做多手机号切换，不要求手机号；邀请码通过可信渠道交付，不能将邀请码持有视为实名证明。

## 验收标准
- [ ] 有效邀请码仅一次成功，并发核销只有一方成功；过期、撤销、已用、错误、身份冲突全部拒绝。
- [ ] 未绑定及停用用户不能访问任何受保护业务；管理员权限隔离正确。
- [ ] 同一用户在 Web 与小程序读取一致的业务身份和角色；审计不泄露邀请码。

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
