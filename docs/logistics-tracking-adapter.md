# 物流查询适配层（CDPF-26 离线第一批）

**状态：联调未通过。** 本轮只交付可独立审查的离线适配层、脱敏夹具和测试，没有获授权的供应商凭据，也没有可对照的真实运单。未部署、未开通付费能力、未申请云资源、未调用任何供应商接口、未合并。

## 交付范围

| 文件 | 作用 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/tracking/index.js` | 汇总导出，集成时由 `handler.js` 引用 |
| `cloudfunctions/sencheWarehouse/tracking/errors.js` | 业务错误码与固定中文文案 |
| `cloudfunctions/sencheWarehouse/tracking/carriers.js` | 承运商名称 → 供应商编码、核验字段要求 |
| `cloudfunctions/sencheWarehouse/tracking/status.js` | 供应商状态码 → 归一化状态 |
| `cloudfunctions/sencheWarehouse/tracking/events.js` | 轨迹节点归一化：时区、去重、倒序、清洗 |
| `cloudfunctions/sencheWarehouse/tracking/redact.js` | 单号、手机号、诊断字段脱敏 |
| `cloudfunctions/sencheWarehouse/tracking/config.js` | 服务端环境变量读取与超时时长限制 |
| `cloudfunctions/sencheWarehouse/tracking/query.js` | 查询编排：前置校验、出站、超时、错误归类 |
| `cloudfunctions/sencheWarehouse/tracking/providers/kuaidi100.js` | 快递100 适配器：签名、请求体、响应解析 |
| `cloudfunctions/sencheWarehouse/tracking/providers/kdniao.js` | 快递鸟 8002 适配器：签名、请求体、响应解析 |
| `tests/tracking-adapter.test.js` | 12 项离线测试 |
| `tests/fixtures/tracking/*.json` | 6 份脱敏夹具 |

`handler.js`、`index.js`、`warehouse.js`、页面、`services/` 和部署配置均未改动，因此该目录目前不会被任何入口调用。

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

`unknown` 在页面显示「状态待确认」，轨迹照常展示。快递签收（`delivered`）与仓储核收是两条独立口径，不写 `samples.status`；待核收与短收结案仍按 CDPF-15 的仓储口径展示。

## 承运商与核验字段

| 表单承运商 | 快递100 编码 | 快递鸟编码 | 核验字段 |
| --- | --- | --- | --- |
| 顺丰速运 | `shunfeng` | `SF` | 手机号（快递鸟只传后四位） |
| 圆通速递 | `yuantong` | `YTO` | 无 |
| 京东物流 | `jd` | `JD` | 商家编码 |
| 中通快递 | `zhongtong` | `ZTO` | 快递100 需手机号 |
| 申通快递 | `shentong` | `STO` | 无 |
| 韵达快递 | `yunda` | `YD` | 无 |
| 邮政EMS | `ems` | `EMS` | 无 |
| 其他快递 / 未登记 | — | — | 直接 `UNSUPPORTED_CARRIER` |

编码与核验要求取自两家公开文档，**未在正式凭据下核对**。样品表单没有面单电话字段，现有 `contact` 是供货联系人，不能当核验信息用；核验字段的合法来源、最小传输范围与留存期限仍待负责人拍板。

## 错误分类与超时

- 传输层抛错按类型归类：`AbortError`、`TimeoutError`、`ETIMEDOUT`、`ESOCKETTIMEDOUT`、`ABORT_ERR` → `UPSTREAM_TIMEOUT`；其余 → `UPSTREAM_ERROR`，`providerCode` 取错误码或错误名（截断 20 字符）。
- 适配层再用 `raceTimeout` 兜一层超时（默认 3000 ms，环境变量可调，限制在 1000–8000 ms），因为云上 socket 超时信号可能先返回别的错误。超时后传输层结果被丢弃，不重试。
- 非 200、JSON 解析失败、解析后结构不合法都归 `UPSTREAM_ERROR`，`providerCode` 分别为 `HTTP_<code>`、`BAD_JSON`、`BAD_SHAPE`。
- 同一请求只出站一次；限流、冷却与 `retryAfterSeconds` 需要跨实例存储，属集成批次。

## 轨迹归一化

- 两家供应商都按北京时间返回不带时区的本地时间，统一补 `+08:00` 输出 ISO 8601；周末、月份或时分秒越界的节点丢弃。
- 同一时刻同一文本视为渠道重复推送，去重；按时间倒序；上限 100 条；描述截断 200 字。
- 描述里的手机号掩码为 `138****1234`，本次查询的运单号掩码为 `SF0****00`。
- 时间不可用或文本为空的节点不进入轨迹；若供应商有数据但全部节点被丢弃，结果降级为 `NO_TRACE`，宁可显示无轨迹也不渲染不可校验的数据。

## 诊断日志

`report(stage, fields)` 只上报白名单字段：`provider`、`carrier`、掩码后的 `trackingNo`、`requestId`、`outcome`、`status`、`code`、`providerCode`、`eventCount`、`durationMs`。不含原始报文、核验手机号、供应商文案、完整单号。`report` 自身抛错不影响查询结果。

## 测试

```bash
node --test tests/*.test.js
```

29 项全通过：基线 17 项不变，本批新增 12 项。

| 夹具 | 验证点 |
| --- | --- |
| `kuaidi100-delivered.json` | 已签收映射、重复节点去重、乱序输入倒序、`ftime` 空时回退 `time`、手机号与单号掩码 |
| `kuaidi100-no-result.json` | 明确无结果 → `NO_TRACE`，空轨迹、不返回样例或缓存 |
| `kuaidi100-error-401.json` | 业务失败只回业务提示与 `requestId`，原始原因只进诊断 |
| `kdniao-in-transit.json` | 在途映射、轨迹倒序、请求含 `RequestType=8002` 与签名 |
| `kdniao-no-trace.json` | 「无轨迹信息」→ `NO_TRACE` |
| `kdniao-empty-traces.json` | `Success=true` 但无轨迹节点 → `NO_TRACE` |
| `kdniao-error.json` | 单号不存在 → `UPSTREAM_ERROR`（与无轨迹区分） |

其余覆盖：配置读取与超时区间、承运商与核验字段映射、状态码表、HTTP/JSON/结构失败、两类超时与不重试、四类前置拒绝均为零出站、双供应商签名口径锁定。

未覆盖（无法离线验证）：真实供应商响应形态、签名是否被供应商接受、限流、鉴权与数据隔离、页面展示。

## 真实联调缺项

集成前必须逐项关闭，关闭前保持「联调未通过」：

1. 首发供应商与授权套餐：供应商、试用/正式报价、计费口径、QPS 与日/月额度、成本上限。
2. 凭据与注入方式：`SENCHE_TRACKING_PROVIDER`、`SENCHE_TRACKING_ENABLED`、`SENCHE_TRACKING_TIMEOUT_MS`、`SENCHE_TRACKING_KUAIDI100_CUSTOMER` / `_KEY`、`SENCHE_TRACKING_KDNIAO_EBUSINESS_ID` / `_APP_KEY` 的实际值、凭据管理员与测试云环境。
3. 首批承运商与核验字段：覆盖范围、运单来源、手机号/商家编码的合法来源、最小传输字段、可见性与留存期限。
4. 真实对照运单：首批承运商各至少一票可查样本，覆盖在途、签收、无轨迹与异常。
5. 签名口径沙箱核对：快递100 对 `param` 原文签名；快递鸟对 URL 编码后的 `RequestData` 签名（现实现按官方示例口径，需沙箱确认）。
6. 状态码与「无结果」语义核对：快递100 `500` 判无轨迹、`404/600/601` 等其他返回码的归类，快递鸟 `Reason` 文案与 `ReasonCode` 取值。
7. 出站网络：云函数出口地址、供应商域名与访问策略，是否需要固定出口或白名单。
8. 限流存储：跨实例原子额度、同票租约、失败时停止出站，以及 `retryAfterSeconds`。
9. 运行时：云函数 Node 版本与 `http` 传输实现（本批只定义注入契约，未实现真实传输）。
10. 展示与口径：页面「快递状态」「查询时间」「最近物流更新」与 CDPF-15、CDPF-19 联验。
11. 权限与隔离：越权零出站、查询中撤权、权限判定复用位置（属集成批次的 `handler.js` 改动）。
12. 交付：部署授权、独立 PR 与 SHA、脱敏渠道对照记录。

## 与其它任务的边界

- 未改 `pages/sample-detail/`、`services/warehouse-api.js`、`cloudfunctions/sencheWarehouse/handler.js|index.js|warehouse.js`、`cloudbaserc.json`，不与 CDPF-17（集成）、CDPF-19（详情入口）、CDPF-24（云仓库连接）改动重叠。
- 新增的 `tracking/` 目录只被本批测试引用；若与 CDPF-28 的云函数 TypeScript 迁移批次重叠，由集成时按批次口径转换，本轮不预置 TS 结构。
- 回退方式：删除 `cloudfunctions/sencheWarehouse/tracking/`、`tests/tracking-adapter.test.js` 与 `tests/fixtures/tracking/` 即回到基线，现有功能不引用该模块。
