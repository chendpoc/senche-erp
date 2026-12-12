# Stage 06 · 客户端请求管理与稳定幂等键

版本：1.0.10 | 优先级：P1 | Issue: [#130](https://github.com/chendpoc/senche-erp/issues/130) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 06，不要自行扩展到其他阶段。先阅读同目录 `06-PRD-client-request.md` 以及 GitHub #130。

## 具体目标
重复点击和认证/网络重试可能产生不同请求编号；内部小规模系统不需要复杂请求调度。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#127 #128）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/miniprogram/services/server-api.ts; apps/miniprogram/services/warehouse-api.js; apps/web/src/admin/request.ts; packages/request; cloudfunctions/sencheWarehouse/postgres/stage-write.ts。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 统一请求错误、loading 和失败恢复；搜索筛选防抖，扫码刷新限流，表单 pending lock。
- [ ] 每个业务意图生成一个 operationId，首次发送前固定；超时、重试、结果查询沿用；参数变化或新意图使用新编号。
- [ ] 写操作不得无条件自动重试；未知提交结果先查询或同键重试；明确 409/version 冲突交互。
- [ ] 保留服务端幂等与事务、Version 和数据库唯一约束；不以客户端锁替代服务端保证。
- [ ] 覆盖样品创建、收样确认、批量操作和 Excel 提交。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 快速连点仅一次有效写入，超时后同键重试只产生一条结果。
- [ ] 相同 key 不同内容冲突；失败后锁释放且可恢复；版本冲突提示正常。
- [ ] 两个客户端均通过关键操作回归；无新复杂调度依赖。

## 非目标
不引入 Redis 分布式锁或大型请求调度库。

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
