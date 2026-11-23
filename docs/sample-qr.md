# 样品二维码展示组件（CDPF-25 第一片）

`components/sample-qr/` 是可复用的样品二维码展示组件：输入服务端下发的不透明
`payload`，输出可扫描的二维码画布；空码和渲染失败各有独立状态，失败可单独重试。
它不取数、不解析业务含义、不做权限判断，也不改任何既有页面。

本轮没动共享文件：云函数、样品详情/快查接线、路由、权限、数据迁移仍由
[CDPF-17](mention://issue/01a2061e-45b6-7932-b8f1-50dd3884cc1a) 统一落地。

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

- **payload 不透明。** 组件只判断空值和容量，不校验前缀、长度或格式。方案约定的
  `SENCHE:SQ1:<32 位小写十六进制>` 只出现在合成测试数据里；真实发码仍由服务端负责。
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
npm --prefix tools ci                    # jsQR 只用于测试期解码验证
node --test tests/sample-qr.test.ts      # 业务回归入口也覆盖它，见 docs/code-style.md
```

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

## 缺口与后续最小接线

1. **小程序侧还没有 TypeScript 编译开关。** `project.config.json` 的
   `setting.useCompilerPlugins` 目前是 `false`，开发者工具不会编译 `.ts`。接入时需要在
   该配置加上 `"typescript"`，或在 CDPF-28 的构建约定里统一处理。这是目前唯一挡住
   「在模拟器里看到二维码」的**共享配置**前置条件，由 CDPF-17 决定改在共享配置还是等
   CDPF-28。组件侧的另一条前置条件（vendor 库必须用文件级 require）已在组件里修好，
   见「适配函数」一节。适配函数与组件同文件的原因也在此：跨文件 `.ts` require 在开发者
   工具和 Node 里解析规则不同，等编译约定定下来再拆文件更稳。
2. **类型检查尚未接入。** 仓库还没有小程序的 `tsconfig.json` 和 `miniprogram-api-typings`，
   所以 `Component`/`wx` 只在文件内做了窄声明；类型检查随 CDPF-28 的云函数迁移一起接。
3. **页面接线未做。** 样品详情的「样品码」弹层现在仍是 `t-icon` 占位（
   `pages/sample-detail/index.wxml`）；CDPF-17 接线时把它替换为
   `<sample-qr payload="{{qrPayload}}" />`，并在弹层打开时调用服务端的
   `getOrCreateSampleQr(sampleId)` 取 `payload`。组件本身不需要改。
4. **发码接口与权限不在本轮。** `sampleQrTokens` 映射、`getOrCreateSampleQr`、
   `resolveCode` 扩展和历史按需补齐都属共享云函数，按方案由 CDPF-17 串行落地。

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
