# Stage 05 · 原生云存储与 Bucket 业务权限

版本：1.0.10 | 优先级：P1 | Issue: [#129](https://github.com/chendpoc/senche-erp/issues/129) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 执行指令
你是 senche-erp 的 Coding Agent。完成 Stage 05，不要自行扩展到其他阶段。先阅读同目录 `05-PRD-native-storage.md` 以及 GitHub #129。

## 具体目标
小程序无自有请求域名，需要使用微信原生上传下载；存储不能成为业务准入绕过路径。

## 执行步骤
1. 检查 git status、最新 main SHA、AGENTS.md、前置 Issue（#124 #126 #127）和现有测试；保护未提交的用户改动。
2. 检查以下入口：apps/miniprogram/services/sample-photo.js; apps/miniprogram/services/server-api.ts; apps/server/src/upload.module.ts; cloudfunctions/sencheWarehouse/storage; docs/demo-photo-signed-upload.md。实际路径以最新源码为准。列出最小变更方案和风险；若关键能力未验证，记录阻塞，不虚构结果。
3. 按以下任务逐项实现，先写失败回归用例再修复（能力探测阶段则提供可复现实测）：
- [ ] 使用 wx.cloud.uploadFile/downloadFile/getTempFileURL 与官方服务端存储 SDK；统一逻辑文件资产和 Bucket，避免自造上传协议。
- [ ] 复用或建立文件资产记录：fileID/object key、owner、关联对象、类型、大小、状态；不持久化临时 URL。
- [ ] 根据 Stage 00 验证结果配置最小权限 Bucket，映射平台身份和 ERP 准入，限制未绑定、停用、跨对象读取/上传/删除。
- [ ] 若原生直传无法保证权限，采用官方支持的受控上传/下载机制，不开放公共读写；明确临时链接有效期及撤权窗口。
- [ ] 校验文件类型、大小、归属、上传完成状态；处理失败、孤儿文件、清理和审计；使用隔离对象测试。
4. 运行受影响模块的测试、lint、typecheck 和必要构建；涉及数据库须使用隔离测试库。Stage 07 执行全量门禁；实际脚本先读 package.json 与 workflow。
5. 复核安全边界、依赖方向、废弃代码引用与文档；不为达成测试而放宽权限、跳过测试或吞掉错误。
6. 输出独立 PR 或待提交 diff；未经授权不发布、不改正式数据。

## 验收条件
- [ ] 双端读取同一资产，真机原生上传下载成功；直接 SDK 请求也不能绕过权限。
- [ ] 未绑定、停用、跨对象用户被拒绝；临时 URL 生命周期与撤权边界有证据。
- [ ] 失败上传不会生成可见业务脏数据；无无期限公开链接。

## 非目标
不增加独立文件服务；不假设平台存储策略天然等同 ERP RBAC。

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
