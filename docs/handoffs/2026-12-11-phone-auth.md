# 交接：小程序手机号验证阻塞与下一步（2026-12-11）

时间：2026-12-11 16:00（Asia/Shanghai）  
仓库：`/Users/chenjiayu/WeChatProjects/senche-erp`  
当前提交：`be91616 Add phone auth implementation and configuration guide`  
发布分支：`main`、`release/1.0.1` 均指向同一提交。  
发布检查：`be91616` 的 Business regression、Repository quality 均已通过。

## 一句话现状

小程序云函数业务桥接已经部署到正式环境，但**手机号授权仍失败**。当前证据把故障限定在 `cloud.openapi.phonenumber.getPhoneNumber` 的凭据／access token 阶段；不是域名、独立公网 IP、云环境不存在、按钮未发请求或数据库白名单错误。

用户已明确要求：**不使用隔离 Demo，直接验证 `combined-pony` 中的正式函数和正式数据。**

## 当前线上目标

| 项 | 当前值 |
| --- | --- |
| 小程序 AppID | `wx0d1335302a36aa18` |
| CloudBase 环境 | `combined-pony-d8g6eu28363d20b29` |
| 业务云函数 | `sencheWarehouse` |
| 云函数运行时 | Nodejs24.11 / CloudBase V2 |
| 部署 SDK | `wx-server-sdk 5.0.1-beta.1`，部署包中的 `@cloudbase/node-sdk 4.2.0` |
| CloudRun | `senche-warehouse-preview` |
| CloudRun origin | `https://senche-warehouse-preview-362204-5-1258390258.sh.run.tcloudbase.com` |
| 工作区 | `65bfcd63b4754c74` |
| 小程序传输 | `transport: "cloud"` |

`authBridge` 与业务函数也统一使用 `combined-pony`，但当前云通道不调用独立 `authBridge` 函数，而是由 `sencheWarehouse` 内的 `auth.exchange` 处理。

## 当前调用链与故障边界

```text
button open-type="getPhoneNumber"
→ wx.cloud.callFunction({ name: "sencheWarehouse", data: { action: "auth.exchange", args: [{ code }] } })
→ auth-exchange.ts / exchangeSession
→ cloud.openapi.phonenumber.getPhoneNumber({ code })
→ 生成桥接 assertion
→ CloudRun /api/auth/wechat
→ senche_mp_bridge_v1
→ PostgreSQL 白名单、成员绑定和会话
```

最新线上日志显示：

```text
auth.exchange.phone.start {"credentialMode":"cloudbase-apikey","codeLength":64}
auth.exchange.phone.error {
  "code":"-501001",
  "message":"JsonWebTokenError ... Unable to find a signing key that matches ... INVALID_ACCESS_TOKEN"
}
```

另有不带手机号 code 的后续请求已经到达 CloudRun，并返回：

```text
auth.exchange.upstream.response {
  "path":"/api/auth/wechat",
  "status":401,
  "ok":false,
  "code":"PHONE_REQUIRED"
}
```

因此：

- 授权请求确实到达了 `sencheWarehouse`；普通 HTTP Network 没有请求是正常现象，因为使用的是 `wx.cloud.callFunction`。
- 失败发生在手机号 OpenAPI，尚未进入数据库准入校验。
- 桥接 assertion、CloudRun 和后续业务链路至少能够响应，不应再推倒重写。
- `PHONE_AUTH` 只是 `auth-exchange.ts` 对手机号异常的外层映射，不是根因。

## 已完成并部署的有效工作

1. **正式环境统一**
   - production 业务与 authBridge 均统一为 `combined-pony`。
   - `sencheWarehouse` 已部署，代码回读比对一致。

2. **业务共享网关**
   - 新增 `postgres/shared-mini-stage.ts`。
   - 样品、入库、货位、审计等核心 action 经 `senche_stage_auth_v1` 校验身份后调用 `senche_material_v1`，避免为核心业务另配数据库直连。
   - base64 图片上传复用授权快照路径。

3. **诊断日志**
   - 已部署 `9f5ccc8 Instrument phone exchange end to end`。
   - 日志覆盖 `cloud.init.ready`、`auth.exchange.start`、`phone.start`、`phone.response`／`phone.error`、`assertion.ready`、`upstream.start`、`upstream.response` 等阶段。
   - 日志只包含状态、布尔值、长度、耗时和脱敏错误，不包含手机号、授权 code、token 或密钥。

4. **配置专题文档**
   - `docs/miniprogram-phone-auth.md` 已写明两种官方实现方案与环境变量。
   - `docs/miniprogram-cloud-bridge.md` 已链接到该专题文档。

## 已尝试但不应继续重复的方向

| 尝试 | 实测结果 | 结论 |
| --- | --- | --- |
| 只配置 `SENCHE_CLOUDRUN_ORIGIN` 和桥接签名密钥 | 后续请求能到 CloudRun | 这部分正常，不是当前根因 |
| 在 `cloud.init()` 指定 `ap-shanghai` | 初始化成功，但 SDK 仍会打印缺少系统地域变量的提示 | 该提示本身不是完整失败原因；`TENCENTCLOUD_REGION` 是保留变量，不能手动写 |
| 复用 CloudRun 的临时腾讯云凭据 | `tmp secret key expire` | 原临时凭据已过期，不要再复制 |
| 使用本机登录态新签的临时凭据 | `invalid wx openapi access_token` | 不适用于当前微信 OpenAPI |
| 开启 CloudBase V2 API Key 设置 | `CLOUDBASE_APIKEY` 已注入，但手机号调用出现 JWT 签名密钥无法匹配 | V2 文档只明确将它用于本环境数据库和存储，不能据此证明微信 OpenAPI 可用 |
| 配置腾讯云永久 SecretId／SecretKey | 能登录并看到目标环境，但手机号探测仍为 `invalid wx openapi access_token` | 能看到环境不等于具备可用的微信 OpenAPI 凭据，不再继续盲目换 key |
| 改域名、匿名登录、清缓存、改环境 ID | 与日志不符 | 不要按 `-501000 env not exists` 的文章处理，本问题是 `-501001 INVALID_ACCESS_TOKEN` |

## 当前环境变量状态

只记录名称和用途，不记录值。

### 已存在且应保留

- `SENCHE_CLOUDRUN_ORIGIN`：函数访问 CloudRun。
- `SENCHE_WX_BRIDGE_SIGNING_KEY`：函数桥接签名；与 CloudRun 的 `WX_BRIDGE_SIGNING_KEY` 相同。
- `SENCHE_PHONE_BINDING_SECRET`：手机号 HMAC、白名单和绑定；与 CloudRun 一致。
- `SENCHE_WAREHOUSE_SIGNING_KEY`：Excel、建档等签名。
- `SENCHE_WORKSPACE_ID`、`SENCHE_WX_APP_ID`：工作区和小程序身份。
- `SENCHE_STORAGE_PREFIX`、`SENCHE_ATTACHMENT_BUCKET`、`SENCHE_ATTACHMENT_REGION`：存储与附件。
- `CLOUDBASE_API_KEY`：业务 PostgreSQL 共享 RPC 网关，和 `CLOUDBASE_APIKEY` 不是同一个变量。
- `CLOUDBASE_APIKEY`、`CLOUDBASE_APIKEY_ID`：CloudBase V2 平台注入的数据库／存储 SDK 配置，不要手动修改。

### 已配置但尚未用于实现

- `SENCHE_WX_APP_SECRET`：用户已在 `sencheWarehouse` 环境变量中配置。
  - 仅用于“AppID + AppSecret → access_token → getuserphonenumber”的微信官方 HTTPS 方案。
  - **当前代码尚未使用该变量，尚未实现这条路线。**

### 当前存在但应在 HTTPS 路线验证后删除

- `SENCHE_TENCENTCLOUD_SECRETID`
- `SENCHE_TENCENTCLOUD_SECRETKEY`

它们对当前微信 OpenAPI 的探测无效。不要让 SDK 继续回退到这组凭据。`SENCHE_TENCENTCLOUD_SESSIONTOKEN` 不需要配置。

### 与手机号验证无直接关系

- `DATABASE_URL` / `PG_*`：只用于数据库直连功能，不是手机号验证必需项。
- `SENCHE_DEMO_DIRECT_UPLOAD`：图片直传开关，base64 图片通道不需要。
- CloudRun 的 `TENCENTCLOUD_SECRETID` / `SECRETKEY` / `SESSIONTOKEN`：主要用于 COS 上传签名，过期轮换应单独处理。

完整变量表见 `docs/miniprogram-phone-auth.md`。

## 下一步：只替换手机号获取实现

采用官方 HTTPS 路线，不再继续更换 CloudBase／腾讯云凭据：

```text
AppID + SENCHE_WX_APP_SECRET
→ GET https://api.weixin.qq.com/cgi-bin/token
→ 服务端缓存 access_token
→ POST https://api.weixin.qq.com/wxa/business/getuserphonenumber
→ 继续原有 assertion → CloudRun → PostgreSQL 链路
```

### 实现要求

1. 在 `sencheWarehouse` 增加独立的微信手机号服务端模块：
   - 使用当前 AppID 和 `SENCHE_WX_APP_SECRET` 获取 access_token。
   - 按 `expires_in` 缓存并提前刷新，不能每次授权都重新取 token。
   - 调用 `getuserphonenumber` 时只提交手机号 code。
   - 校验 `countryCode`、`purePhoneNumber` 和水印 AppID。
   - 区分获取 token、解析响应、手机号接口和业务准入错误。
   - 日志只记录脱敏错误码和阶段，不记录 secret、token、手机号或 code。

2. 将 `index.js` 中 `auth.exchange` 使用的 `getPhoneNumber` 从 `cloud.openapi` 切换到该模块；其他 CloudBase 数据库、存储和业务 action 不改。

3. 测试必须覆盖：
   - token 缓存和过期刷新。
   - AppID／AppSecret 错误、无效 code、微信系统错误、响应缺字段。
   - 水印 AppID 不匹配。
   - 日志不泄露 secret、token、手机号和授权 code。

4. 验证后删除 `SENCHE_TENCENTCLOUD_SECRETID/SECRETKEY`，保留 `CLOUDBASE_APIKEY` 和业务 `CLOUDBASE_API_KEY`。

参考：

- [获取接口调用凭据](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getaccesstoken.html)
- [手机号服务端接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html)

## 发布与部署注意事项

### Git 与 CI

- 当前 `main` 与 `release/1.0.1` 都是 `be91616`。
- 后续代码修改需要重新提交、推送同一 main 和 release 分支，并等待同 SHA 的 Business regression、Repository quality 通过。
- `Demo function sync` 当前因 GitHub 中的腾讯云 SecretId 不存在而失败；这是独立问题，不要误判为 release 检查失败。

### 本地发布清单

最近用于预览的 production 清单是 `9f5ccc8`，后续文档提交已使其失效。实现新代码后必须重新：

```sh
export PATH="$HOME/.nvm/versions/node/v24.18.0/bin:$HOME/Library/pnpm:$PATH"
export SENCHE_MP_TRANSPORT=cloud
export SENCHE_PUBLIC_ORIGIN="https://senche-warehouse-preview-362204-5-1258390258.sh.run.tcloudbase.com"
node --experimental-strip-types scripts/root-release.ts prepare production "$(git rev-parse HEAD)"
node --experimental-strip-types scripts/root-release.ts verify production
```

工作区有一个用户原有的未跟踪 `Dockerfile`，不要提交或删除。`root-release` 要求干净提交树时，可临时移到 `.multica/kimi-release-backup/Dockerfile`，完成后恢复。

### 函数部署

默认 COS 上传曾返回 403，使用 ZIP 直传：

```sh
tcb --env-id combined-pony-d8g6eu28363d20b29 fn code update sencheWarehouse \
  --dir build/tracking-function --deployMode zip --json
```

等待函数进入 Active 后，再下载 `$LATEST` 代码比对关键文件。不要在更新中立即把“暂时无法下载”误判为代码更新失败。

不要使用当前 CLI 的 `config update fn` 写环境变量：差异比较曾把现有变量误判为大小写不同的新增项。需要更新变量时，使用完整保留原变量的 `tcb api tcb UpdateFunctionConfiguration --api-version 2018-06-08` 请求，并且不要在输出中打印变量值。平台保留的 `TENCENTCLOUD_*` 变量不能通过该接口修改。

## 验收状态与剩余步骤

**手机号登录尚未通过，不能声称真机验收完成。**

修复并部署后：

1. 重新 prepare / verify production 并生成预览二维码。
2. 用户重新授权手机号，检查 `phone.response`、`assertion.ready`、`upstream.response`。
3. 登录成功后继续：查询样品列表 → 新建带图样品 `SENCHE-QA-20261211-01` → 退出重进读回 → 修改名称或备注并保存。
4. 这些是正式数据写入，不使用 Demo 隔离。
5. 若仍失败，直接读取最新结构化日志，不再无依据更换凭据类型。

日志查询示例：

```sh
tcb --env-id combined-pony-d8g6eu28363d20b29 logs search \
  --query 'function_name:"sencheWarehouse"' --timeRange 10m --limit 100 --sort desc --json
```

过滤 `auth.exchange.*` 与 `cloud.init.*`，并按时间排列后再判断失败阶段。

## 安全约束

- 不把 AppSecret、SecretKey、access_token、手机号、授权 code、OpenID 或完整请求体写入文档、聊天、Git 或日志。
- 用户之前展示过的授权 code 不得复述或继续使用；code 只有 5 分钟有效期且只能消费一次。
- 不修改白名单、成员绑定或正式业务记录来“绕过”手机号验证。
