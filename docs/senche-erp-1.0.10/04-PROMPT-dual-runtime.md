# Stage 04 · 双运行时独立与业务契约统一

版本：1.0.10 | 优先级：P1 | Issue: [#128](https://github.com/chendpoc/senche-erp/issues/128) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 04，不要自行扩展到其他阶段。先阅读同目录 `04-PRD-dual-runtime.md` 以及 GitHub #128。

## 具体目标
双通道是解决小程序无自有域名的明确决策，而非冗余；问题是运行时互调和重复业务逻辑。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#125 #126 #127）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/server/src/*module.ts; cloudfunctions/sencheWarehouse/handler.js; cloudfunctions/sencheWarehouse/postgres; apps/miniprogram/services/server-api.ts; packages/constants; packages/types。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 小程序仅走 wx.cloud.callFunction Action，Web 仅走 Nest REST；两端独立部署、独立访问同一 PG，不互调。
- [ ] 统一 DTO、输入校验、错误码、Actor、数据权限与业务规则；传输层只转换协议。
- [ ] 对样品提报、收样、确认入库、分类供应商货位、扫码、Excel、审计建立跨端契约矩阵。
- [ ] 共享事务、幂等、版本冲突、盲审及审计规则；保留已验证原子 SQL，避免 TS 重写同一规则。
- [ ] 删除小程序 HTTP 备用业务通道和无引用旧服务入口；记录依赖图与删除清单。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 停止 Nest 后小程序核心业务仍可用；停止云函数后 Web 核心业务仍可用（隔离环境验证）。
- [ ] 同用户同业务操作双端权限、状态、错误语义、查询与审计一致。
- [ ] 跨端越权、盲审、并发更新及幂等回归通过。

## 非目标
不合并运行时、不新增中间服务；不改变现有业务流程与 UI。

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
