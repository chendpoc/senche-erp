# 物流查询适配层（CDPF-26 离线第一批）

**状态：联调未通过。** 本轮只交付可独立审查的离线适配层、脱敏夹具、测试与打包入口，没有获授权的供应商凭据，也没有可对照的真实运单。未部署、未开通付费能力、未申请云资源、未调用任何供应商接口、未合并。

## 交付范围

| 文件 | 作用 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/tracking/types.ts` | 类型契约。只有类型，没有运行时代码，任何模块都不在运行时引用它 |
| `cloudfunctions/sencheWarehouse/tracking/index.ts` | 汇总导出，集成时由 `handler.js` 引用 |
| `cloudfunctions/sencheWarehouse/tracking/errors.ts` | 业务错误码与固定中文文案 |
| `cloudfunctions/sencheWarehouse/tracking/carriers.ts` | 承运商名称 → 供应商编码、核验字段要求 |
| `cloudfunctions/sencheWarehouse/tracking/status.ts` | 供应商状态码 → 归一化状态 |
| `cloudfunctions/sencheWarehouse/tracking/events.ts` | 轨迹节点归一化：时区、日历校验、去重、倒序、清洗 |
| `cloudfunctions/sencheWarehouse/tracking/redact.ts` | 单号、手机号、诊断字段脱敏 |
| `cloudfunctions/sencheWarehouse/tracking/config.ts` | 服务端环境变量读取与超时时长限制 |
| `cloudfunctions/sencheWarehouse/tracking/query.ts` | 查询编排：前置校验、出站、超时、错误归类 |
| `cloudfunctions/sencheWarehouse/tracking/providers/kuaidi100.ts` | 快递100 适配器：签名、请求体、响应解析 |
| `cloudfunctions/sencheWarehouse/tracking/providers/kdniao.ts` | 快递鸟 8002 适配器：签名、请求体、响应解析 |
| `tools/tsconfig.tracking.json` | 适配层、回归用例与打包脚本的类型检查工程（`noEmit`） |
| `tools/tsconfig.tracking-package.json` | 打包工程：编译成 CommonJS 到 `build/`，不入库 |
| `scripts/build-tracking.mts` | 打包入口：编译、组装临时函数包、用合成夹具冒烟 |
| `tests/tracking-adapter.test.ts` | 17 项离线回归（原 12 项 + 本轮 5 项） |
| `tests/fixtures/tracking/*.json` | 7 份脱敏合成夹具 |

`handler.js`、`index.js`、`warehouse.js`、页面、`services/` 和部署配置均未改动，因此该目录目前不会被任何入口调用。`tools/package.json` 只新增 `build:tracking` 脚本并把 `typecheck` 扩到本模块；`.github/workflows/quality.yml` 增加一步打包冒烟，两项都只收紧检查，没有放宽任何规则。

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
4. 加载**编译产物**（不是源码），用合成夹具和注入的替身传输跑冒烟：命中已签收轨迹、回包不含完整运单号、缺核验字段前置拒绝且零出站。

2026-11-24 在本机（Windows，Node 24.21.0）实际输出：

```text
built build\tracking-function
compiled modules 11
copied function files 8: config.json, demo-release.json, handler.js, index.js, membership.js, package.json, photo-upload.js, warehouse.js
rewritten require .ts -> .js 5
smoke FOUND delivered 4 events · 前置拒绝零出站
```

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

- `FOUND` 必有轨迹；`NO_TRACE` 固定 `events: []`、`status: 'unknown'`、`lastEventAt: null`。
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
| `UPSTREAM_ERROR` | 非 200、非法 JSON、结构不合法、供应商业务失败 | 是 |
| `RATE_LIMITED` | 预留，本批未实现（属集成批次的限流存储） | — |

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

第二个问题会让不存在的时刻进入轨迹列表并按字符串倒序参与「最近物流更新」，修法是按真实日历校验；全部节点都不可用时结果降级为 `NO_TRACE`，宁可显示无轨迹也不渲染不可校验的数据。

## 错误分类与超时

- 传输层抛错按类型归类：`AbortError`、`TimeoutError`、`ETIMEDOUT`、`ESOCKETTIMEDOUT`、`ABORT_ERR` → `UPSTREAM_TIMEOUT`；其余 → `UPSTREAM_ERROR`，`providerCode` 取错误码或错误名（截断 20 字符）。
- 适配层再用 `raceTimeout` 兜一层超时（默认 3000 ms，环境变量可调，限制在 1000–8000 ms），因为云上 socket 超时信号可能先返回别的错误。超时后传输层结果被丢弃，不重试。
- 非 200、JSON 解析失败、解析后结构不合法都归 `UPSTREAM_ERROR`，`providerCode` 分别为 `HTTP_<code>`、`BAD_JSON`、`BAD_SHAPE`。
- 同一请求只出站一次；限流、冷却与 `retryAfterSeconds` 需要跨实例存储，属集成批次。快递100 文档要求同一单号查询间隔至少半小时、24 小时不超过 48 次，集成时按此设置租约。

## 轨迹归一化

- 两家供应商都按北京时间返回不带时区的本地时间，统一补 `+08:00` 输出 ISO 8601。
- 时间必须落在真实日历上：月份 1–12、日期 1 到当月实际天数（含闰年）、时分秒不越界，否则整条节点丢弃。
- 同一时刻同一文本视为渠道重复推送，去重；按时间倒序；上限 100 条；描述截断 200 字。
- 描述里的手机号掩码为 `138****1234`，本次查询的运单号掩码为 `SF0****00`。
- 时间不可用或文本为空的节点不进入轨迹；若供应商有数据但全部节点被丢弃，结果降级为 `NO_TRACE`。

## 诊断日志

`report(stage, fields)` 只上报白名单字段：`provider`、`carrier`、掩码后的 `trackingNo`、`requestId`、`outcome`、`status`、`code`、`providerCode`、`eventCount`、`durationMs`。不含原始报文、核验手机号、供应商文案、完整单号。`report` 自身抛错不影响查询结果。

## 测试

```sh
node --test "tests/**/*.test.{js,ts}"      # 全量业务回归
node --test tests/tracking-adapter.test.ts # 只跑本模块
```

`tests/tracking-adapter.test.ts` 17 项全通过（原 12 项 + 本轮 5 项），全部离线、零出站。全量业务回归在本机（Windows）252 项、251 通过、1 失败：失败项是 `tests/e2e/cloud-ui.test.js` 的假命令用例，在未改动的 `main` 上同样失败（本机 Windows 专有，Linux CI 不出现）。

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

未覆盖（无法离线验证）：真实供应商响应形态、签名是否被供应商接受、限流、鉴权与数据隔离、页面展示、云函数目标运行时的实际加载。

## 真实联调缺项

集成前必须逐项关闭，关闭前保持「联调未通过」：

1. 首发供应商与授权套餐：供应商、试用/正式报价、计费口径、QPS 与日/月额度、成本上限。
2. 凭据与注入方式：`SENCHE_TRACKING_PROVIDER`、`SENCHE_TRACKING_ENABLED`、`SENCHE_TRACKING_TIMEOUT_MS`、`SENCHE_TRACKING_KUAIDI100_CUSTOMER` / `_KEY`、`SENCHE_TRACKING_KDNIAO_EBUSINESS_ID` / `_APP_KEY` 的实际值、凭据管理员与测试云环境。
3. 首批承运商与核验字段：覆盖范围、运单来源、手机号/商家编码的合法来源、最小传输字段、可见性与留存期限。
4. 真实对照运单：首批承运商各至少一票可查样本，覆盖在途、签收、无轨迹与异常。
5. 签名口径沙箱核对：快递100 对 `param` 原文签名（与代码一致，仍需沙箱复核）；快递鸟 8002 公开文档写的是「请求内容(未编码)」，现实现按其 Demo 的常见写法签 URL 编码后的 `RequestData`，**两种读法结果不同，未验证**。这是本轮新增的显式风险项，联调第一件事就是核对 `DataSign`。
6. 状态码与「无结果」语义核对：快递100 `500` 判无轨迹、`404/600/601` 等其他返回码的归类，`state` 6/7/9–14 的归类，快递鸟 `Reason` 文案与 `ReasonCode` 取值。
7. 出站网络：云函数出口地址、供应商域名与访问策略，是否需要固定出口或白名单。
8. 限流存储：跨实例原子额度、同票租约、失败时停止出站，以及 `retryAfterSeconds`；快递100 的「同票半小时、24 小时 48 次」按套餐确认。
9. 运行时：目标云函数 Node 版本未核实。本机只在 Node 24.21 上跑过源码与打包产物，编译目标是 ES2020/CommonJS；需在测试环境的实际运行时上重跑 `build:tracking` 冒烟。
10. 展示与口径：页面「快递状态」「查询时间」「最近物流更新」与 CDPF-15、CDPF-19 联验。
11. 权限与隔离：越权零出站、查询中撤权、权限判定复用位置（属集成批次的 `handler.js` 改动）。
12. 交付：部署授权、独立 PR 与 SHA、脱敏渠道对照记录。

## 与其它任务的边界

- 未改 `pages/sample-detail/`、`services/warehouse-api.js`、`cloudfunctions/sencheWarehouse/handler.js|index.js|warehouse.js`、`cloudbaserc.json`，不与 CDPF-17（集成）、CDPF-19（详情入口）、CDPF-24（云仓库连接）改动重叠。
- 按 CDPF-28 的规则，本模块已直接从 JavaScript 转成 TypeScript，没有新增 JS 豁免、没有目录级例外；`tools/quality/legacy-javascript.json` 与 `baseline.json` 未改动。
- 打包产物只在 `build/tracking-function/`，该目录被 `.gitignore` 覆盖；仓库里没有任何生成的 `.js`。
- 回退方式：删除 `cloudfunctions/sencheWarehouse/tracking/`、`tests/tracking-adapter.test.ts`、`tests/fixtures/tracking/`、`scripts/build-tracking.mts`、`tools/tsconfig.tracking*.json`，并撤掉 `tools/package.json` 的 `build:tracking`／`typecheck` 扩项与 `.github/workflows/quality.yml` 的打包步骤，即回到基线；现有功能不引用该模块。
