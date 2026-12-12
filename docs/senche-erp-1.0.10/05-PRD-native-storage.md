# Stage 05 · 原生云存储与 Bucket 业务权限

版本：1.0.10 | 优先级：P1 | Issue: [#129](https://github.com/chendpoc/senche-erp/issues/129) | Roadmap: [#132](https://github.com/chendpoc/senche-erp/issues/132)

## 背景与目标
小程序无自有请求域名，需要使用微信原生上传下载；存储不能成为业务准入绕过路径。

## 前置依赖
#124 #126 #127；前置验收完成后再执行有依赖的改动。

## 当前源码定位（以最新 main 复核）
- `apps/miniprogram/services/sample-photo.js`
- `apps/miniprogram/services/server-api.ts`
- `apps/server/src/upload.module.ts`
- `cloudfunctions/sencheWarehouse/storage`
- `docs/demo-photo-signed-upload.md`

## 功能与技术需求
- [ ] 使用 wx.cloud.uploadFile/downloadFile/getTempFileURL 与官方服务端存储 SDK；统一逻辑文件资产和 Bucket，避免自造上传协议。
- [ ] 复用或建立文件资产记录：fileID/object key、owner、关联对象、类型、大小、状态；不持久化临时 URL。
- [ ] 根据 Stage 00 验证结果配置最小权限 Bucket，映射平台身份和 ERP 准入，限制未绑定、停用、跨对象读取/上传/删除。
- [ ] 若原生直传无法保证权限，采用官方支持的受控上传/下载机制，不开放公共读写；明确临时链接有效期及撤权窗口。
- [ ] 校验文件类型、大小、归属、上传完成状态；处理失败、孤儿文件、清理和审计；使用隔离对象测试。

## 非目标
不增加独立文件服务；不假设平台存储策略天然等同 ERP RBAC。

## 验收标准
- [ ] 双端读取同一资产，真机原生上传下载成功；直接 SDK 请求也不能绕过权限。
- [ ] 未绑定、停用、跨对象用户被拒绝；临时 URL 生命周期与撤权边界有证据。
- [ ] 失败上传不会生成可见业务脏数据；无无期限公开链接。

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
