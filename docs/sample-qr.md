# 样品二维码：组件、发码与接线（CDPF-25）

`components/sample-qr/` 是可复用的样品二维码展示组件：输入服务端下发的不透明
`payload`，输出可扫描的二维码画布；空码和渲染失败各有独立状态，失败可单独重试。
它不取数、不解析业务含义、不做权限判断。

本轮已按已审方案把这四段接起来：服务端发码与解析（`cloudfunctions/sencheWarehouse`）、
客户端取码入口（`services/warehouse-api.js`）、详情弹层（`pages/sample-detail/`）、
快查页扫码分流（`pages/sample-query/`），并启用已实测过的 TypeScript 编译开关。
真机验收仍待 CDPF-17 的同版候选，结论也只在模拟器与离线回归范围内成立。

## 服务端契约

码面只编一个不透明令牌：`SENCHE:SQ1:<32 位小写十六进制>`。令牌是服务端 128 位随机数
（`randomBytes(16)`），提交前核对同仓唯一；映射留在仓库文档顶层的可选
`sampleQrTokens: { [sampleId]: token }`，与 `state` 并列。快照、详情常规回包、建档回执
与日志都不带令牌——`getSnapshot`/`getSample` 投影的是 `state`，映射不在其中。

| 动作 | 语义 |
| --- | --- |
| `saveSample`（新建分支） | 与 `createRequests` 同一次 `revision` 提交里发码：码和登记记录同生。重放已在终态提前返回，不会重复发码。 |
| `getOrCreateSampleQr(sampleId)` | 详情弹层按需取码。有码即返回 `{payload, created:false}`，**不写库、不涨 revision**；缺码才补一次并 `created:true`。 |
| `resolveCode(payload)` | 扫码入口。新码按专用前缀与完整格式先处理，命中返回 `{kind:'sample', sampleId}`。 |

三个动作共用同一条档案可见规则（等同 `getSample`：不存在、或已归档且非管理员，均不返回
档案）。错码、坏码、不支持的版本一律「查无可见记录」，**不落回**旧编号、单件、类型、货架
或人员邀请流程；`resolveCode` 只读，不写库、不写 `logScan`。跳转后 `getSample(id)` 再按
当前权限取最新详情，所以权限撤销后旧码也打不开。

历史补齐是**按需幂等**：第一次打开码面才补映射，沿用同仓 CAS；两台设备同时首次打开时
只有一次提交能赢，输的一方重读赢家值，返回同一个码、仓库只多一个映射。样品编号被新记录
复用时，`mintSampleQr` 覆盖该编号的旧令牌，旧纸签不再指向新样品。状态变更（寄出、签收、
出库、物流更新）只改 `state`，不碰映射，所以纸签全程不换码。

离线演示种子（`scripts/demo/`）就按「上线前的历史文档」生成：样品都在，没有
`sampleQrTokens`。这样种子仍可重复生成（服务端发码是随机的，留在种子里的令牌会让两次
生成不同），演示/彩排也走真实的按需补码；种子不含任何固定令牌，需要预打印纸签时先在
详情弹层逐个取码。生产发码未因此改动，仍由 `randomBytes(16)` 现场生成。

落地形态：`cloudfunctions/sencheWarehouse/handler.js` 新增 `getOrCreateSampleQr` 与
`resolveCode` 的新码分支，并在建档提交处发码。回滚到旧版云函数时整份 `payload` 会被旧版
重写，但顶层 `sampleQrTokens` 原样保留（`tests/legacy-interop.test.js` 钉住这一点）；
旧版解析不认识新码，恢复新版后原纸签照常——这是文档化的回滚窗口。

## 接线位置

| 位置 | 改动 |
| --- | --- |
| `pages/sample-form/index.js` | 服务端确认建档成功后跳到对应详情页，带上 `saved=created`。核实原提交已成功时复用这个入口。 |
| `pages/sample-detail/index.{js,wxml,json}` | 新建成功后，详情首次读取成功即打开「样品码」。编辑、扫码或从列表进入时可手动打开。弹层调用 `getOrCreateSampleQr(this.id)`，组件按返回的 `payload` 绘制；取码失败可在弹层内重试。 |
| `pages/sample-query/index.js` | 新码走 `resolveCode`，命中直达 `/pages/sample-detail/index?id=…`，不受当前筛选与快照限制；坏码与无权留在快查页。 |
| `services/warehouse-api.js` | 动作表加入 `getOrCreateSampleQr`。 |
| `services/mock-api.js` | 本地原型没有随机数来源，按样品编号**确定性**派生同一形状的令牌（不是安全随机、不落库），并让原型的 `resolveCode` 按同一规则解析，离线预览里码与扫码才自洽。 |
| `project.config.json` | `setting.useCompilerPlugins` 由 `false` 改为 `["typescript"]`，即 36.6.0 上实测通过的最小配置（`.ts` 在内存里编译，不产出 `.js`，无 `tsconfig.json`），一行可回退。 |

## 组件接口

`components/sample-qr/index.json` 只声明 `component: true`，没有 `usingComponents`，
样式和加载不依赖 TDesign。

| 属性 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `payload` | String | `''` | 服务端下发的不透明 payload。空串或纯空白视为尚未发码。 |
| `size` | Number | `220` | 组件边长（px）。小于 64 按默认值处理，绘制按整模块对齐。 |
| `errorCorrection` | String | `'M'` | 纠错级别 `L`/`M`/`Q`/`H`，未知值退回 `M`。 |

`data.status` 是唯一需要外部读取的状态：

| status | 界面 | 触发条件 |
| --- | --- | --- |
| `empty` | 「样品码待生成」 | `payload` 为空、纯空白、`null` 或 `undefined` |
| `ready` | 二维码画布 | 编码并绘制成功 |
| `failed` | 「二维码暂不可用」+ 失败原因 + 重试 | 编码超容量、画布未就绪、画布不可用、尺寸不足 |

失败态显示 `data.message`，重试入口是组件内的 `bind:tap="retry"`，也会调用同一个
`scheduleRender()`。每次渲染带一个令牌，迟到回包和重试前的旧结果直接丢弃，不会把
失败态改回就绪态。

### 非就绪态会显式清屏

进入 `empty` 或 `failed` 时组件会清空画布位图（`clearCanvas`），而不是只把 canvas
设成 `.is-pending { opacity: 0 }`。这是模拟器实测出来的：微信开发者工具 36.6.0（基础库
3.18.0）里，已绘制的 canvas 内容压在状态面板上层，`opacity` 和 `.state` 的白底都盖不住，
先出码再转空态时上一张码会留在画面上。真机是否同样表现尚未验证，留到 CDPF-17 的同版
真机验收。

清屏用的是最近一次真正落笔的 2d 上下文，不再查一次节点，因此不依赖布局时序；没画过就
跳过，冷启动的空态本来就没有旧码。迟到的绘制回调仍按令牌丢弃，不会在清屏之后把旧码
画回来。

## 适配函数

同一个文件导出适配函数，供页面或其他组件复用（`require('../../components/sample-qr/index.ts')`
在测试里直接用；页面侧接线由 CDPF-17 决定）。它们不依赖 `Component` 之外的小程序能力：

```js
const { encodeSampleQr, renderQr, normalizeSize, QUIET_ZONE, DEFAULT_SIZE } = require('../../components/sample-qr/index');

const result = encodeSampleQr(payload, 'M');
// { status: 'ready', version, moduleCount, quietZone, modules: boolean[][] }
// { status: 'empty', reason: 'invalid_payload', message: '' }
// { status: 'failed', reason: 'invalid_payload' | 'payload_too_long' | 'encode_failed', message }

renderQr(context2d, result, { size: 220, dark: '#000000', light: '#FFFFFF' });
// { status: 'ready', moduleSize, symbolSize }
// { status: 'failed', reason: 'invalid_context' | 'size_too_small', message }
```

- **payload 不透明。** 组件只判断空值和容量，不校验前缀、长度或格式；格式与权限都由
  服务端负责，组件不因此知道样品存在与否。
- **编码复用 `vendor/qrcode`。** 用的是仓库已 vendored 的 qrcode-generator（Kazuhiko
  Arase，CommonJS 改造版），只 `require` 构造函数和 `QRErrorCorrectLevel`。没有手写
  二维码算法，也没有新增运行时依赖。两条 require 必须写文件级路径
  （`../../vendor/qrcode/index`、`../../vendor/qrcode/QRErrorCorrectLevel`）：Node 允许
  目录 `require`（自动走 `index.js`），微信开发者工具不允许，写 `../../vendor/qrcode`
  会在模拟器里报 `module 'vendor/qrcode.js' is not defined`。`tests/sample-qr.test.ts`
  会检查这一点，并确认两条路径都指向真实文件。
- **整模块绘制。** 模块边长取整数，符号四周留 `QUIET_ZONE = 4` 个模块静区（规范要求），
  符号在画布内居中，整块画布先铺浅色底；亚像素缩放会让扫码器误判模块边界。
- **设备像素比。** 组件按 `wx.getSystemInfoSync().pixelRatio` 放大画布再 `scale` 回来，
  高分屏上模块边界仍然落在整数物理像素上。

## 复现

```sh
npm --prefix tools ci                              # jsQR 只用于测试期解码验证
node --test tests/sample-qr.test.ts                # 组件本身：19 项
node --test tests/demo-seed.test.ts                # 演示种子与发码：3 项
node --test "tests/**/*.test.{js,ts}"               # 业务回归入口，见 docs/code-style.md
```

本轮的离线覆盖（按文件）：

| 用例文件 | 覆盖什么 |
| --- | --- |
| `tests/cloud-warehouse.test.js` | 建档即发码且两码不同、令牌不出现在任何常规回包、历史补码幂等（第二次不涨 revision）、两台设备并发首开只落一个映射、寄出与签收后码不变、坏码/未知码/不支持版本不落回旧编号、归档后买手拿不到管理员仍可开、非成员与停用成员两个入口都拒绝 |
| `tests/legacy-interop.test.js` | 旧版 handler 整份重写 payload 时保留 `sampleQrTokens`；回滚窗口内新码解析为无 |
| `tests/sample-query.test.js` | 新码直达详情、旧码兼容、无权与坏码留在快查页、网络重试、离页丢弃迟到回包 |
| `tests/pages.test.js` | 弹层按需取码、失败可重试、迟到回包不覆盖重试结果 |
| `tests/sample-qr.test.ts` | 组件编码与绘制（含 jsQR 反解）、三态清屏、文件级 require |
| `tests/demo-seed.test.ts` | 演示种子两次生成逐字节一致、种子不带码映射、种子里的历史样品首次取码由服务端补发一次并可解析、同一编号在两个世界里补出的码不同（发码仍是服务端随机，不从编号派生） |

`tests/sample-qr.test.ts` 覆盖：空码与非法输入、容量溢出、编码稳定性、定位图案与版本
尺寸、整模块绘制与边界、画布不可用/尺寸不足、失败后重试、迟到回包丢弃，先出码再转空态
或失败态的显式清屏、从空态和失败态恢复出码、迟到回包不会在清屏后把旧码带回来（含同一
回包重复到达），vendor require 必须是文件级路径，以及**用参考解码器 jsQR 把绘制结果还原
成合成 payload**。解码用例按绘制出的 `fillRect` 栅格化，因此同时验证了编码和绘制两步。

jsQR 只装在 `tools/` 的 devDependencies，不随小程序发布；未安装时解码用例带原因跳过，
不会静默通过。

用例源码是 TypeScript，加载组件和用例都需要 Node 的类型剥离能力（仓库 CI 用的 Node 24，
或 22.18 以上）。更早的 Node 会在加载该用例时直接失败（22.13 实测 `ERR_TEST_FAILURE`），
而不是像旧的 JS 版本那样整文件跳过；宁可失败，也不让这组用例被静默漏跑。

## 缺口与后续

1. **真机验收未做。** 本轮只到离线回归与本轮之前的两轮官方模拟器验证（36.6.0，基础库
   3.18.0）。iOS/Android 真机、真实微信身份的权限矩阵、以及关闭/重开功能后原纸签恢复，
   都要在 CDPF-17 的同版候选上做，结论以那批证据为准。
2. **类型检查尚未接入。** 仓库还没有小程序的 `tsconfig.json` 和 `miniprogram-api-typings`，
   所以 `Component`/`wx` 只在文件内做了窄声明；类型检查随 CDPF-28 的云函数迁移一起接。
   编译开关本身已启用（见「接线位置」），两者不是同一件事。
3. **业务回归还没进 CI。** `.github/workflows/quality.yml` 只跑 `check` 与 `test:quality`，
   没有任何业务回归步骤，所以上面这组用例目前在 CI 里不会执行。接线要求（一条
   `node --test "tests/**/*.test.{js,ts}"`、同一作业内装 `tools` 依赖否则解码用例带原因跳过）
   仍挂在 CDPF-28。
4. **离线回归的两个本机现象**（都不在本轮引入，起点提交同样复现）：Windows
   `core.autocrlf=true` 会把 `tests/fixtures/legacy-4d48cf0/*.txt` 检出成 CRLF，使
   `tests/legacy-interop.test.js` 的逐字节断言失败；`tests/e2e/cloud-ui.test.js` 的脚本用例
   找不到 `calls.jsonl`。前者把夹具按 LF 检出即可全通，后者与本改动无关。

## vendored 编码器的许可与上游版本

`vendor/qrcode/LICENSE` 不是「与文件头 MIT 冲突的 Apache-2.0 全文」：第 2–203 行是本仓库的
标准 Apache-2.0 正文，第 204–222 行是追加的第三方声明——QRCode for JavaScript，
Copyright (c) 2009 Kazuhiko Arase，MIT，位于 `./vendor/QRCode`，并说明代码已被改成可在 Node
中运行。MIT 归属在树内有记录，两者不矛盾。该目录在 `feat: init` 就已存在，本轮只复用未修改。

上游是 Kazuhiko Arase 的 `qrcode-generator`（MIT），但这份代码钉不到任何已发布版本：
`npm pack qrcode-generator@{1.0.0,1.0.7,1.1.0,1.2.0,1.4.4,2.0.4}` 都只发单文件 `qrcode.js`，
没有 `QR8bitByte.js`/`QRRSBlock.js` 这类拆分模块；代码特征也自相矛盾（只有 2012-11-21
之前才有的 `.get()`、tab 缩进，却带着 2014-12-08 才加入的 11–40 号版本表）。它是第三方做的
CommonJS 拆分改造，不是某个上游 tag 的副本，报告版本时只能写「上游 qrcode-generator，
改造版未对齐任何已发布版本」。

已知缺陷：`vendor/qrcode/QRRSBlock.js:99-103` 的 15 版 H 级少一个 RS 块组（上游 1.3.0 起是
`[11,36,12,7,37,13]`）。只影响 H 级 195–220 字节：组件走 `typeNumber=0` 自动选版，会从 15 版
跳到 16 版，仍能解码，只是符号略大；强制 `typeNumber=15` + H 才会得到不可解的符号，本组件
不走这条路径。是否改用 `qrcode-generator@2.0.4`（MIT、自带 d.ts）或补一条 vendor 说明，属
CDPF-17 的共享依赖决策，本轮不改 vendor。

真实相机识别取得可见对象后，样品库及快查调用独立的 `recordCameraScan`。服务端重验当前成员、对象种类和可见性，以成员和操作号去重，记录对象、人员、角色和时间。日志不保存二维码令牌。手工输入、预览、未命中和取消均不产生相机审计。审计失败时停在原入口并提示重试。

## 移动端标签导出

样品和货架复用同一标签组件。只在已有有效码面时提供保存 PNG 和打开打印 PDF，文件使用当前对象的名称、编号及原始编码；导出不请求新码。PNG 通过微信相册接口保存，PDF 经系统文档预览及菜单交给打印端。微信返回取消或导出期间切换对象即结束本次交付，不提示已打印。验收含码面静区、内容变化期间的导出、PDF 单页和二维码解码。
