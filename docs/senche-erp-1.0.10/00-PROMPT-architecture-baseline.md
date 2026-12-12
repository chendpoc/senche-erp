# Stage 00 · 架构基线与 CloudBase 原生能力验证

版本：1.0.10 | 优先级：P0 | Issue: [#124](https://github.com/chendpoc/senche-erp/issues/124) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 00，不要自行扩展到其他阶段。先阅读同目录 `00-PRD-architecture-baseline.md` 以及 GitHub #124。

## 具体目标
此前手机号授权受平台凭据阻塞；目标已改为邀请准入。PG、存储、Web Auth 的实际能力必须先验证。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（无）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/server/README.md; apps/server/src/runtime.ts; apps/miniprogram/services/server-api.ts; docs/miniprogram-cloud-bridge.md。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 记录最新 main SHA、环境配置来源、SDK/运行时版本、部署拓扑和现有调用图。
- [ ] 在现有 CloudBase 目标环境使用隔离测试身份验证 wx.cloud.callFunction 与服务端可信 APPID/OPENID；拒绝伪造上下文。
- [ ] 验证官方 Node SDK 普通查询、权限过滤与分页；验证 PostgreSQL 协议、连接池、事务和原子 RPC 的可达性及权限，选择最简有效路径。
- [ ] 验证 wx.cloud.uploadFile/downloadFile/getTempFileURL 与服务端官方存储 SDK 的同一文件资产访问，测试 Bucket 身份映射与撤权。
- [ ] 评估 CloudBase Auth 管理员创建账号、禁止公开注册、凭据验证和账号停用；不满足则保留安全 Cookie Session。
- [ ] 输出支持矩阵、官方文档链接、实测命令及脱敏结果、失败原因、替代路径；不因文档支持就删除现有实现。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 实测矩阵涵盖两种运行时和所有关键能力，明确通过/失败/未验证。
- [ ] 无生产业务数据修改、无密钥或个人数据进入仓库。
- [ ] 任何后续破坏性重构须有可用替代路径的证据。

## 非目标
能力验证和设计定稿，不做全面迁移；不创建无必要的隔离 Demo 项目。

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
