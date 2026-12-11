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

## 手机号验证：官方链路与配置基线（2026-12-11）

本节是手机号验证排障和配置的统一依据。不要混用 CloudBase API Key、腾讯云 API 密钥与微信 AppSecret。

### 客户端硬性要求

- 使用 `button open-type="getPhoneNumber"`，由用户主动同意。
- 小程序必须为非个人主体并完成认证；成功调用还涉及体验额度或付费资源包。
- 回调中的动态 code 有效期为 5 分钟且只能消费一次，与 `wx.login` 的 code 不能混用。
- 新方式不需要提前调用 `wx.login`。

参考：[手机号快速验证组件](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html)。

### 路线 A：CloudBase 云调用（当前线上实现）

```text
button code
→ sencheWarehouse / auth.exchange
→ cloud.openapi.phonenumber.getPhoneNumber({ code })
→ 桥接 assertion
→ CloudRun /api/auth/wechat
→ senche_mp_bridge_v1
→ PostgreSQL 白名单、成员绑定和会话
```

云函数必须在 `config.json` 声明并实际下发权限：

```json
{
  "permissions": {
    "openapi": ["phonenumber.getPhoneNumber"]
  }
}
```

仓库中的 `cloudfunctions/sencheWarehouse/config.json` 已包含该声明，但部署时仍须确认权限在云端实际生效。参考：[微信云调用说明](https://developers.weixin.qq.com/minigame/dev/wxcloud/guide/openapi/openapi.html)。

这条路线不需要微信 AppSecret。CloudBase V2 文档中的 `CLOUDBASE_APIKEY` 明确用于**本环境数据库和存储**，不能仅凭该变量存在就推断微信 OpenAPI 一定可用。参考：[CloudBase V2 文档](https://docs.cloudbase.net/cloud-function/v2)。

2026-12-11 的线上日志在该阶段返回 `-501001 / INVALID_ACCESS_TOKEN`，并包含 JWT 签名密钥无法匹配的信息。后续不带手机号 code 的请求能够到达 CloudRun 并返回 `PHONE_REQUIRED`，因此故障边界在手机号云调用凭据，而不是桥接、数据库或小程序按钮。

### 路线 B：微信官方 HTTPS（拟实施，尚未接线）

```text
AppID + SENCHE_WX_APP_SECRET
→ GET https://api.weixin.qq.com/cgi-bin/token
→ 缓存 access_token
→ POST https://api.weixin.qq.com/wxa/business/getuserphonenumber
→ 继续原有桥接与 PostgreSQL 链路
```

这条路线只需要当前小程序的 AppID 和 AppSecret，不需要 `CLOUDBASE_APIKEY`，也不需要腾讯云 SecretId／SecretKey。参考：[获取接口调用凭据](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getaccesstoken.html)、[手机号服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html)。

`SENCHE_WX_APP_SECRET` 已在 CloudBase 函数环境变量中配置，但**当前代码尚未使用该路线**。实施时必须修改 `getPhoneNumber` 的服务端实现，加入 access_token 缓存、错误处理、测试和部署，不能只修改环境变量。

### 两条路线的共同边界

- 两条路线都在服务端完成，不要求小程序直接 `wx.request` 微信接口。
- 都不要求为手机号验证新增 `request` 合法域名或独立公网 IP。
- AppSecret、SecretKey、access_token、手机号和授权 code 都不得进入小程序包、Git 或日志。

### `sencheWarehouse` 环境变量边界

| 变量 | 用途 | 配置要求与现状 |
| --- | --- | --- |
| `SENCHE_CLOUDRUN_ORIGIN` | 云函数访问 CloudRun 的 HTTPS origin | 已配置，保留 |
| `SENCHE_WX_BRIDGE_SIGNING_KEY` | 签发桥接 assertion，至少 32 字节 | 已配置；必须与 CloudRun 的 `WX_BRIDGE_SIGNING_KEY` 相同 |
| `SENCHE_PHONE_BINDING_SECRET` | 手机号 HMAC、白名单和绑定，至少 32 字节 | 已配置；必须与 CloudRun 一致，不是 AppSecret |
| `CLOUDBASE_API_KEY` | 业务 PostgreSQL 共享 RPC 网关 | 已配置；与 `CLOUDBASE_APIKEY` 不同 |
| `CLOUDBASE_APIKEY` | CloudBase V2 数据库、存储 SDK | 平台注入，不要手动修改 |
| `CLOUDBASE_APIKEY_ID` | 平台 API Key 元数据 | 不要手动修改 |
| `SENCHE_WORKSPACE_ID` | 工作区标识 | `65bfcd63b4754c74` |
| `SENCHE_WX_APP_ID` | 微信小程序 AppID | `wx0d1335302a36aa18` |
| `SENCHE_WAREHOUSE_SIGNING_KEY` | Excel、建档等签名 | 已配置，与桥接密钥用途不同 |
| `SENCHE_STORAGE_PREFIX` | 云存储 fileID 前缀 | 已配置 |
| `SENCHE_ATTACHMENT_BUCKET` / `SENCHE_ATTACHMENT_REGION` | 附件 COS 配置 | 已配置 |
| `SENCHE_WX_APP_SECRET` | 仅用于路线 B 的微信官方 HTTPS 调用 | 已配置，当前尚未接线 |
| `SENCHE_TENCENTCLOUD_SECRETID` / `SENCHE_TENCENTCLOUD_SECRETKEY` | 自定义腾讯云 SDK 凭据 | 当前探测对微信 OpenAPI 无效；路线 B 接线后删除 |
| `SENCHE_TENCENTCLOUD_SESSIONTOKEN` | 临时腾讯云会话令牌 | 不配置 |
| `TENCENTCLOUD_REGION` | 平台保留地域变量 | 不手动配置；代码显式指定 `ap-shanghai` |
| `DATABASE_URL` / `PG_*` | 数据库直连功能 | 不是手机号验证必需项；共享网关核心链路不依赖 |
| `SENCHE_DEMO_DIRECT_UPLOAD` | 图片文件直传开关 | 可选；base64 图片通道不需要 |

### CloudRun 环境变量边界

| 变量 | 用途 |
| --- | --- |
| `SENCHE_PUBLIC_ORIGIN` | 与函数的 `SENCHE_CLOUDRUN_ORIGIN` 相同 |
| `SENCHE_WORKSPACE_ID` | 与函数工作区一致 |
| `WX_APP_ID` | 与小程序 AppID 一致 |
| `WX_BRIDGE_SIGNING_KEY` | 与函数的 `SENCHE_WX_BRIDGE_SIGNING_KEY` 相同 |
| `SENCHE_PHONE_BINDING_SECRET` | 与函数一致 |
| `CLOUDBASE_API_KEY` | 业务共享 RPC 凭据 |
| `SENCHE_WAREHOUSE_SIGNING_KEY` | 按现有部署保持一致 |
| `SENCHE_ATTACHMENT_BUCKET` / `SENCHE_ATTACHMENT_REGION` | 附件 COS 配置 |
| `PORT` / `NODE_ENV` / `CLOUDBASE_ENV_ID` | `9000` / `production` / `combined-pony-d8g6eu28363d20b29` |
| `REDIS_URL` | 可选的认证缓存 |

CloudRun 中的 `TENCENTCLOUD_SECRETID`、`TENCENTCLOUD_SECRETKEY`、`TENCENTCLOUD_SESSIONTOKEN` 主要用于 COS 上传签名，不是手机号验证的必需项。临时凭据轮换应与手机号链路分开处理。

### 后续实施约束

当前优先实施路线 B，只替换手机号获取实现，保留桥接、数据库、业务读写和预览配置。实施后删除无效的 `SENCHE_TENCENTCLOUD_*` 自定义凭据，避免 SDK 回退到错误的凭据模式。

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
