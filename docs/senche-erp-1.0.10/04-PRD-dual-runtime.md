# Stage 04 · 双运行时独立与业务契约统一

版本：1.0.10 | 优先级：P1 | Issue: [#128](https://github.com/chendpoc/senche-erp/issues/128) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
双通道是解决小程序无自有域名的明确决策，而非冗余；问题是运行时互调和重复业务逻辑。

## 前置依赖
#125 #126 #127；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `apps/server/src/*module.ts`
- `cloudfunctions/sencheWarehouse/handler.js`
- `cloudfunctions/sencheWarehouse/postgres`
- `apps/miniprogram/services/server-api.ts`
- `packages/constants`
- `packages/types`

## 功能与技术需求
- [ ] 小程序仅走 wx.cloud.callFunction Action，Web 仅走 Nest REST；两端独立部署、独立访问同一 PG，不互调。
- [ ] 统一 DTO、输入校验、错误码、Actor、数据权限与业务规则；传输层只转换协议。
- [ ] 对样品提报、收样、确认入库、分类供应商货位、扫码、Excel、审计建立跨端契约矩阵。
- [ ] 共享事务、幂等、版本冲突、盲审及审计规则；保留已验证原子 SQL，避免 TS 重写同一规则。
- [ ] 删除小程序 HTTP 备用业务通道和无引用旧服务入口；记录依赖图与删除清单。

## 非目标
不合并运行时、不新增中间服务；不改变现有业务流程与 UI。

## 验收标准
- [ ] 停止 Nest 后小程序核心业务仍可用；停止云函数后 Web 核心业务仍可用（隔离环境验证）。
- [ ] 同用户同业务操作双端权限、状态、错误语义、查询与审计一致。
- [ ] 跨端越权、盲审、并发更新及幂等回归通过。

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
