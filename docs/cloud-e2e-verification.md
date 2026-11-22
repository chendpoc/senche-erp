# 样品仓储真实云端 E2E 设计与运行记录

## 当前结论

- 本 PR 只交付 E2E 测试资产，依赖应用基线 PR 中的云函数目标配置和 `getTarget` 只读接口。
- 当前没有可核对的隔离目标配置和测试账号，**未运行新的真实云端 E2E**，也没有部署函数、修改权限或写入云端业务数据。
- 本地目标拒绝、快照/diff、脱敏和既有业务回归可以验证；这不等于真实 UI 链路通过。
- 旧运行 `E2E-20261123-0302` 缺运行前快照与原始权限错误，其隔离与权限结论不可复核，不作为本次任何结论的依据。旧运行的客户端直读、未影响其他数据等声明均为**未验证**，不补拍、不倒填。
- 允许评估代码合入不代表批准业务启用、部署或生产使用；本 PR 与应用基线均不构成业务验收。
- 原 Notion 是产品正文唯一位置，本 PR 不保存 `CDPF-7-master-prd.md` 或其他 PRD 副本。

## 已知业务缺口

- CDPF-9：收货页预填待收量并预选库位，全选确认可能把未到货记成全收。
- CDPF-10：人员加入依赖手抄 OpenID，缺邀请、待加入核对及停用前待移交清单。
- CDPF-11：未选类型时重复新建同名类型合集，导致库存与编号分叉。
- CDPF-12：结案后补收、超收及合计实收/当前未补足口径尚未实现，业务规则仍需确认。

CDPF-9 与 CDPF-11 的修复及对应验证排优先。上述缺口均有独立议题跟踪；在修复和业务确认前不得把基线代码评审或测试资产合入解释为对应流程可用。尚未与业务确认的现场绕行方式不写成正式规则。

## 两个独立的验收门

**门 A：测试资产可合入。** 要求无默认共享目标；启动即拒绝缺字段、共享主目标和无法证明的目标；运行中小程序的实际 AppID、环境、函数与该函数服务端集合/文档必须全部一致；本地单测和静态检查通过；文档如实记录旧证据缺失和当前未运行；基线 PR 先合入。门 A 不要求真实 E2E 已通过，也不构成业务验收。

**门 B：可宣称真实 E2E 通过。** 要求在获准的隔离目标中使用可用测试账号，保存启动 manifest、运行前完整快照及目标指纹，运行后按实体 ID 全量 diff，原始证据（包括失败运行）入库，同一场景完整跑通并连续两次复现。门 A 合入不等于门 B 达成，当前门 B 未达成。

## 实际写入方目标门禁

应用原有默认行为不变：未配置部署环境变量时，云函数仍写 `senche_warehouse/main`。E2E 不接受这个默认值，也不接受只修改脚本变量、读取磁盘配置或另调一个声明目标作为隔离证明。

运行前必须显式提供：

| 环境变量 | 含义 |
|---|---|
| `SENCHE_E2E_FUNCTION` | 被测云函数名 |
| `SENCHE_E2E_ENV_ID` | 已登记的 CloudBase 环境 ID |
| `SENCHE_E2E_COLLECTION` | 独立测试集合 |
| `SENCHE_E2E_DOCUMENT` | 独立测试文档 |
| `SENCHE_E2E_EXPECTED_FINGERPRINT` | 上述四元组的 SHA-256 指纹 |
| `SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS` | 获准目标指纹白名单，JSON 数组或逗号分隔 |
| `SENCHE_E2E_RUN_ID` | 唯一 `E2E-...` 运行编号，无默认值 |
| `SENCHE_E2E_WRITE_ACK` | 固定确认值 `WRITE_ISOLATED_TEST_TARGET` |
| `SENCHE_E2E_APPID` | 被测小程序 AppID |
| `SENCHE_E2E_IDE_CONFIG` | 本机 `wechatide -c` 配置名 |

目标指纹由 `tests/e2e/target.js` 对按 `collection`、`document`、`envId`、`functionName` 键排序后的 JSON 计算。可在本地用下面的命令生成，不要把凭据放入命令或配置：

```bash
node -e 'const { fingerprintTarget } = require("./tests/e2e/target"); console.log(fingerprintTarget({ functionName: "sencheWarehouseE2E", envId: "isolated-env", collection: "e2e_warehouse", document: "cdpf-8" }))'
```

预检顺序：

1. `resolveTarget()` 拒绝缺字段、错误确认值、无效 run ID、共享 `cloud1-d1gwqdgc1e2160a77/senche_warehouse/main`、指纹不符或白名单外目标。此阶段不启动云端调用。
2. 启动即在 `docs/e2e-runs/<runId>/manifest.json` 写入运行编号、目标指纹、命令、代码提交、可复核工程别名、`startRevision: null` 和 `exitCode: null`。
3. 通过 `automation_evaluate` 在运行中应用执行 `wx.getAccountInfoSync()` 和 `services/cloudbase.initialize()`，读取实际 AppID、初始化状态、环境和函数名。AppID 必须等于 `SENCHE_E2E_APPID`，环境和函数必须等于声明目标；任何不一致都在服务端目标调用、快照、权限探测和 UI 写入之前停止。
4. 沿上一步运行中应用的实际函数和环境调用 `getTarget`，核对该函数从部署配置及微信上下文返回的函数名、环境、集合和文档。四元组指纹必须与声明完全一致；缺字段、非管理员、旧函数没有该接口、目标不符或返回共享主目标都立即停止。
5. 只读查询上述已核对目标的一份文档。目标文档必须已经完成初始化并含有效 `revision`、`payload` 和仓库状态，测试账号必须是该文档内启用的管理员；仅有 revision 0 的 bootstrap 文档不足以建立运行前快照。缺此前置即停止，不由 E2E 脚本补建或初始化。
6. 在任何脱敏之前对原始目标文档执行 run ID 冲突检测，再保存运行前快照和 `startRevision`。不能用一次主文档读取推断隔离，也不读取其他环境、集合或文档。
7. 客户端直读显式调用 `wx.cloud.database({ env: SENCHE_E2E_ENV_ID })`，确保权限反证与已核对目标使用同一环境。预检全部完成后才进入 UI 操作；失败清理也只对预检通过且脚本已登记的成功创建样品 ID 执行。

云函数部署变量为 `SENCHE_WAREHOUSE_FUNCTION`、`SENCHE_WAREHOUSE_COLLECTION` 和 `SENCHE_WAREHOUSE_DOCUMENT`，客户端不能传参切换服务端集合或文档。`getTarget` 仅允许启用的管理员调用，revision 0 预检不会初始化写库。修改代码或变量后需由负责人另行部署，E2E 脚本不会部署。

## 测试范围内快照与 diff

快照仅来自已核对的测试文档，保留 `revision`、成员哈希映射以及完整 `state`，包括在用和归档样品、类型、单件、包裹、收货、异常、货架、日志、命令、请求记录和序号。成员资料只保留 `id`、`role`、`active`，不收集姓名、手机号、昵称、头像或部门。

`prepareSnapshot()` 在内存中计算内容摘要，再在落盘前脱敏。`diffSnapshots()` 按实体 ID 对比前后快照，报告创建、修改和删除；`registerRunEntities()` 只登记本 run 样品及其关联类型、包裹、收货、单件、异常、日志、命令和请求记录。任何未登记的既有实体变化、无关新增或删除都会使运行失败。最终为零在用、零库存不是隔离或清理完成证明。

清理按 `created` 中实际登记的成功样品 ID 查询并处置其仍在库的单件，再软归档样品，不按名称前缀批量处理。样品和单件记录仍保留为归档/处置历史，类型、包裹、收货、异常、日志、命令和建档请求也不会删除；多次运行会在同一文档留下这些残留并继续占用容量。运行中的并发业务变化不能被自动归入本 run；遇到未登记 diff 应停止并人工核对，而不是忽略。容量触顶及仅控制台恢复的限制由 CDPF-16 独立跟踪，本轮不实现日志或命令迁移。

## 脱敏证据与中断记录

证据输出到 `docs/e2e-runs/<runId>/`：

- `manifest.json`：启动即创建，保留可复核工程目录别名，结束更新状态、退出码、起止时间和 `startRevision`。
- `before-snapshot.json`、`after-snapshot.json`、`step-NN-snapshot.json`：已脱敏的测试目标快照。
- `snapshot-diff.json`：实体级前后差异及未登记变化。
- `result.json`：实际运行目标、步骤、revision、已登记样品 ID、客户端直读原始 `errCode`/`errMsg`、清理结果、中断及失败信息。

OpenID、token、Cookie、授权头、姓名、联系方式、部门、本机用户名和路径在写文件前递归脱敏。样品 `name` 与日志 `sampleName` 使用同一字段口径脱敏；run ID 冲突检测固定在此之前对原文执行。敏感字符串使用仅本次运行内存持有的随机盐做不可逆哈希，盐不写入证据；同一运行内仍可比较前后值。工程别名不是本机路径，不做哈希，便于复核。截图只在确有必要时人工检查并脱敏后附加，脚本不自动收集其他业务页面或人员信息。原始敏感材料不提交。

普通异常通过 `finally` 记录失败并按已登记 ID 尝试清理。SIGHUP、SIGINT、SIGTERM 会尽量同步写入 `status: interrupted`、信号、退出码和当前已登记样品 ID 后退出，不执行自动云端清理。SIGKILL、进程崩溃或机器断电无法保证写入终态，启动 manifest 可能停留在 `running`，也不能保证任何清理已经执行；中断后必须依据证据人工核对目标文档。

旧权限布尔值不能区分“文档不存在”和“无权限”。新运行只在已证明测试文档存在且管理端可读后执行客户端直读，保存原始错误码、错误信息、目标指纹和代码提交；只有明确权限错误才能判定拒绝访问，其他结果继续标为未验证。

## 自动化驱动与可重复性

- 页面元素使用微信开发者工具自动化点击、输入和读取；原生弹窗使用 macOS CoreGraphics 真实鼠标键盘事件。两类驱动不混称。
- 页面原生坐标点击前断言当前路由；弹窗点击或键盘输入前通过 macOS Accessibility 断言预期弹窗文本。未确认身份就停止，不盲点、不重复提交；点击后读回页面和云端状态。
- 需要 macOS、Swift、微信 Nightly 开发者工具、已配置的 `wechatide`、有效登录态、辅助功能和自动化权限。`SENCHE_E2E_PROJECT`、`SENCHE_E2E_WECHATIDE`、`SENCHE_E2E_DEVTOOLS_APP`、`WECHAT_WINDOW_TITLE` 可覆盖本机路径和窗口配置，不包含默认个人配置名。
- 当前脚本尚未在新的安全门禁下执行真实 UI 全链路，不能称为可重复或全绿。门 B 要求连续两次完整通过。

## 本地验证

```bash
node --test tests/*.test.js tests/e2e/*.test.js
node --check tests/e2e/target.js
node --check tests/e2e/evidence.js
node --check tests/e2e/cloud-ui.e2e.js
swiftc -typecheck tests/e2e/macos-ui.swift
```

另用无配置启动和共享主目标配置验证脚本在云端调用前拒绝。运行目标单测覆盖“声明目标正确、页面实际环境不同”时云函数调用和 UI 写入均为零。所有测试均为本地纯函数、微信运行时 mock、既有页面 harness 或云 handler 测试，不冒充真实 UI 运行。

## 未实现、未运行与覆盖缺口

- **未实现**：独立移位、借出/归还、完整领用闭环、导出。现有“消耗”不能冒充完整领用。
- **未做真实 UI 运行**：短收结清、未知包裹认领、人员交接停用、图片上传、跨账号买手与停用权限、收货请求重放。
- **环境未就绪**：可核对的隔离目标配置、已初始化目标文档及管理员测试账号未提供，因此新真实运行、原始权限错误和连续两次复现均未完成。
- **结构风险**：现版仓库为单文档、384 KiB 上限和 revision 条件更新，适合试点；容量触顶后所有写入被拒绝，当前只能由管理员在控制台人工核对并修改文档恢复，详见 CDPF-16。不能据此证明多仓或大规模并发能力。

这些缺口不阻塞安全且如实标注的测试资产进行门 A 评审，但也不能据此宣称门 B、业务启用或完整产品验收通过。
