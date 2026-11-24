# 物流查询适配层（CDPF-26）

**状态：联调未通过。** 已分两批交付：离线适配层（第一批，已合入 `main`，merge commit `6455c29`）与详情页主动查询接线（第二批，草稿 PR，含第三轮复审修订）。两批都用合成数据验证，没有获授权的供应商凭据，也没有可对照的真实运单。未部署、未开通付费能力、未申请或变更任何云资源（额度集合尚未创建）、未调用任何供应商接口。

## 交付范围

| 文件 | 作用 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/tracking/types.ts` | 类型契约。只有类型，没有运行时代码，任何模块都不在运行时引用它 |
| `cloudfunctions/sencheWarehouse/tracking/index.ts` | 汇总导出，由 `index.js` 用受控 `require('./tracking')` 装入后注入 `handler.js` |
| `cloudfunctions/sencheWarehouse/tracking/errors.ts` | 业务错误码与固定中文文案 |
| `cloudfunctions/sencheWarehouse/tracking/carriers.ts` | 承运商名称 → 供应商编码、核验字段要求 |
| `cloudfunctions/sencheWarehouse/tracking/status.ts` | 供应商状态码 → 归一化状态 |
| `cloudfunctions/sencheWarehouse/tracking/events.ts` | 轨迹节点归一化：时区、日历校验、去重、倒序、清洗 |
| `cloudfunctions/sencheWarehouse/tracking/redact.ts` | 单号、手机号、诊断字段脱敏 |
| `cloudfunctions/sencheWarehouse/tracking/config.ts` | 服务端环境变量读取与超时时长限制 |
| `cloudfunctions/sencheWarehouse/tracking/request.ts` | 物流请求层：出站、超时、HTTP 状态检查、JSON 解码、传输错误映射 |
| `cloudfunctions/sencheWarehouse/tracking/query.ts` | 查询编排：运单校验、渠道选择、领域结果组装 |
| `cloudfunctions/sencheWarehouse/tracking/limiter.ts` | 跨实例额度与同票租约的纯函数判定：窗口、冷却、容量、供应商总额度（第二批，第三轮修订） |
| `cloudfunctions/sencheWarehouse/tracking/quota-store.ts` | 独立额度文档的放行流程与本地替身：读快照 → 判定 → revision CAS 提交（第三轮新增） |
| `cloudfunctions/sencheWarehouse/tracking/providers/kuaidi100.ts` | 快递100 适配器：签名、请求体、响应解析 |
| `cloudfunctions/sencheWarehouse/tracking/providers/kdniao.ts` | 快递鸟 8002 适配器：签名、请求体、响应解析 |
| `tools/tsconfig.tracking.json` | 适配层、回归用例与打包脚本的类型检查工程（`noEmit`） |
| `tools/tsconfig.tracking-package.json` | 打包工程：编译成 CommonJS 到 `build/`，不入库 |
| `scripts/build-tracking.mts` | 打包入口：编译、组装临时函数包、用合成夹具冒烟 |
| `tests/tracking-adapter.test.ts` | 20 项离线回归（适配层：契约、签名、状态、轨迹归一化、失败分类） |
| `tests/tracking-quota.test.ts` | 16 项离线回归（额度与租约：窗口、冷却、坏记录容错、容量失败关闭、供应商总额度、独立文档 CAS） |
| `tests/tracking-integration.test.ts` | 19 项离线回归（接线：鉴权、零出站、独立额度文档、同票并发、容量与存储异常、回包前复核、脱敏） |
| `tests/fixtures/tracking/*.json` | 7 份脱敏合成夹具 |

`handler.js`、`index.js`、页面与 `services/` 在第一批未改动；第二批把它们接上（见「详情页主动查询接线」）。`tools/package.json` 只新增 `build:tracking` 脚本并把 `typecheck` 扩到本模块；`.github/workflows/quality.yml` 增加一步打包冒烟，两项都只收紧检查，没有放宽任何规则。

## 为什么是 TypeScript + 编译产物

- 仓库规则：新增自有代码用 TypeScript（CDPF-28）。`tools/quality/legacy-javascript.json` 只按固定提交放行存量路径，新增 `.js` 会被门禁拦下，也不该为一个目录开例外。
- 云函数没有编译步骤，部署入口仍是 CommonJS 的 `cloudfunctions/sencheWarehouse/index.js`。因此源码是 `.ts`，打包时用 `tools/` 里锁定的 `typescript` 编译成 CommonJS 输出到 `build/tracking-function/tracking/`：生成物不入库，`main: index.js` 的部署形状不变。
- 源码本身是 CommonJS 写法（`require` / `module.exports`）加类型标注，与 `components/sample-qr/index.ts`、`tests/*.test.ts` 一致。两个容易踩的点：
  - 跨文件引用必须带 `.ts` 后缀（`require('./errors.ts')`），Node 的类型剥离才不会找 `.js`；
  - 文件里不能出现值级 `import`（连 `node:crypto` 也不行），否则 Node 判定为 ESM，`require` 直接不可用。所以内置模块也写成 `require('node:crypto') as typeof import('node:crypto')`。
- 打包时把相对 `require('…x.ts')` 改写成 `.js`：`tsc` 的 `rewriteRelativeImportExtensions` 只改写 `import`/`export`，不改 `require` 调用，改写后由冒烟用例实际加载产物验证。

## 打包与验证

```sh
npm --prefix tools ci --ignore-scripts
npm --prefix tools run typecheck        # quality + tracking 两个工程
npm --prefix tools run build:tracking   # 编译 + 组装临时函数包 + 冒烟
node --test "tests/**/*.test.{js,ts}"   # 与 CI 的 business-regression 同款入口
```

`build:tracking` 依次做四件事，任何一步失败即非零退出：

1. 删除并重建 `build/tracking-function/`（`.gitignore` 已覆盖 `build/`）；
2. 用 `tools/node_modules` 里锁定的 tsc 按 `tools/tsconfig.tracking-package.json` 编译；
3. 把函数目录现有入口与配置（`index.js`、`handler.js`、`warehouse.js`、`membership.js`、`photo-upload.js`、`config.json`、`package.json`、`demo-release.json`）复制进包，`tracking/` 只放编译产物；
4. 加载**编译产物**（不是源码），用合成夹具和注入的替身传输跑冒烟：命中已签收轨迹、回包不含完整运单号、缺核验字段前置拒绝且零出站；再核对部署包里的 `index.js` 能解析到 `./tracking`，且编译产物里带着额度函数。

2026-11-24 在本机（macOS，Node 24.18.0）实际输出：

```text
built build/tracking-function
compiled modules 13
copied function files 8: config.json, demo-release.json, handler.js, index.js, membership.js, package.json, photo-upload.js, warehouse.js
rewritten require .ts -> .js 6
smoke FOUND delivered 4 events · 无效轨迹 UPSTREAM_ERROR/NO_VALID_TRACE · 前置拒绝零出站 · 部署包可解析 tracking · 额度已接线
```

同日 Windows（Node 24.21.0）在 11 模块的上一版上输出 `compiled modules 11`、`rewritten require .ts -> .js 5`，冒烟结论一致；两批之间的差异只是新增模块与新增的两条冒烟断言。

包的编译目标是 ES2020／CommonJS。**目标云函数的 Node 运行时版本尚未核实**（见「真实联调缺项」第 9 项），本机只用 Node 24 跑过；部署前需在测试环境的实际运行时上重跑一次打包冒烟。部署还需要在函数目录安装 `wx-server-sdk`（依赖已在 `cloudfunctions/sencheWarehouse/package.json` 声明，本次不联网安装）。

## 接口契约

集成后由 `handler.js` 在权限判定通过、解析出服务端包裹之后调用：

```js
const queryTracking = createTrackingService({ config: readTrackingConfig(process.env), http, report });
const result = await queryTracking({ carrier, trackingNo }, { verification });
```

成功回包与方案评审稿一致，只有以下白名单字段：

```text
{
  outcome: 'FOUND' | 'NO_TRACE',
  source: 'provider',
  queriedAt,        // 查询时刻，UTC ISO 8601
  lastEventAt,      // 最近物流更新，+08:00 ISO 8601
  status,           // picked_up | in_transit | out_for_delivery | delivered | exception | returned | unknown
  events: [{ occurredAt, description }],
  requestId
}
```

- `FOUND` 必有至少一条通过校验的轨迹；`NO_TRACE` 只表示供应商明确答复无轨迹或无数据，固定 `events: []`、`status: 'unknown'`、`lastEventAt: null`。
- 供应商给了轨迹但没有任何节点通过时间与文本校验时不算 `NO_TRACE`，按上游数据不可校验抛 `UPSTREAM_ERROR`（`providerCode: NO_VALID_TRACE`）。
- `source` 恒为 `provider`，适配层不产出缓存或样例来源；查询时间与最近更新分开返回，页面分别展示。
- 轨迹描述只保留清洗后的文本，不回传供应商原始字段。

失败统一抛 `TrackingError`，客户端只看到固定文案与 `requestId`；供应商原始原因、返回码只进服务端脱敏诊断。

| 错误码 | 触发条件 | 是否已出站 |
| --- | --- | --- |
| `NO_TRACKING` | 包裹没有可用运单号 | 否 |
| `UNSUPPORTED_CARRIER` | 承运商未映射（含表单「其他快递」） | 否 |
| `VERIFICATION_REQUIRED` | 承运商要求的面单核验字段缺失 | 否 |
| `PROVIDER_NOT_CONFIGURED` | 未启用、供应商未知或凭据不全 | 否 |
| `UPSTREAM_TIMEOUT` | 传输层超时信号或适配层自身超时 | 是，可能已计费，不自动重试 |
| `UPSTREAM_ERROR` | 非 200、非法 JSON、结构不合法、供应商业务失败、轨迹全部不可校验（`NO_VALID_TRACE`） | 是 |
| `RATE_LIMITED` | 同票冷却未到期，或成员窗口内次数已满 | 否 |

失败时客户端只拿到 `code`、固定文案与 `requestId`；限流另带 `retryAfterSeconds`，页面据此提示还要等多久。

## 详情页主动查询接线（第二批）

第一批只交付适配模块，本批把它接到样品详情页。接线原则是：**前置判定全部在落租约之前，拿到租约才出站**。

### 请求链路

```text
按钮「查询物流」
  → services/warehouse-api.js  call('queryTracking', [sampleId])
  → handler.js  TRACKING_QUERY 分支（在仓库文档 CAS 循环内）
  → tracking/query.ts  createTrackingService({ config, http, report })
  → tracking/request.ts  注入的出站传输（index.js 的 sendJson）
```

`handler.js` 在权限判定、解析出服务端样品之后依次做三件事：占额度、出站、回包前复核。

```js
const resolved = trackingTarget(data, identity, sampleId);          // 鉴权 / 可见范围 / 运单 / 票
if (resolved.error) return resolved.error;
const reservation = await tracking.reserveQuota({                    // 独立额度文档的 CAS
  store: quotaStore, ticket, member: userId, now: Date.now(), limits: tracking.readLimits(env),
});
if (!reservation.admitted) return rejectByReservation(reservation);  // RATE_LIMITED / PROVIDER_QUOTA / CAPACITY / LIMITER_UNAVAILABLE
const reply = await runTrackingQuery(config, carrier, trackingNo);   // 一次出站，不自动重试
const rechecked = trackingTarget(JSON.parse((await read()).payload), identity, sampleId);
if (rechecked.error || 票 / 承运商 / 运单变了) return 丢弃回包;       // 已用额度不归还
return reply;
```

`trackingTarget` 是出站前与回包前共用的同一份判定，两次都按各自时刻的最新文档计算。

### 服务端鉴权与可见范围

逐项在出站前判定，被拒一律零出站、零写入，也不占额度：

| 情形 | 回包 | 依据 |
| --- | --- | --- |
| AppID 或 OpenID 不合法 | `IDENTITY` | `handler.js` 已有的入口校验 |
| 微信未加入仓库或成员已停用 | `MEMBERSHIP` | 同一套成员映射 |
| 样品不存在或非管理员查看归档件 | `REJECTED` | 与 `getSample` 共用 `sampleOpen` |
| 非寄样人、非管理员（含待指派包裹） | `REJECTED` | 与详情页「寄样物流」标签共用的 `logisticsVisible` 口径 |
| 样品自己的运单号缺失 | `NO_TRACKING` | — |
| 未启用、供应商未知或缺凭据；或部署包未装入适配层 | `PROVIDER_NOT_CONFIGURED` | `config.ts` 与受控 require |
| 承运商未登记（含「其他快递」） | `UNSUPPORTED_CARRIER` | `carriers.ts` 的映射表 |
| 承运商要求面单核验字段 | `VERIFICATION_REQUIRED` | 同表；页面尚无采集授权与入口 |
| 额度集合未开通（未注入额度存储） | `PROVIDER_NOT_CONFIGURED` | `index.js` 的 `SENCHE_TRACKING_QUOTA_COLLECTION`；缺省不注入，宁可报未开通也不裸奔 |
| 额度存储读/写异常、快照形状不对、CAS 重试耗尽 | `LIMITER_UNAVAILABLE` | `quota-store.ts`；零出站、零写入 |
| 额度条目或额度文档字节到顶 | `CAPACITY` | `limiter.ts` / `quota-store.ts`；不淘汰仍有效的记录 |
| 供应商日/月总额度到顶 | `PROVIDER_QUOTA` | `SENCHE_TRACKING_PROVIDER_DAILY_LIMIT` / `_MONTHLY_LIMIT` |

承运商与核验字段在落租约之前就用适配层的 `resolveCarrier` 判一次：适配层也会拒，但那已经写掉一次租约，用户补齐信息后会被自己的租约挡半小时。映射表仍只有 `carriers.ts` 一份。

### 跨实例限流（独立额度文档）

限流状态不在仓库文档里，而在**独立集合的独立额度文档**中。这是方案评审稿第 3 条的原意（「限流记录放在仅服务端可读写的集合，供应商调用在原仓库文档的提交及冲突重试循环之外执行」）。`tracking/quota-store.ts` 定义契约，`index.js` 用云数据库实现，本机回归与打包冒烟用 `createMemoryQuotaStore()` 替身验证：

```text
read()                  → { revision, quota }   只读这一份小文档
commit(revision, quota) → boolean               同一份文档的 revision CAS
```

一次放行 = 读快照 → `limiter.ts` 纯函数判定 → CAS 提交；提交返回 false 说明另一个实例抢先，重读重判（最多 3 次）。仓储写入完全不受影响：查询既不提交仓库文档，也不推进它的 `revision`。

| 限额 | 值 | 依据 |
| --- | --- | --- |
| 同票冷却（`ticketCooldownMs`） | 30 分钟 | 快递100 公开要求「同一单号查询间隔至少半小时」 |
| 成员窗口（`memberWindowMs` / `memberWindowCount`） | 10 分钟 / 10 次 | 首期设计限额，兜住单账号调用量 |
| 租约/成员条目上限（`maxLeases` / `maxMembers`） | 2000 / 5000 | 只兜住额度文档体积；满了**拒绝新的**，不淘汰仍有效的 |
| 额度文档字节上限（`maxQuotaBytes`） | 256 KiB | 提交前判定，超出即 `CAPACITY` |
| 供应商日/月总额度（`providerDailyLimit` / `providerMonthlyLimit`） | 默认 0（仅计数），按套餐用 `SENCHE_TRACKING_PROVIDER_DAILY_LIMIT` / `SENCHE_TRACKING_PROVIDER_MONTHLY_LIMIT` 打开 | 与租约、成员窗口在同一次 CAS 里递增，跨日/跨月各自归零 |

- **容量不足一律拒绝出站，不淘汰仍有效的记录。** 上一版在 60 条租约 / 200 个成员时删除「最接近到期」的条目，被复审复现为同票冷却与成员窗口一起失效（61 个成员各查一票后，第一票又能再出站一次，累计 62 次出站）。现在条目满了就是 `CAPACITY`，已有租约与窗口原样保留到自然到期。
- **存储异常停止出站。** `read`/`commit` 抛错、快照 `revision` 形状不对、CAS 重试耗尽都返回 `LIMITER_UNAVAILABLE`，零出站、零写入；额度集合未开通（`SENCHE_TRACKING_QUOTA_COLLECTION` 未配置）时根本不注入存储，按 `PROVIDER_NOT_CONFIGURED` 处理，不会静默跳过限流。
- **供应商总额度是预留但可执行的。** 计数一直在写（`provider.dayCount` / `provider.monthCount`），配置环境变量后到顶即 `PROVIDER_QUOTA`；因为与租约、成员窗口在同一次 CAS 里递增，不会出现「两个实例各自读到余额都够」的超发。
- 租约键是包裹（`parcelId`），不是样品：同一包裹的两个样品共用一张票，也共用一条冷却。
- 只有放行才写额度文档：被限流、被容量挡住或前置拒绝的请求既不占用额度，也不延长已有冷却。
- 上游失败（超时、非 200、全无效轨迹）**保留租约**：那一次已经出站、可能已计费，不能让页面按钮变成免费重试；出站后被撤权、交接或换票而丢弃回包时同样**不归还额度**。
- 额度记录按形状容错：坏条目按不存在处理，宁可多放一次也不把坏值当成有效租约。

#### 为什么从仓库文档搬出来：容量与 CAS 竞争

| 维度 | 仓库文档（上一版） | 独立额度文档（本版） |
| --- | --- | --- |
| 写入粒度 | 每次放行重写整份仓库 payload（样品、类型、包裹、核收、建档记录……）并推进 `revision` | 只写一份只有租约 / 成员 / 供应商计数的文档 |
| 与仓储写入的关系 | 与样品、建档、发码共用同一份文档的 CAS：查询高峰会让并发仓储写入落到 `continue` 重试，反之亦然 | 两类写入互不干涉，仓储写入的 CAS 竞争面不变 |
| 容量占用 | 额度条目挤占仓库文档 384 KiB 预算，满载时会让无关的仓储写入拿到 `CAPACITY` | 额度体积只压在 `maxQuotaBytes` 上，与仓储容量无关 |
| 原子性 | 与仓库写入同一次提交，天然原子 | 同一份额度文档的 revision CAS，同样原子；冲突只在本能力内部重试 |
| 代价 | — | 多一个集合（仅服务端可读写）；需要一次云端资源开通（待授权） |

仓库文档侧没有留下任何额度痕迹：查询不写仓库文档，`trackingQuota` 字段已移除。

### 页面展示

「寄样物流」标签里分两块，口径互不覆盖：

- **快递状态（承运商）**：`statusLabel`、查询时间、最近物流更新、轨迹列表，并标出「数据来源：供应商实时查询」。只在用户点「查询物流」时出站，页面不缓存、不回落示例轨迹；失败时清掉上一次结果并展示固定文案与 `retryAfterSeconds`。
- **仓储核收（本仓入库）**：原有的待核收/已入库时间线。快递 `delivered` 不写 `samples.status`，签收也不进仓储时间线。
- 换票、失去可见范围或重新进入详情后，与当次运单不对应的旧轨迹会被清掉，不跟新票同屏。页面还给每次查询领一个代次：刷新时若当前票（承运商 + 运单号 + 可见范围）已变或已失权，代次递增让在途请求作废，成功与失败回包都要先过这一关，旧错误提示也不会落到新票上。

本地原型（`services/mock-api.js`）没有凭据，直接报「物流服务尚未开通」，不返回本地或示例轨迹。

## 状态映射

| 快递100 `state` | 含义 | 归一化 | 快递鸟 `State` | 含义 | 归一化 |
| --- | --- | --- | --- | --- | --- |
| 1 | 已揽收 | `picked_up` | 1 | 已揽收 | `picked_up` |
| 0 / 7 / 8 / 10 / 11 / 12 | 在途、转投、清关 | `in_transit` | 2 / 5 / 6 | 在途、转寄、清关 | `in_transit` |
| 5 | 派件 | `out_for_delivery` | — | — | — |
| 3 | 签收 | `delivered` | 3 | 签收 | `delivered` |
| 2 / 9 / 13 / 14 | 疑难、拒签、清关异常 | `exception` | 4 | 问题件 | `exception` |
| 4 / 6 | 退签、退回 | `returned` | 7 | 退回 | `returned` |
| 其他 | — | `unknown` | 其他 | — | `unknown` |

快递100 当前公开文档只逐条说明 `0`（在途）、`1`（揽收）、`2`（疑难）、`3`（签收）、`4`（退签）、`5`（派件）、`8`（清关）等基础状态，表中 `6`、`7`、`9`–`14` 的归类来自历史资料，**未在官方文档逐条核对**（见「真实联调缺项」第 6 项）。

`unknown` 在页面显示「状态待确认」，轨迹照常展示。快递签收（`delivered`）与仓储核收是两条独立口径，不写 `samples.status`；待核收与短收结案仍按 CDPF-15 的仓储口径展示。

## 承运商与核验字段

| 表单承运商 | 快递100 编码 | 快递鸟编码 | 快递100 核验 | 快递鸟核验 |
| --- | --- | --- | --- | --- |
| 顺丰速运 | `shunfeng` | `SF` | 手机号 | 手机号后四位 |
| 圆通速递 | `yuantong` | `YTO` | 无 | 无 |
| 京东物流 | `jd` | `JD` | 无 | 商家编码（青龙配送编码） |
| 中通快递 | `zhongtong` | `ZTO` | 手机号 | 无 |
| 申通快递 | `shentong` | `STO` | 无 | 无 |
| 韵达快递 | `yunda` | `YD` | 无 | 无 |
| 邮政EMS | `ems` | `EMS` | 无 | 无 |
| 其他快递 / 未登记 | — | — | 直接 `UNSUPPORTED_CARRIER` | 同左 |

依据两家公开文档：

- 快递100 实时查询（[接口文档](https://api.kuaidi100.com/document/5f0ffb5ebc8da837cbd8aefc.html)）的 `param` 只有 `com`、`num`、`phone`、`from`、`to`、`resultv2`、`show`、`order`、`lang`、`needCourierInfo`，其中 `phone` 对顺丰速运、顺丰快运、中通快递必填，**没有商家编码字段**。
- 快递鸟 8002（[接口文档](https://www.kdniao.com/api-trackexpress)）的 `CustomerName` 是核验载体：`ShipperCode=JD` 必填商家编码（青龙配送编码，9 位数字＋1 位字母）；`ShipperCode=SF` 且单号非快递鸟渠道返回时填手机号后四位；其他承运商不填。

样品表单没有面单电话字段，现有 `contact` 是供货联系人，不能当核验信息用；核验字段的合法来源、最小传输范围与留存期限仍待负责人拍板。商家编码的格式（10 位）未做本地校验，交由供应商判定。

## 本轮修复的两个已复现问题

| 问题 | 复现（合成输入，零出站） | 结论与依据 | 回归用例 |
| --- | --- | --- | --- |
| 京东商家码参数 | `resolveCarrier('kuaidi100', '京东物流')` 声明要 `customer`，但 `buildRequest` 只写 `phone`：缺字段时前置拒绝，给了也进不了请求体 | 快递100 的 `param` 没有商家编码字段；商家编码属于快递鸟 `CustomerName`。原表把快递鸟的要求错挂到快递100 上 | 「京东商家码只在快递鸟这一侧要求」「声明的核验字段都真的写进请求体」「快递鸟京东缺商家码在前置拒绝」 |
| 非法日历日期 | `toIso('2026-02-30 10:00:00')` 返回 `2026-02-30T10:00:00+08:00`；`2025-02-29`、`2026-04-31` 同样放行 | 原来只校验日期 1–31，不校验当月天数与闰年 | 「非法日历日期不进入轨迹，闰年 2 月 29 日保留」「渠道时间都不可用时降级为无轨迹」 |

第二个问题会让不存在的时刻进入轨迹列表并按字符串倒序参与「最近物流更新」，修法是按真实日历校验；不可校验的节点整条丢弃，只剩不可校验节点时按上游数据问题报错，不再当成无轨迹（见下一节）。

## 独立复审阻断项与修订（第 2 轮）

| 阻断 | 复审结论 | 修订 | 回归用例 |
| --- | --- | --- | --- |
| `tracking/query.ts` 同时承担传输超时、HTTP 状态检查、JSON 解码与传输错误映射 | 议题要求这些职责集中到请求层，查询模块只留运单校验、渠道选择与领域结果 | 新增 `tracking/request.ts`：`createRequester({ http, timeoutMs })` 返回「已解码报文」的 `fetchJson`，`raceTimeout`、`isTimeout`、非 200、`BAD_JSON` 与传输错误归类全部下沉；`query.ts` 不再出现 `response.status`、`JSON.parse` 或超时判断 | 「非 200、非法 JSON 与结构不合法都归为上游失败」（断言 `HTTP_502`／`BAD_JSON`／`BAD_SHAPE` 进诊断）、两类超时用例（顺带覆盖请求层的自查超时与传输层中断） |
| 「供应商明确无轨迹」与「轨迹全部无效」都被返回成 `NO_TRACE` | 全无效是上游数据不可校验，不应呈现为供应商确认无轨迹 | `query.ts` 归一化后为空时抛 `UPSTREAM_ERROR`（`providerCode: NO_VALID_TRACE`），只有适配器判定的 `NO_TRACE` 才返回无轨迹；原用例中固化 `NO_TRACE` 的断言随之改写 | 「两家供应商明确无轨迹时返回 NO_TRACE…」「供应商有数据但轨迹全部不可校验时归为上游错误…」「部分轨迹不可校验时保留可校验节点…」「同一包裹的请求格式与签名输入不随回包变化」 |

签名与参数编码没有移动，仍在 `providers/*.ts`，两条适配器的签名输入与线格式未变。请求层只盖物流这一处，仓库里没有第二个调用方，因此没有继续上提为通用出站模块。

## 错误分类与超时

以上归类都在 `tracking/request.ts` 完成，`query.ts` 只消费解码后的报文；查询层不接触传输错误，也不做状态码判断。

- 传输层抛错按类型归类：`AbortError`、`TimeoutError`、`ETIMEDOUT`、`ESOCKETTIMEDOUT`、`ABORT_ERR` → `UPSTREAM_TIMEOUT`；其余 → `UPSTREAM_ERROR`，`providerCode` 取错误码或错误名（截断 20 字符）。
- 适配层再用 `raceTimeout` 兜一层超时（默认 3000 ms，环境变量可调，限制在 1000–8000 ms），因为云上 socket 超时信号可能先返回别的错误。超时后传输层结果被丢弃，不重试。
- 非 200、JSON 解析失败、解析后结构不合法都归 `UPSTREAM_ERROR`，`providerCode` 分别为 `HTTP_<code>`、`BAD_JSON`、`BAD_SHAPE`；供应商给了轨迹但全部不可校验时 `providerCode` 为 `NO_VALID_TRACE`。
- 同一请求只出站一次。限流、冷却与 `retryAfterSeconds` 如今已由 `limiter.ts` 接在 `handler.js` 上：同票 30 分钟冷却、成员 10 分钟 10 次、跨实例共用仓库文档。快递100 的「24 小时不超过 48 次」尚未单独计数，按成员窗口与同票冷却间接约束，套餐确认后再收紧。

## 轨迹归一化

- 两家供应商都按北京时间返回不带时区的本地时间，统一补 `+08:00` 输出 ISO 8601。
- 时间必须落在真实日历上：月份 1–12、日期 1 到当月实际天数（含闰年）、时分秒不越界，否则整条节点丢弃。
- 同一时刻同一文本视为渠道重复推送，去重；按时间倒序；上限 100 条；描述截断 200 字。
- 描述里的手机号掩码为 `138****1234`，本次查询的运单号掩码为 `SF0****00`。
- 时间不可用或文本为空的节点不进入轨迹；若供应商有数据但全部节点被丢弃，抛 `UPSTREAM_ERROR`（`providerCode: NO_VALID_TRACE`），不返回 `NO_TRACE`。

## 诊断日志

`report(stage, fields)` 只上报白名单字段：`provider`、`carrier`、掩码后的 `trackingNo`、`requestId`、`outcome`、`status`、`code`、`providerCode`、`eventCount`、`durationMs`。不含原始报文、核验手机号、供应商文案、完整单号。`report` 自身抛错不影响查询结果。

## 独立复审阻断项与修订（第 3 轮）

复审在 `e822ca2` 上用合成数据与本地替身复现了三组问题，均为合入阻断。修订与对应回归：

| 阻断 | 复现 | 修订 | 回归用例 |
| --- | --- | --- | --- |
| 容量上限会淘汰仍有效的限流状态 | 61 个成员各查一票后再查第一票，实际 `ok=true`、累计 62 次出站；200 个打满窗口的成员再加第 201 个，最早成员的窗口被淘汰后又放行 | 条目满了改为失败关闭（`CAPACITY`），只清真正过期的条目；上限随额度文档独立提到 2000 / 5000，并加 `maxQuotaBytes` 字节上限 | 「租约容量到顶后拒绝新的，仍有效的租约一条都不淘汰」「成员窗口容量到顶后只拒绝新成员」「额度容量到顶时拒绝出站…」「额度容量到顶时，仍在冷却的同票依旧返回限流」 |
| 没有供应商总额度，无法执行套餐额度 | 同一窗口内 200 成员 × 10 次可放行 2000 次，只保留 60 条租约 | 额度文档里增加 `provider.dayCount` / `monthCount`，与租约、成员窗口同一次 CAS 递增；日/月上限由 `SENCHE_TRACKING_PROVIDER_DAILY_LIMIT` / `_MONTHLY_LIMIT` 配置，默认只计数 | 「供应商总额度可配置…跨日与跨月各自归零」「供应商日总额度可配置且原子执行」「供应商额度在独立文档里原子累计」 |
| 仓库文档承载额度：容量与 CAS 竞争 | 额度增长使仓库文档超过 384 KiB 时所有仓储写入都可能拿到 `CAPACITY`；每次放行重写整份 payload 并推进 revision | 额度搬到独立集合文档（回到方案稿的独立服务端限流存储），仓库文档侧不再出现 `trackingQuota` | 「成功查询…额度只写独立文档」（断言仓库 revision 不变、无 `trackingQuota`）、「同票并发…」（额度文档 revision 1） |
| 出站期间撤权 / 交接 / 换票仍返回旧结果 | 延迟假供应商下把成员停用、置 `handoverPending`、替换运单号，三种情况均返回 `ok=true` | 回包前用同一份 `trackingTarget` 按最新文档复核，失效结果丢弃；已用额度保留 | 「出站期间成员被停用…」「出站期间包裹被交接…」「出站期间运单被换掉…」「出站期间被撤权时，连失败回包也要按最新权限丢弃」 |
| 页面在换票或失权后仍写入在途回包 | 换票后旧结果显示在新运单旁；交接失权、成员停用后旧结果仍写回 `data.tracking` | 页面按查询代次 + 当前票（承运商 / 运单号 / 可见范围）核对，成功与失败回包都要过这一关；刷新时票变了就作废在途请求并解锁按钮 | 「an in-flight courier reply cannot land…after the ticket changes」「…dropped when handover removes the visible range」「…dropped when the member is revoked」「a late failure after the ticket changes…」「refreshing the same ticket keeps the in-flight query」 |

复审附带的 12 项复现脚本（`review-e822-extra.test.js`）没有被直接放进仓库：其中的用例按上面的归属改写进 `tests/tracking-quota.test.ts`、`tests/tracking-integration.test.ts`、`tests/pages.test.js`，走各自套件已有的替身与断言风格，避免再引入一份只在特定 SHA 上成立的临时文件。

## 测试

```sh
node --test "tests/**/*.test.{js,ts}"      # 全量业务回归
node --test tests/tracking-adapter.test.ts # 只跑适配层
node --test tests/tracking-quota.test.ts tests/tracking-integration.test.ts  # 只跑额度与接线
```

`sh scripts/test-business.sh` 全量业务回归在本机（macOS，Node 24.18.0，已装 `tools/` 依赖）**298 项、298 通过、0 失败、0 跳过**；未装 `tools/` 依赖时，`tests/sample-qr.test.ts` 里需要参考解码器的 2 项会跳过（与物流无关）。其中：

- `tests/tracking-adapter.test.ts` 20 项（适配层：契约、签名、状态、轨迹归一化、失败分类）。
- `tests/tracking-quota.test.ts` 16 项（额度与租约：窗口、冷却、坏记录容错、容量失败关闭、供应商总额度、独立额度文档的 CAS 与故障注入）。
- `tests/tracking-integration.test.ts` 19 项（接线：鉴权与可见范围、零出站零写入、仓库文档零写入、独立额度文档、同票并发、容量与存储异常、供应商额度、回包前复核、失败归类、回包与诊断脱敏）。
- `tests/pages.test.js` 新增 8 项（快递签收与仓储核收分开展示、失败不回落旧结果、本地原型明确报未开通、换票 / 失权 / 停用 / 迟到失败四种在途作废、同票刷新不作废）。

接线批次全部用在 `handler.js` 上注入的假供应商（假的 `http` 传输）与内存额度替身（`createMemoryQuotaStore()`，与集合实现同一 `read`/`commit` 契约）跑，没有真实出站、没有真实集合写入；同一票的并发用例是两个 handler 实例共用一份额度替身，验证只有一个能提交租约、只有一次出站，且仓库文档 revision 不变。

| 夹具 | 验证点 |
| --- | --- |
| `kuaidi100-delivered.json` | 已签收映射、重复节点去重、乱序输入倒序、`ftime` 空时回退 `time`、手机号与单号掩码 |
| `kuaidi100-no-result.json` | 明确无结果 → `NO_TRACE`，空轨迹、不返回样例或缓存 |
| `kuaidi100-error-401.json` | 业务失败只回业务提示与 `requestId`，原始原因只进诊断 |
| `kdniao-in-transit.json` | 在途映射、轨迹倒序、请求含 `RequestType=8002` 与签名 |
| `kdniao-no-trace.json` | 「无轨迹信息」→ `NO_TRACE` |
| `kdniao-empty-traces.json` | `Success=true` 但无轨迹节点 → `NO_TRACE` |
| `kdniao-error.json` | 单号不存在 → `UPSTREAM_ERROR`（与无轨迹区分） |

其余覆盖：配置读取与超时区间、承运商与核验字段映射、核验字段确实进入请求体、京东商家码只在快递鸟一侧、状态码表、非法日历日期、HTTP/JSON/结构失败、两类超时与不重试、四类前置拒绝均为零出站、双供应商签名口径锁定。

复审修订的三组回包（明确无轨迹、轨迹全部无效、部分有效）直接用合成报文写在用例里，不新增夹具文件：快递100 用 `state` + `data[].ftime`，快递鸟用 `Success` + `Traces[].AcceptTime`；同一包裹在三种回包下的请求体逐字节相等，且签名值与请求体里的签发输入对得上（快递100 `MD5(param+key+customer)`，快递鸟 `Base64(MD5(RequestData+AppKey))`）。

未覆盖（无法离线验证）：真实供应商响应形态、签名是否被供应商接受、`index.js` 里的 https 传输本身（体积上限、不跟随重定向只在代码层面完成对齐，未用真实连接跑过）、云函数目标运行时的实际加载、`index.js` 里云数据库版额度存储（只在本地替身上验证了同一契约），以及真实环境中的集合权限与并发写冲突率。

## 真实联调缺项

集成前必须逐项关闭，关闭前保持「联调未通过」：

1. 首发供应商与授权套餐：供应商、试用/正式报价、计费口径、QPS 与日/月额度、成本上限。
2. 凭据与注入方式：`SENCHE_TRACKING_PROVIDER`、`SENCHE_TRACKING_ENABLED`、`SENCHE_TRACKING_TIMEOUT_MS`、`SENCHE_TRACKING_KUAIDI100_CUSTOMER` / `_KEY`、`SENCHE_TRACKING_KDNIAO_EBUSINESS_ID` / `_APP_KEY` 的实际值、凭据管理员与测试云环境。
3. 首批承运商与核验字段：覆盖范围、运单来源、手机号/商家编码的合法来源、最小传输字段、可见性与留存期限。
4. 真实对照运单：首批承运商各至少一票可查样本，覆盖在途、签收、无轨迹与异常。
5. 签名口径沙箱核对：快递100 对 `param` 原文签名（与代码一致，仍需沙箱复核）；快递鸟 8002 公开文档写的是「请求内容(未编码)」，现实现按其 Demo 的常见写法签 URL 编码后的 `RequestData`，**两种读法结果不同，未验证**。这是本轮新增的显式风险项，联调第一件事就是核对 `DataSign`。
6. 状态码与「无结果」语义核对：快递100 `500` 判无轨迹、`404/600/601` 等其他返回码的归类，`state` 6/7/9–14 的归类，快递鸟 `Reason` 文案与 `ReasonCode` 取值。
7. 出站网络：云函数出口地址、供应商域名与访问策略，是否需要固定出口或白名单。
8. 限流参数与额度集合：跨实例额度、同票租约、供应商日/月总额度与 `retryAfterSeconds` 已接线并用本地替身验证；额度集合本身（`SENCHE_TRACKING_QUOTA_COLLECTION` 指向的集合、仅服务端读写权限）尚未开通，属云端资源变更，待授权后创建并在测试环境核对并发写冲突率。快递100 的「同票半小时、24 小时 48 次」需按套餐确认，确认后把日/月上限写进环境变量。
9. 运行时：目标云函数 Node 版本未核实。本机只在 Node 24.18 上跑过源码与打包产物，编译目标是 ES2020/CommonJS；需在测试环境的实际运行时上重跑 `build:tracking` 冒烟，包括 `index.js` 的受控 `require('./tracking')` 是否解析到编译产物。
10. 展示与口径：页面「快递状态」「查询时间」「最近物流更新」已接在详情页，但未与真实轨迹对照，也未与 CDPF-15、CDPF-19 做同一票的联验。
11. 权限与隔离：越权零出站、归档与非寄样人拒绝、查询过程中被撤权 / 交接 / 换票（回包丢弃、额度不归还）已用合成数据覆盖；目标环境的实际鉴权配置未验。
12. 交付：部署授权、独立 PR 与 SHA、脱敏渠道对照记录。额度集合开通后只需配置集合名与文档名（`SENCHE_TRACKING_QUOTA_COLLECTION` / `SENCHE_TRACKING_QUOTA_DOCUMENT`），存储实现已在 `index.js` 就位。

## 与其它任务的边界

- 第二批接入了 `cloudfunctions/sencheWarehouse/handler.js`（`queryTracking` 分支与回包前复核）、`index.js`（受控 `require('./tracking')`、https 传输与可选额度集合接线）、`pages/sample-detail/`、`services/warehouse-api.js`、`services/mock-api.js`。`warehouse.js`、`membership.js`、`cloudbaserc.json` 与创建集合的云端配置仍未改，仓储口径与状态映射未动。
- 详情页的快递状态与仓储核收是两条口径：物流状态不写 `samples.status`，签收也不进仓储时间线。与 CDPF-15（仓储口径）、CDPF-19（详情入口）共同约定这一点。
- 按 CDPF-28 的规则，新模块全部是 TypeScript，没有新增 JS 豁免、没有目录级例外；`tools/quality/legacy-javascript.json` 与 `baseline.json` 未改动，对 `handler.js` / `index.js` / 页面 / `services/` 的修改是对存量 JS 的修改，不新增受检路径。
- 打包产物只在 `build/tracking-function/`，该目录被 `.gitignore` 覆盖；仓库里没有任何生成的 `.js`。
- 回退方式：删掉 `handler.js` 的 `TRACKING_QUERY` 分支与 `index.js` 的 `tracking`／`http`／`quotaStore` 注入、页面与 `services/` 的相关行，即回到第一批的合适基线；适配层本身仍可独立存在（没接线时不会被任何入口调用）。额度集合尚未创建，因此没有需要清理的云端资源。
- 供应商开通与真实运单联调仍待负责人授权，这两项未完成前不得把本功能当作验收通过。
