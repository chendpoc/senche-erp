# 森澈 ERP 1.0.10 · Architecture Simplification Refactor

[GitHub Roadmap #132](https://github.com/chendpoc/senche-erp/issues/132)

## 版本目标
小程序通过微信原生云函数与存储，无自有请求域名；Web 通过 NestJS REST。两个运行时独立，共享业务规则、RBAC 与唯一 PG 数据源。用户准入由一次性邀请码绑定 APPID+OPENID 实现；移除小程序自建 Token 与手机号授权依赖。普通查询优先官方 SDK，复杂操作用 SQL/事务/RPC。

本版本的唯一发布目标为 `combined-pony-d8g6eu28363d20b29`。真机及 CloudBase 写入验收由维护者确认该环境内的测试身份、数据范围和操作窗口。

## 执行顺序
00 → 01 → 02 → 03 → 04；05 在平台与准入确认后可并行；06 在契约稳定后执行；07 可提前建设门禁，最终验收依赖全部阶段。

| Stage | Issue | PRD | Prompt |
|---|---|---|---|
| 00 架构基线与 CloudBase 原生能力验证 | [#124](https://github.com/chendpoc/senche-erp/issues/124) | [00-PRD](00-PRD-architecture-baseline.md) | [00-PROMPT](00-PROMPT-architecture-baseline.md) |
| 01 共享数据库与 Package 依赖收敛 | [#125](https://github.com/chendpoc/senche-erp/issues/125) | [01-PRD](01-PRD-database-shared-packages.md) | [01-PROMPT](01-PROMPT-database-shared-packages.md) |
| 02 一次性邀请码与 OPENID 用户准入 | [#126](https://github.com/chendpoc/senche-erp/issues/126) | [02-PRD](02-PRD-user-admission.md) | [02-PROMPT](02-PROMPT-user-admission.md) |
| 03 小程序认证与 Web Session 简化 | [#127](https://github.com/chendpoc/senche-erp/issues/127) | [03-PRD](03-PRD-auth-simplification.md) | [03-PROMPT](03-PROMPT-auth-simplification.md) |
| 04 双运行时独立与业务契约统一 | [#128](https://github.com/chendpoc/senche-erp/issues/128) | [04-PRD](04-PRD-dual-runtime.md) | [04-PROMPT](04-PROMPT-dual-runtime.md) |
| 05 原生云存储与 Bucket 业务权限 | [#129](https://github.com/chendpoc/senche-erp/issues/129) | [05-PRD](05-PRD-native-storage.md) | [05-PROMPT](05-PROMPT-native-storage.md) |
| 06 客户端请求管理与稳定幂等键 | [#130](https://github.com/chendpoc/senche-erp/issues/130) | [06-PRD](06-PRD-client-request.md) | [06-PROMPT](06-PROMPT-client-request.md) |
| 07 渐进式 CI 与 1.0.10 发布验收 | [#131](https://github.com/chendpoc/senche-erp/issues/131) | [07-PRD](07-PRD-engineering-release.md) | [07-PROMPT](07-PROMPT-engineering-release.md) |

## 版本 DoD
- [ ] 微信真机通过邀请码准入，无自建 Token、手机号依赖或自有请求域名。
- [ ] Web 管理员可管理用户、角色、停用、解绑；下一次请求撤权生效。
- [ ] 两运行时独立；双端样品、入库、主数据、扫码、Excel、审计一致。
- [ ] 原生存储双端读写同一资产，最小权限且不能绕过业务准入。
- [ ] 服务端幂等、事务、Version、审计保持正确；客户端防抖限流和稳定幂等键。
- [ ] 日常增量检查、Release 全量门禁与真实生产验收；部署 SHA 和回滚证据完整。
- [ ] 旧实现清理须有无引用和替代能力验证证据。

## 全局约束
- 初期实现以当前业务场景、数据规模和已确认的验收标准为准，采用满足这些要求的最简单实现。业务方提出实际需求后，再将扩展能力纳入项目范围开发。
- 目标版本 1.0.10；审查参考 SHA `4c2094c`，实施必须以最新 main 为准。先读 AGENTS.md、现有 specs、tests、发布文档。
- 双运行时、共享领域、唯一 PostgreSQL；官方 SDK 优先，复杂业务用 SQL/Transaction/RPC；原生云存储最小权限。
- 不增加 ERP 业务功能，不重做 UI，不引入额外基础设施；不为历史数据兼容扩大范围，但不得未经授权破坏生产数据。
- 每阶段独立 PR，不直接推送 release 或发布；无凭据、真实个人资料或邀请码明文进入日志/仓库。
- 保留服务端事务、权限、幂等、Version、审计；不以静态或离线测试替代生产验收。

## 官方能力参考（实际可用性以 Stage 00 验证为准）
- https://docs.cloudbase.net/quick-start/pg-in-miniprogram
- https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram
- https://docs.cloudbase.net/database/postgresql/connecting-to-postgresql
