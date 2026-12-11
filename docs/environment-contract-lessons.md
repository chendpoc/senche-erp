# 工程经验：环境变量与云端凭据契约

本次手机号验证与工作区排障耗时过长，主要原因不是某个 API 特别复杂，而是**配置来源不唯一、凭据边界不清、静默回退掩盖错误**。记录如下，后续实现与评审必须遵守。

## 根因

1. **同一工作区出现两个来源**  
   CloudRun 和 PostgreSQL 使用显式配置的 `65bfcd63b4754c74`，云函数却自行派生出 `81d18c375928bee1`。登录因此成功，业务 RPC 才返回 `TARGET`。工作区 ID 不应由运行时重新计算。

2. **不同凭据被混用**  
   CloudBase `CLOUDBASE_APIKEY`、业务 `CLOUDBASE_API_KEY`、腾讯云 CAM SecretId／SecretKey、微信 AppSecret、桥接与业务 HMAC 密钥用途不同，不能互相替代。能看到云环境不代表能调用微信 OpenAPI。

3. **静默回退把配置错误推迟到运行时**  
   派生 workspace、自定义 SecretId／SecretKey 回退让错误配置可以启动，直到真机请求才失败。production 缺配置应当在启动或发布阶段直接失败。

4. **临时凭据被错误地设为必需**  
   `TENCENTCLOUD_SESSIONTOKEN` 只能用于临时凭据，不能作为所有部署的必填项。永久 SecretId／SecretKey 应允许单独使用。

5. **测试与真实云端能力被混为一谈**  
   单元测试和 CI 使用 mock，只能证明代码逻辑，不能证明云端凭据、权限、地域或真实微信接口可用。

6. **笼统错误码与不可靠模式日志误导排查**  
   `PHONE_AUTH` 只是外层映射。必须查看具体阶段和脱敏错误详情；仅凭环境变量存在推断出的 `credentialMode`，不一定等于 SDK 实际生效的凭据。

## 强制约束

- **一个标识只有一个权威来源**：production 必须显式配置 `SENCHE_WORKSPACE_ID`，函数、CloudRun、数据库和发布清单保持一致；缺失或格式错误立即失败，禁止运行时派生回退值。
- **凭据按用途命名和使用**：不得用 CloudBase API Key 替代微信 AppSecret，也不得用 CAM 密钥推断微信 OpenAPI 权限。不得让自定义凭据回退覆盖平台已配置的凭据。
- **永久与临时凭据分开**：`TENCENTCLOUD_SESSIONTOKEN` 仅在临时凭据场景配置。
- **平台保留变量不手动写**：如 `TENCENTCLOUD_REGION`；需要地域时由代码显式传递 `ap-shanghai`。
- **日志分阶段且脱敏**：覆盖初始化、取 token、手机号接口、assertion、CloudRun 和业务 RPC。只记录阶段、状态码、布尔值、长度和耗时，不记录 secret、token、手机号或 code。
- **发布验证分层**：配置回读 → 无业务副作用的凭据探测 → CI → 部署代码回读 → 真机验收。CI 通过不能替代后两项。

## 本次形成的正确实现

- 手机号使用 `stable_token + HTTPS getuserphonenumber`，`force_refresh: false`，实例内缓存、提前刷新和 single-flight。
- production 的 workspace 必须显式提供；Demo 派生和自定义凭据回退不得进入生产执行路径。
- `SENCHE_WX_APP_SECRET` 仅用于微信官方 HTTPS；`CLOUDBASE_APIKEY` 用于 CloudBase V2 数据库和存储；业务 `CLOUDBASE_API_KEY` 用于共享 RPC。
- 文档：`docs/miniprogram-phone-auth.md`、`docs/handoffs/2026-12-11-phone-auth.md`。
