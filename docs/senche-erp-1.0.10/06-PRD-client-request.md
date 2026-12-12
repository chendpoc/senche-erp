# Stage 06 · 客户端请求管理与稳定幂等键

版本：1.0.10 | 优先级：P1 | Issue: [#130](https://github.com/chendpoc/senche-erp/issues/130) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
重复点击和认证/网络重试可能产生不同请求编号；内部小规模系统不需要复杂请求调度。

## 前置依赖
#127 #128；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `apps/miniprogram/services/server-api.ts`
- `apps/miniprogram/services/warehouse-api.js`
- `apps/web/src/admin/request.ts`
- `packages/request`
- `cloudfunctions/sencheWarehouse/postgres/stage-write.ts`

## 功能与技术需求
- [ ] 统一请求错误、loading 和失败恢复；搜索筛选防抖，扫码刷新限流，表单 pending lock。
- [ ] 每个业务意图生成一个 operationId，首次发送前固定；超时、重试、结果查询沿用；参数变化或新意图使用新编号。
- [ ] 写操作不得无条件自动重试；未知提交结果先查询或同键重试；明确 409/version 冲突交互。
- [ ] 保留服务端幂等与事务、Version 和数据库唯一约束；不以客户端锁替代服务端保证。
- [ ] 覆盖样品创建、收样确认、批量操作和 Excel 提交。

## 非目标
不引入 Redis 分布式锁或大型请求调度库。

## 验收标准
- [ ] 快速连点仅一次有效写入，超时后同键重试只产生一条结果。
- [ ] 相同 key 不同内容冲突；失败后锁释放且可恢复；版本冲突提示正常。
- [ ] 两个客户端均通过关键操作回归；无新复杂调度依赖。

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
