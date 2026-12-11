# 小程序双链路说明

小程序当前同时存在两条到同一份数据的调用链路。两条链路打同一个 PostgreSQL 工作区，走同一套业务规则（`stage_material_v1` / `senche_mp_*` RPC），区别只在**传输方式**。

## 为什么有两条

云托管服务的默认公网域名（`*.sh.run.tcloudbase.com`）属于平台自有域名，无法登记为小程序的 `request` 合法域名，原因：

1. 该域名未完成 ICP 备案，微信后台的备案校验不通过。
2. 默认域名定位为接口测试用途，2025-10-09 后创建的环境还会对导航请求插入中间页、对非导航请求追加 `Content-Disposition: attachment`。
3. 绑定自定义域名同样要求域名已完成 ICP 备案。

`wx.request` 需要域名进入合法域名白名单；`wx.cloud.callFunction` 与 `wx.cloud.uploadFile` 走微信内部通道，不受该白名单约束。双链路因此形成。

## 链路一：云托管 HTTP（原链路）

| 项 | 说明 |
| --- | --- |
| 传输 | `wx.request` → `apiOrigin`（云托管 HTTPS origin） |
| 域名要求 | 必须已完成 ICP 备案并登记为小程序 request 合法域名 |
| 鉴权 | `Authorization: Bearer <access_token>` |
| 响应 | `{ ok, data }` |
| 适用范围 | 全量接口 |
| 当前状态 | 域名未备案，真机不可用 |

配置位置：`apps/miniprogram/config/generated/cloud-release.js` 的 `apiOrigin`。

## 链路二：云函数 action（备选链路）

| 项 | 说明 |
| --- | --- |
| 传输 | `wx.cloud.callFunction({ name, data: { action, args, access_token } })` |
| 域名要求 | 无 |
| 鉴权 | `access_token` 放在 event 里，由云函数换取 principal |
| 响应 | `{ ok, data }`（与链路一相同，共用 `parseApiResponse`） |
| 适用范围 | 小程序 `call()` 使用的业务读写；Excel 文件下载仍走 HTTP |
| 当前状态 | 业务 action 可用；手机号云调用凭据链接受阻，见下文 |

配置位置：`apps/miniprogram/config/cloudbase.js` 的 `functionName` / `envId`。

### 传输层开关

链路二不是运行时自动探测的。发布配置 `apps/miniprogram/config/generated/cloud-release.js` 用 `transport` 字段在**构建期**选定唯一链路：

| `transport` | 行为 |
| --- | --- |
| 缺省或 `"http"` | 全部请求走 `wx.request`（链路一），行为与引入双链路之前完全一致 |
| `"cloud"` | 会话建立与业务请求走 `wx.cloud.callFunction`（链路二） |

未识别的值一律按 `"http"` 处理，发布配置校验（`validDemo` / `validProduction`）会在 `transport` 非法时拒绝该配置，退回 `mode: 'unprepared'`。这样拼写错误不会把流量静默切到云函数通道。

### 链路二已接通的 action

| 类别 | action | 实现 |
| --- | --- | --- |
| 会话 | `auth.exchange` / `auth.exchangeRefresh` | `postgres/auth-exchange.ts` 代为换取 access token 与刷新 |
| 身份 | `auth.mpSession` / `loginPhone` / `auth.mpBindPhone` / `joinStatus` | `postgres/bridge-client.ts` 转发至云托管换会话 |
| 读 | `getSnapshot` / `getSample` | `postgres/shared-warehouse-read.ts` → `senche_mp_read_v1` |
| 建档前置 | `reviewCreate` / `getCreateRequestResult` | 同上 → `senche_mp_preflight_v1` |
| 建档 | 创建类 action | `postgres/shared-create.ts` → `senche_mp_create_v1` |
| 业务读写 | `samples.*` / `inbound.*` / `master.*` / `qrcode.resolve` / `audit.list` / `operations.result` | `server-api.ts` 映射 REST 路由，`postgres/shared-mini-stage.ts` 校验身份后调用 `senche_material_v1`；RBAC 仍由 `postgres/stage.ts` 处理 |
| 成员管理 | `rbac.users.list` / `rbac.users.create` / `rbac.users.update` | `postgres/stage.ts` 复用 RBAC 分发与写幂等；仍受 `client_scope` 限制，默认权限为 web |
| 网页登录码 | `issueWebLogin` | 复用原有身份 action |
| 旧业务 action | 其余既有业务写 | 云函数直连 PostgreSQL（`postgres/bff.ts`） |
| 图片 | `uploadImage`（base64，≤512 KiB） | `actions/uploads.ts` |
| 图片 | `reserveSamplePhoto` / `finalizeSamplePhoto`（文件直传） | `actions/uploads.ts` + `storage/photo.ts` |

`auth.exchange` 与 `auth.exchangeRefresh` 只做传输，不做授权判定：云函数用桥接签名密钥签发 assertion（`auth.exchange`）或透传 refresh token（`auth.exchangeRefresh`），把结果取回后原样交给客户端。客户端无法通过该 action 指定 openid、工作区或权限——这些都由云函数从微信上下文重建。

该 action 的桥接路由**不依赖** `demoRelease`，基本要求是 `SENCHE_CLOUDRUN_ORIGIN` 与桥接签名密钥已配置；缺少任一项时返回 `AUTH_SETUP`。请求携带手机号 code 时，还必须具备下文所述的一种有效手机号服务端凭据链路。

手机号验证的两条官方实现方案与环境变量边界，独立记录在[小程序手机号验证：实现方案与环境变量](miniprogram-phone-auth.md)。当前线上使用 CloudBase 云调用，AppSecret HTTPS 方案尚未接线。

## 图片上传：文件直传优先

图片有两条实现，优先使用文件直传。

| 项 | 文件直传 | base64 |
| --- | --- | --- |
| 传输 | `wx.cloud.uploadFile` 直传 CloudBase 存储 | `wx.request` PUT 到 COS 预签名 URL |
| 域名要求 | 无 | COS 域名需在白名单 |
| 大小上限 | `MAX_PHOTO_BYTES`（5,000,000） | 512 KiB |
| 安全模型 | HMAC 签名 + 内容寻址 + 魔数校验 | 仅 token |
| 开关 | 云函数环境变量 `SENCHE_DEMO_DIRECT_UPLOAD=1` | 默认 |

文件直传分三段：

1. `reserveSamplePhoto` 签发 15 分钟有效的暂存 `cloudPath`（HMAC 签名，绑定 sampleId + requestId）。
2. 小程序 `wx.cloud.uploadFile` 上传到该路径。
3. `finalizeSamplePhoto` 下载刚上传的对象，校验签名、大小、真实图片格式，再以内容寻址路径归档。样品记录只保存归档后的 `fileID`。

`finalize` 会下载并重传一次，代价是双倍流量与云函数执行时长；换来的是服务端对真实字节的校验，客户端无法伪造他人的图片引用。

## 两条链路的语义一致性

- 业务规则只有一份：PostgreSQL 函数。
- 权限、工作区隔离、盲审投影由服务端决定，不因链路不同而放宽。
- 错误码、状态、`{ ok, data }` 响应结构跨链路一致。

链路二的旧 `getSnapshot` / `getSample` 读路径会经过 `materializeMpSnapshot` 投影；`call()` 映射的业务读写在两条链路上都进入 `stage_material_v1`。两者服务于同一套约束，改动任一侧时须同步核对另一侧。

`call()` 在云通道下只接受显式登记的路由和方法。GET 查询中的分页、数量限制和价格会转成数值，路径参数会解码，写操作会把路径 `id` 合并进 input，并将 `X-Idempotency-Key` 对应的值作为第二个 action 参数传给云函数。未知路由返回 `ACTION_UNKNOWN`，不会静默回退 HTTP。

Excel 台账仍通过 `wx.downloadFile` 获取，不在本次云函数业务映射范围内；未备案域名下该能力仍不可用。

## 迁移方向

链路二是当前阶段的备选通路，不是终态。域名完成 ICP 备案后，把 `apiOrigin` 指向已备案域名，链路一恢复全量可用，链路二可逐步收缩。
