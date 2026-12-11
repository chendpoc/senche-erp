# 小程序手机号验证：实现方案与环境变量

本文只说明两件事：

1. 手机号验证的两条官方实现方案。
2. 每条方案需要哪些环境变量、在哪里查看和配置。

当前代码使用方案一。方案二是备选实现，配置 AppSecret 不代表已经接线或生效。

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
| 当前状态 | 当前线上实现 | 备选实现，尚未接线 |

两条方案都在服务端完成，不要求小程序直接请求微信接口，也不要求新增独立公网 IP。

## 3. 方案一：CloudBase 云调用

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

### 云函数权限声明

`cloudfunctions/sencheWarehouse/config.json`：

```json
{
  "permissions": {
    "openapi": ["phonenumber.getPhoneNumber"]
  }
}
```

声明必须随部署在云端实际生效，不能只看仓库文件。参考：[微信云调用说明](https://developers.weixin.qq.com/minigame/dev/wxcloud/guide/openapi/openapi.html)。

### 初始化示例

```js
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, region: 'ap-shanghai' });

const result = await cloud.openapi.phonenumber.getPhoneNumber({ code });
```

CloudBase V2 使用 `@cloudbase/node-sdk` 4.x，并通过函数的“API Key 设置”自动注入 `CLOUDBASE_APIKEY`。该变量在官方文档中明确用于**本环境数据库和存储**，不能据此推断微信 OpenAPI 一定可用。参考：[CloudBase V2 文档](https://docs.cloudbase.net/cloud-function/v2)。

## 4. 方案二：微信官方 HTTPS

### 调用链

```text
AppID + SENCHE_WX_APP_SECRET
→ GET https://api.weixin.qq.com/cgi-bin/token
→ 缓存 access_token
→ POST https://api.weixin.qq.com/wxa/business/getuserphonenumber
→ 继续原有桥接与 PostgreSQL 链路
```

参考：[获取接口调用凭据](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getaccesstoken.html)、[手机号服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html)。

### 实现要求

- AppSecret 只保存在服务端环境变量中，不下发小程序、不写入 Git、不记录日志。
- access_token 必须在服务端缓存，并在过期前刷新，不能每次授权都重新获取。
- 手机号 code 只能消费一次，失败重试必须使用客户端重新授权获得的新 code。
- 校验 `phone_info.countryCode`、`purePhoneNumber` 和水印 AppID。
- 获取 access_token、解析响应和调用手机号接口的错误必须分别记录脱敏错误码，不得记录 secret、token、手机号或授权 code。

### 环境变量

```text
SENCHE_WX_APP_SECRET=<当前小程序的 AppSecret>
```

当前该变量已配置，但代码尚未使用方案二。实施时需要修改 `getPhoneNumber` 的服务端实现、补充测试并重新部署，不能只修改环境变量。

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
| `SENCHE_WX_APP_SECRET` | 方案二的微信 AppSecret | 仅方案二需要；当前尚未接线 |
| `SENCHE_TENCENTCLOUD_SECRETID` / `SENCHE_TENCENTCLOUD_SECRETKEY` | 自定义腾讯云 SDK 凭据 | 不是两条方案的默认要求；当前探测对微信 OpenAPI 无效，方案二接线后删除 |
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
