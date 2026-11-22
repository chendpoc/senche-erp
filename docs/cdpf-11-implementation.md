# CDPF-11 防重复建档修复 · 实施记录

实现依据：CDPF-11 方案修订 `9cb940e`（已独立审读通过）、PR #5 首次审查 `01a20564-73f4` 的逐项裁定（Mika 收敛）。基线 `main@4d48cf0`；整改提交追加在原 PR 分支 `agent/ds/cdpf-11-duplicate-create` 之上，保留原提交历史。

本轮只做代码与本地验证：未部署云函数、不改权限、不写云端业务数据、不迁移或归并历史数据、不实现人员与补收能力。

## 改动范围

| 位置 | 内容 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/warehouse.js` | 规格档案的规格、归档、可见范围与共享可用性判定；新建档案必填可辨认规格；`updateType` 管理入口；`resolveCode` 不再扩大私有档案可见范围 |
| `cloudfunctions/sencheWarehouse/handler.js` | 建档意图协议、候选核对（签名令牌）、版本化指纹、封存与本人查询两个新 action、封存额度与整文档预警、记录形状精确判定、判定顺序、旧入口开关、能力标识 |
| `services/warehouse-api.js` | 新 action 接线、未决槽的本机索引与范围隔离、离线只报告存在、冻结内容只允许在「服务端确认零写入」后改写 |
| `pages/sample-form/index.js`、`index.wxml` | 默认未选、显式新建（含可辨认规格）、候选核对、原号查询／重放／结束、账号与仓库范围隔离、旧版云函数能力拦截 |
| `pages/samples/index.wxml` | 类型合集库存显示规格与「已归档」 |
| `tests/cloud-create-request.test.js` | 云函数协议、两种 CAS 胜序、额度与零写入、档案资格／规格／令牌绑定／坏形状／判定顺序／旧入口开关 |
| `tests/create-request-client.test.js` | 页面 + 真实云函数（本机内存文档）端到端：槽位范围、账号切换、换仓、冻结内容、候选、重放、封存、离线 |
| `tests/cloud-warehouse.test.js`、`tests/mock-api.test.js`、`tests/pages.test.js` | 既有用例补可辨认规格，断言不变 |
| `tests/e2e/cloud-ui.e2e.js` | 真实 UI 建档入口改为先显式选「＋ 新建规格档案」并填写规格，意图未生效即失败 |

## 协议

- 新增寄样：`saveSample(fields, '', requestId, { intent, review })`。`intent` 为 `useExisting`（必须带有效 `typeId`）或 `createNew`（不得带 `typeId`，必须填写 `spec`）。意图放在 `args[0]` **之外**，旧摘要仍只对 `args[0]` 取值，旧成功记录因此仍可按原字段回放。
- 旧客户端：显式选了**有权且未归档**的已有档案仍可提交；空 `typeId` 不再隐式新建，返回「请升级小程序」。兼容期开关 `SENCHE_LEGACY_CREATE=block` 可停写旧入口，无需改代码重发。
- 处理顺序固定：校验成员与编号 → 按原号定终态（封存／残缺／成功）→ 再校验本次意图形状 → 最后做新提交的授权、字段与候选校验。原号已是终态时，坏意图形状不会把它变成 `ACTION`。
- 记录形状：新成功 `{status:"committed",digestVersion:2,digest,id}`；旧成功 `{digest,id}`；封存 `{status:"rejectedFinal",reason:"closedBeforeCommit"}`（不含 `digest`/`id`）。`digestVersion` 只认精确的 `2`；`digest`/`id` 必须是符合正则的字符串；**缺键才算没有记录**，`null` 等坏值一律按「无法核实」拒绝，不进入覆盖路径。
- 结构化状态：`committed{id,canOpen}`／`rejectedFinal`／`pending`（含 `reason:"unverifiable"`）／`needsReview{candidates,reviewToken}`。仅新协议可见；旧客户端命中封存仍是 `CONFLICT`。
- 新 action：`getCreateRequestResult`（`READS`）与 `sealCreateRequest`（`WRITES`，自带 CAS 分支），在通用 `api[action]` 与隐式初始化分支之前分流；未初始化时两个 action 都返回 `SETUP`，不建 payload、不推 revision。
- 封存额度：单条 256 字节、每成员 32 条、每仓库 128 条、整文档 384 KiB；先查原号再测，CAS 重读重测。任一项不足回 `pending/CAPACITY`，业务与 revision 零变化、原号保留、不得换号。CAS 耗尽回 `pending/CONFLICT`。达到成员／仓库封存条数 75% 与整文档字节 75% 各记一条指标（`SEAL_QUOTA_75`、`PAYLOAD_QUOTA_75`），指标不含业务字段。
- 指纹：稳定字段序与规范化（去空白、件数转数字、列表规整），含意图、`typeId` 或新档资料（名称、分类、规格、品牌、件数及其余保存字段），以及候选快照摘要；不含库存动态数。

## 规格档案与候选

- 档案新增 `spec`（可辨认规格，自由文本）、`category`、`archived`、`visibility`（`public`/`private`）、`ownerId`。历史档案缺字段时按「规格未登记、未归档、公开」处理，`validateState` 只校验已存在字段的类型。
- 共享可用性只有一个判定函数（`typeVisible`／`typeSelectable`），快照、候选、直接选用与扫码共用：管理员见全部；其余人见公开档案、本人档案、本人已有寄样所属档案；归档档案对新寄样不可选，但既有寄样、类型编号、扫码与库存归属照常。
- 新建档案写 `spec`、`category`、`ownerId`、`visibility:'public'`、`archived:false`，且服务端强制要求可辨认规格；档案分类优先取档案自存分类，历史档案按**未归档**寄样推导。
- 候选行含 `id/name/code/spec/category/archived/selectable/availableQuantity`（可用＝已上架可交付单件）；无权档案不进候选、不影响提示，直接选用时与「档案不存在」同一提示，避免借错误文案暴露私有档案。
- `reviewToken` = HMAC-SHA256(密钥, `{v:2, key:userId:requestId, profile, rows}`)：绑定**本次成员与原号**、**规范化新档资料**（名称／分类／规格／品牌）与**当次有权候选快照**（ID、辨认字段、可选资格，不含库存数）。候选新增、消失、归档、权限变化或资料变化（含候选清空）都会使令牌失配，服务端回 `needsReview` 并零写入。密钥取 `SENCHE_WAREHOUSE_SIGNING_KEY`，未配置时退回本构建派生的默认值（仅供本机与隔离环境验签，生产必须配置）。
- 档案归档／可见范围由管理员 action `updateType(typeId, {archived?, visibility?})` 修改；本期不提供界面入口，界面只按可选资格过滤并标注「已归档」。

## 客户端

- 新增寄样默认未选；picker 只列可选用档案（当前编辑寄样的原档案仍显示），末项为「＋ 新建规格档案」，二者互斥；新建必填名称、分类与可辨认规格。
- 提交前同步写未决槽（原号、协议、意图、核对凭证、已解析附件 ID 的冻结参数与阶段）；写盘失败即不发送。同一范围只允许一个未决请求，旧号未终结前不换号。
- 槽按 `AppID + 环境 + 工作区 + 成员 + 账号` 隔离，另有本机索引支持**离线只报告存在**：离线或身份未确认时页面不展示原号与冻结内容，不发送提交、重试、封存。
- 联网确认身份后**只读取与本次范围完全匹配的槽**；其他账号／工作区的槽只提示存在，绝不代其提交、重试、封存或清理。核实、重放、封存与清理都用槽自己记录的固定范围（不再依赖「最近一次使用」这类可变范围）。
- 槽记录必须是当前协议、合法原号、完整冻结参数才可重放；缺协议／缺归属的旧槽转人工核对并阻止重复提交，不当成已拒绝重建。
- 先查原号：`committed` 直接处理原寄样（按当前权限判断可否打开）；`rejectedFinal` 清槽可重填；`pending` 由用户选择原样重放或结束原提交；无法核实则要求联系样品间。
- 冻结内容只允许在**服务端确认本次调用零写入**（`needsReview`）后改写；已发出且终态未知时，改内容或改意图会被本机拒绝并要求先核对原号。重放只用冻结参数，候选变化时只允许「确认是不同款或规格后继续新建」，改选档案必须先结束原提交。
- 封存返回 `committed`（建档在竞争中先赢）时立即按当前权限打开原寄样，不再提示「仍未结束」。
- 旧版云函数没有 `workspace`／`createProtocol`：页面在**上传附件之前**就拦截并提示暂停建档，保留未决槽，不退回隐式新建。

## 兼容矩阵（按代码实际行为）

| 小程序 × 云函数 | 实际行为与结论 |
| --- | --- |
| 旧 × 旧 | 旧行为：空 `typeId` 可隐式建档；只对同号同字段重放。 |
| 新 × 旧 | 旧快照无 `workspace`／`createProtocol`，页面在上传附件前拦截建档；已有冻结号时只读查询返回 `ACTION`，客户端保留原号并停止。安全退化是**暂停建档与恢复**，不会忽略错误回到隐式新建。 |
| 旧 × 新 | 旧客户端显式带有效 `typeId` 仍可新增（`useExisting` 分支）；空 `typeId` 提示升级，不再隐式新建；旧端没有本人查询与封存，无法读到自己原号的终态。需要放开时只能用 `SENCHE_LEGACY_CREATE=block` 停写旧入口，不能靠旧端恢复。 |
| 新 × 新 | 具备查询、封存、结构化终态、冻结内容与范围隔离；账号切换、换仓与切回后的恢复由槽范围保证。 |

## 发布／回滚（仅方案，本轮不部署）

1. 先发布新版小程序：服务端能力标识缺失时新版会**主动暂停建档**，因此客户端先行是安全的；旧云函数忽略第 4 个参数这一事实不能再被当作兼容保证。
2. 再发布云函数：启用意图校验、候选令牌、查询与封存。配置 `SENCHE_WAREHOUSE_SIGNING_KEY`。
3. 观察窗口：建档零重复、`pending/CAPACITY`、`pending/CONFLICT`、`needsReview` 后是否都被显式核对、`SEAL_QUOTA_75`／`PAYLOAD_QUOTA_75` 指标到人。
4. 灰度结束后置 `SENCHE_LEGACY_CREATE=block` 停写旧入口。
5. 回滚只回云函数时：服务端会失去 `getCreateRequestResult`／`sealCreateRequest`，新版客户端拿到 `ACTION` 后保留原号并停止，**同时在回滚窗口内暂停建档**；已产生的终态与未决槽必须保留，兼容服务恢复后再由本人查询收敛。旧函数读新成功记录仍是 `CONFLICT`，旧摘要冲突不足以恢复业务，不能当作回滚路径。

## 已知边界（未实现，需评审或业务确认）

- 封存额度是设计限额，没有云端容量实测；成员／仓库额度不回收，耗尽后「改稿换号」只能走人工容量处置（指标与处置 owner 待业务启用前置）。
- 规格档案的可见范围目前只有数据字段与管理员 action，没有界面入口；部门级共享规则未定义。
- `reviewToken` 能证明签发方、所属请求与原号、当次资料与候选快照一致，但不能证明「人真的读过候选行」。
- 候选「可用件」沿用现有口径（已上架且未处置单件）；「允许交付」尚无独立字段。
- 历史同名档案、单件、编号与标签不归并、不改挂。

## 本地验证（可重复）

```bash
node --check cloudfunctions/sencheWarehouse/handler.js
node --check cloudfunctions/sencheWarehouse/warehouse.js
node --check pages/sample-form/index.js
node --test tests/*.test.js          # 106 项全通过
node --test tests/e2e/*.test.js      # 13 项全通过
git diff --check
```

覆盖到的关键项：空 `typeId` 不再隐式建档；显式选用沿原档案且扫码归属不变；同名候选提示零写入；候选变化后重新提示；**确认令牌绑定成员、原号、规格与候选集合**（换规格／换人／换号／候选清空都重新核对）；意图混用与缺规格拒绝；同号同内容回放、异内容冲突；旧记录在新协议下回放；旧在途函数读到新成功记录得 `CONFLICT`；**未知指纹版本、`id:null`、`null` 条目均报无法核实且不可覆盖**；终态先于新意图形状；`READS` 不初始化；成员命名空间隔离；封存只追加终态且业务零变化；重复封存不推 revision；封存后同号拒绝；两种胜序（封存先赢→旧提交拒绝；提交先赢→封存回放原寄样）；成员／仓库／文档容量拒绝零写入；CAS 耗尽的结构化冲突；**归档档案不得新选而既有寄样与扫码照常**；**私有档案不进快照、候选、错误文案**；快照下发 `createProtocol`；旧入口开关停写；页面级：槽位范围、账号切换不代提交且切回可恢复、同环境换仓不打开、写盘失败不发送、冻结内容仅零写入后可改写、同号候选复用不换号、原号重放、响应丢失不重复建档、结束后可换号、封存遇 `committed` 直接打开原寄样、离线只报告存在、无规格拒绝、归档与私有档案在表单不可选。

## 未运行项

- 真实小程序 UI 与真机：候选面板、断网／弱网时序、真实跨账号与跨设备恢复。
- 真实云端容量与 384 KiB／条目额度的实测；仅用构造文档验证拒绝路径。
- 云函数部署、灰度、签名密钥配置与线上观察；权限配置改动。
- 旧版本客户端（已发布版本）与新云函数的真实兼容回归；E2E 真实 UI 脚本本轮未执行（只改了入口）。
