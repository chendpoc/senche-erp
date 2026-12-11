# 小程序手机号验证：实现方案与环境变量

本文只说明两件事：

1. 手机号验证的两条官方实现方案。
2. 每条方案需要哪些环境变量、在哪里查看和配置。

当前工作区已实现方案二，但尚未部署。方案一仍是线上版本，方案二是候选实现；配置 AppSecret 是方案二的必需项。

## 1. 客户端共同要求

- 使用 `button open-type="getPhoneNumber"`，由用户主动同意。
- 小程序必须为非个人主体并完成认证；成功调用还涉及体验额度或付费资源包。
- 回调中的动态 code 有效期为 5 分钟且只能消费一次。
- 手机号 code 与 `wx.login` 的 code 不能混用，新方式不需要提前调用 `wx.login`。

参考：[手机号快速验证组件](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html)。

## 2. 两种实现方案对比

| 项目 | 方案一：CloudBase 云调用 | 方案二：微信官方 HTTPS |
| --- | --- | --- |
| 服务端调用 | `cloud.openapi.phonenumber.getPhoneNumber({ code })` | AppID + AppSecret 获取 access_token，再调用 `getuserphonenumber` |
| 必需声明 | 云函数 `config.json` 声明 `permissions.openapi` | 无 |
| 微信 AppSecret | 不需要 | 需要 |
| CloudBase `CLOUDBASE_APIKEY` | V2 数据库、存储需要；不能据此证明微信 OpenAPI 可用 | 不使用 |
| 腾讯云 SecretId／SecretKey | 不作为默认方案要求 | 不需要 |
| `request` 合法域名 | 不需要 | 不需要，微信接口由服务端访问 |
| 当前状态 | 线上失败版本 | 候选实现，未部署 |

两条方案都在服务端完成，不要求小程序直接请求微信接口，也不要求新增独立公网 IP。

## 3. 方案一：CloudBase 云调用（线上失败版本）

### 调用链

```text
button code
→ sencheWarehouse / auth.exchange
→ cloud.openapi.phonenumber.getPhoneNumber({ code })
→ 桥接 assertion
→ CloudRun /api/auth/wechat
→ senche_mp_bridge_v1
→ PostgreSQL 白名单、成员绑定和会话
```

实测结果为 `-501001 INVALID_ACCESS_TOKEN`，`SENCHE_TENCENTCLOUD_SECRETID/SECRETKEY`、`CLOUDBASE_APIKEY` 与
本机登录态签发的临时凭据都不能让这条路线通过。换凭据不能解决问题，不要再回到这条路线。

### 云函数权限声明

`cloudfunctions/sencheWarehouse/config.json` 仍保留 `permissions.openapi` 声明；它对方案二没有作用，
在确认没有其他云调用依赖后可以移除。

### 初始化示例

```js
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, region: 'ap-shanghai' });

const result = await cloud.openapi.phonenumber.getPhoneNumber({ code });
```

CloudBase V2 使用 `@cloudbase/node-sdk` 4.x，并通过函数的“API Key 设置”自动注入 `CLOUDBASE_APIKEY`。该变量在官方文档中明确用于**本环境数据库和存储**，不能据此推断微信 OpenAPI 一定可用。参考：[CloudBase V2 文档](https://docs.cloudbase.net/cloud-function/v2)。

## 4. 方案二：微信官方 HTTPS（候选实现，未部署）

### 调用链

```text
button code
→ sencheWarehouse / auth.exchange
→ postgres/wechat-phone.ts
   POST https://api.weixin.qq.com/cgi-bin/stable_token   （AppID + SENCHE_WX_APP_SECRET）
   POST https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=…   （只提交 code）
→ 桥接 assertion
→ CloudRun /api/auth/wechat
→ senche_mp_bridge_v1
→ PostgreSQL 白名单、成员绑定和会话
```

参考：[获取稳定版接口调用凭据](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html)、[手机号服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html)。

### 实现要点

`cloudfunctions/sencheWarehouse/postgres/wechat-phone.ts`：

- 凭据走 `stable_token` 普通模式（`force_refresh: false`）：有效期内重复调用不会轮换 token，适合多实例 Serverless。
  强制刷新每天限 20 次且需间隔 30 秒，业务路径不使用。
- access_token 按 `expires_in` 在实例内缓存并提前 5 分钟刷新（有效期短于 10 分钟时按半衰期刷新）；
  并发授权共用同一次取凭据请求，不会每次授权都重新取 token。
- 提交给 `getuserphonenumber` 的请求体只有 `code`；响应必须带 `phone_info.countryCode`、`purePhoneNumber`，
  且 `phone_info.watermark.appid` 必须等于当前小程序 AppID。
- code 只能消费一次。只有 `40001`／`42001` 这类「凭据被拒、code 未被消费」的错误才换新凭据再提交一次；
  网络超时、HTTP 错误、响应无法解析等结果不明的失败一律不重试，由用户重新授权取得新 code。
- AppSecret 只保存在服务端环境变量中，不下发小程序、不写入 Git、不记录日志。
- 日志只有阶段、微信错误码、布尔值、长度与耗时（`wechat.phone.*`），不含 secret、token、手机号或授权 code。

### 错误分类

`auth-exchange.ts` 按 `wechatPhoneFailureCode` 把失败映射成三种结果，用户看到的下一步不同：

| 结果码 | 触发条件 | 含义 |
| --- | --- | --- |
| `AUTH_SETUP` | 未配置 AppSecret；取凭据返回 `40002`／`40013`／`40125`／`40164`／`41002`／`41004` | 部署配置问题，需要管理员处理 |
| `UNAVAILABLE` | 取凭据阶段的系统错误与限流；网络失败、HTTP 错误 | 暂时不可用，可以稍后重试 |
| `PHONE_AUTH` | 手机号接口错误（含 `40029` code 无效、`45009` 额度用尽）、响应字段或水印不符 | 需要用户重新授权 |

若取凭据返回 `40164`（IP 不在白名单），说明微信侧开启了接口 IP 白名单，而 CloudBase V2 没有固定出口 IP，
需改由具备固定出口的服务（如云托管）调用。

### 环境变量

```text
SENCHE_WX_APP_SECRET=<当前小程序的 AppSecret>
```

缺少该变量时手机号授权直接返回 `AUTH_SETUP`，不会发起任何微信请求。

## 5. `sencheWarehouse` 环境变量

配置位置：CloudBase 控制台 → `combined-pony-d8g6eu28363d20b29` → 云函数 → `sencheWarehouse` → 函数配置 → 环境变量。

| 变量 | 用途 | 配置要求 |
| --- | --- | --- |
| `SENCHE_CLOUDRUN_ORIGIN` | 云函数访问 CloudRun 的 HTTPS origin | 与 CloudRun 公网 origin 一致 |
| `SENCHE_WX_BRIDGE_SIGNING_KEY` | 签发桥接 assertion | 至少 32 字节；与 CloudRun 的 `WX_BRIDGE_SIGNING_KEY` 相同 |
| `SENCHE_PHONE_BINDING_SECRET` | 手机号 HMAC、白名单和绑定 | 至少 32 字节；与 CloudRun 一致，不是 AppSecret |
| `CLOUDBASE_API_KEY` | 业务 PostgreSQL 共享 RPC 网关 | 与 `CLOUDBASE_APIKEY` 不同，保留 |
| `CLOUDBASE_APIKEY` | CloudBase V2 数据库、存储 SDK | 由“API Key 设置”自动注入，不手动修改 |
| `CLOUDBASE_APIKEY_ID` | 平台 API Key 元数据 | 不手动修改 |
| `SENCHE_WORKSPACE_ID` | 工作区标识 | `65bfcd63b4754c74` |
| `SENCHE_WX_APP_ID` | 微信小程序 AppID | `wx0d1335302a36aa18` |
| `SENCHE_WAREHOUSE_SIGNING_KEY` | Excel、建档等签名 | 与桥接密钥用途不同 |
| `SENCHE_STORAGE_PREFIX` | 云存储 fileID 前缀 | 按实际存储桶配置 |
| `SENCHE_ATTACHMENT_BUCKET` / `SENCHE_ATTACHMENT_REGION` | 附件 COS 配置 | 按实际桶和地域配置 |
| `SENCHE_WX_APP_SECRET` | 方案二的微信 AppSecret | 当前实现必需；缺失时手机号授权返回 `AUTH_SETUP` |
| `SENCHE_TENCENTCLOUD_SECRETID` / `SENCHE_TENCENTCLOUD_SECRETKEY` | 自定义腾讯云 SDK 凭据 | 不是两条方案的默认要求；对微信 OpenAPI 无效，确认无其他 SDK 依赖后删除 |
| `SENCHE_TENCENTCLOUD_SESSIONTOKEN` | 临时腾讯云会话令牌 | 不配置 |
| `TENCENTCLOUD_REGION` | 平台保留地域变量 | 不手动配置；代码指定 `ap-shanghai` |
| `DATABASE_URL` / `PG_*` | 数据库直连功能 | 不是手机号验证必需项；共享网关核心链路不依赖 |
| `SENCHE_DEMO_DIRECT_UPLOAD` | 图片文件直传开关 | 与手机号验证无关；base64 图片通道不需要 |

## 6. CloudRun 环境变量

配置位置：CloudBase 控制台 → 云托管 → `senche-warehouse-preview` → 服务配置／环境变量。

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

CloudRun 中的 `TENCENTCLOUD_SECRETID`、`TENCENTCLOUD_SECRETKEY`、`TENCENTCLOUD_SESSIONTOKEN` 主要用于 COS 上传签名，不是手机号验证的必需项。它们的轮换应与手机号链路分开处理。

## 7. 凭据来源与查看位置

| 凭据／配置 | 查看或配置位置 |
| --- | --- |
| 小程序 AppID | 微信公众平台 → 开发管理 → 开发设置 |
| 小程序 AppSecret | 微信公众平台 → 开发管理 → 开发设置；不要随意重置，避免影响其他服务 |
| CloudBase `CLOUDBASE_APIKEY` | 云函数 → 函数配置 → 环境变量 → API Key 设置，由平台注入 |
| 业务 `CLOUDBASE_API_KEY` | CloudBase 环境 API Key 管理；与 `CLOUDBASE_APIKEY` 分开识别 |
| 桥接与业务签名密钥 | 部署环境安全保存；函数与 CloudRun 按用途保持一致，不写入仓库 |
| 腾讯云永久 SecretId／SecretKey | 腾讯云 CAM → 用户 → 用户详情 → API 密钥；仅其他腾讯云 SDK／COS 等明确需要时使用 |
| 小程序发布配置 | 由 `scripts/root-release.ts` 生成，包含 AppID、环境、函数、origin、工作区、SHA 和 transport，不包含密钥 |

任何 secret、access_token、手机号或授权 code 都不得发送到聊天、写入小程序包、提交 Git 或记录到日志。
