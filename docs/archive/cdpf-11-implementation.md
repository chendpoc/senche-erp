# CDPF-11 防重复建档修复 · 实施记录

实现依据：CDPF-11 方案修订 `9cb940e`（已独立审读通过）、PR #5 多轮独立审查（`01a20564-73f4`、`01a2058c-a749`、`01a205a3-93c1`、`01a205cf-f4c7`、`01a205e3-298f`、`01a205f2-0744`、`01a20623-60fc`）。基线 `main@4d48cf0`；整改提交追加在原 PR 分支 `agent/ds/cdpf-11-duplicate-create` 之上，保留原提交历史。

本轮只做代码与本地验证：未部署云函数、不改权限、不写云端业务数据、不迁移或归并历史数据、不实现人员与补收能力。人员设计稿属另一运行，未混入本 PR。

## 改动范围

| 位置 | 内容 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/warehouse.js` | 档案共享判据拆成「共享依据」与「查阅资格」；新建档案默认共享常量 `NEW_TYPE_VISIBILITY`；`updateType` 管理入口；**寄样视图与货架扫码按同一查阅资格同时脱敏档案关联 ID、档案编号与带档案前缀的单件编号**（`typeFieldsHidden`）；分类只由有权查阅的资料推导 |
| `cloudfunctions/sencheWarehouse/handler.js` | 建档意图协议、逐动作范围校验、写前预核 `reviewCreate`、签名令牌与可信签发、版本化内容指纹、封存与本人查询、停写闸门、记录形状精确判定、判定顺序、旧入口开关、能力标识 |
| `services/warehouse-api.js` | 新 action 接线；未决槽按「范围 + 原号」管理，**一旦落盘就冻结原号与原参数（内容、意图与核对令牌三者都参与比较），只有服务端封存（`rejectedFinal`）或成功（`committed`）才能离开冻结态**，不再有「零写入回包后就地解冻」的通道（`markPendingCreate` 已移除）；**存在性提示只按本机索引回答（`readPendingMarker` 不再逐条打开槽记录），因此编辑页取不到槽内容** |
| `pages/sample-form/index.js`、`index.wxml` | 默认未选、显式新建（含可辨认规格）、**页面打开时确认的归属固定不被回写**、范围变化后整页作废要求重进（作废后切回原账号也不恢复入口）、每次发出前逐动作重确认归属与兼容协议、**回包在消费前重确认当前归属、兼容协议与「仍是发出那一轮」、按动作限定终态形状校验**、写前预核、原号查询／原样重放／结束、停写只挡写入、**待核实区域的独立「核实原编号」「结束原提交」入口**、**同页入口动作串行化**、正式发送后的候选只允许结束原提交、冻结候选行展示、**卸载纳入导航与发送前的有效性判定、卸载后的成功／失败反馈一律静默收敛**（`services/page-utils.js` 的 `guardPage` 失败出口同规则） |
| `pages/samples/index.wxml` | 类型合集显示规格、「已归档」与「仅历史归属，未开放共享」 |
| `tests/cloud-create-request.test.js` | 协议、范围、预核、签名、停写、两种 CAS 胜序、额度与零写入、档案资格／规格／令牌绑定／坏形状／判定顺序／旧入口开关、**读出口字段脱敏（寄样视图 + 货架扫码 + 单件扫码，同事／本人／管理员三侧）** |
| `tests/create-request-client.test.js` | 页面 + 真实云函数（本机内存文档）端到端：槽位范围、账号切换、换仓、换账号后拒绝发送、回滚协议、停写、冻结内容、预核候选、重放、封存、离线；**固定归属与重新进入、回包协议不匹配不落地、预核发出前重确认、正式发送后的迟到候选、每次发送前落盘冻结、停写期间核实与封存、回包到达前切账号不落地、重放回包缺样品编号不落地、核实／封存回包缺编号不关原号、正式发送后普通拒绝保持原号原参数、预核只认显式通过形状、封存回包带编号不关原号、编辑保存不碰建档槽、令牌参与冻结、同页串行与迟到核实不清他人槽、作废页切回账号不恢复入口、草稿清理后卸载不导航、最后一次范围快照后卸载不发送、核实与保存失败在卸载后静默、编辑页只按索引回答存在性、存草稿与图片选图在卸载后不改下一个页面的提示** |
| `tests/legacy-interop.test.js` | 与**原样 `main@4d48cf0` handler／warehouse** 的双向互操作回归（快照见 `tests/fixtures/legacy-4d48cf0/`，按 sha256 校验逐字节一致）；**另实测「目标文档不存在」时旧 handler 回 `SETUP` 且零写入**（数据层停写方案的前置） |
| `tests/cloud-warehouse.test.js`、`tests/mock-api.test.js`、`tests/pages.test.js` | 既有用例补范围／规格／能力标识，断言不变 |
| `tests/e2e/cloud-ui.e2e.js` | 真实 UI 建档入口改为先显式选「＋ 新建规格档案」并填写规格，意图未生效即失败 |

## 协议

- 新增寄样：`saveSample(fields, '', requestId, { intent, review, scope })`。`intent` 为 `useExisting`（必须带有效 `typeId`）或 `createNew`（不得带 `typeId`，必须填写 `spec`）。意图放在 `args[0]` **之外**，旧摘要仍只对 `args[0]` 取值，旧成功记录因此仍可按原字段回放。
- 写前预核：`reviewCreate(fields, requestId, { intent, review, scope })`（只读 action）。用真实保存事务在克隆状态上校验字段、档案资格与供货信息，零写入；同名候选返回 `needsReview{candidates,reviewToken}`。客户端因此可以把字段错误与候选核对放在**正式提交之前**，不必先把原号变成「已发出」。
- 逐动作范围：`getCreateRequestResult(requestId, scope)`、`sealCreateRequest(requestId, scope)`、`reviewCreate`/`saveSample`（意图里的 `scope`）都要求本轮确认的 `{id, memberId, accountId}` 与 服务端推导值完全一致，否则 `SCOPE`、零写入。所有建档动作回包都回显 `scope` 与 `createProtocol`，客户端先核对回显再落地。
- 旧客户端：不发送意图，因此只保留「显式选用**有权且未归档**的已有档案」路径；空 `typeId` 不再隐式新建，返回「请升级小程序」。`SENCHE_LEGACY_CREATE=block` 可停写该路径。
- 处理顺序固定：校验成员与编号 → 范围 → 按原号定终态（封存／残缺／成功）→ 再校验本次意图形状 → 最后做新提交的授权、字段与候选校验。原号已是终态时，坏意图形状不会把它变成 `ACTION`。
- 记录形状：新成功 `{status:"committed",digestVersion:2,digest,id}`；旧成功 `{digest,id}`；封存 `{status:"rejectedFinal",reason:"closedBeforeCommit"}`。`digestVersion` 只认精确 `2`；`digest`/`id` **先确认原值是字符串**再套正则，非字符串透传一律判坏、不得当成成功；缺键才是「没有记录」，`null` 等坏值按「无法核实」拒绝覆盖。
- 结构化状态：`committed{id,canOpen}`／`rejectedFinal`／`pending`（含 `reason:"unverifiable"`、`capacity`、`conflict`）／`needsReview{candidates,reviewToken}`。仅新协议可见；旧客户端命中封存仍是 `CONFLICT`。
- 内容指纹：稳定字段序与规范化（去空白、件数转数字、列表规整），覆盖意图、`typeId` 或新档资料与其余保存字段；**不含**核对令牌与库存动态数——令牌是易变的签发凭证，若进指纹，同号重放会因令牌刷新被误判成「已用于其他内容」。
- 封存额度：单条 256 字节、每成员 32 条、每仓库 128 条、整文档 384 KiB；先查原号再测，CAS 重读重测。任一项不足回 `pending/CAPACITY`，业务与 revision 零变化、原号保留。达到 75% 各记一条指标（`SEAL_QUOTA_75`、`PAYLOAD_QUOTA_75`），指标不含业务字段。

## 归属与协议守卫（每次发送与落地）

- 页面打开时把快照下发的一轮归属（工作区、成员、已验证账号）与协议写进 `data.workspace`／`createProtocol` 后**不再改写**。快照再出现另一轮归属时只置 `data.stale`，**不把新归属写回旧页面**；整页作废、要求退出重进，`submit` 直接拒绝（`pages/sample-form/index.js`）。
- 逐动作确认：`submit`、`preflight`（预核 `reviewCreate`）、`send`（正式 `saveSample`）、`replayPending`（冻结重放）各自在**发出前**重取快照并比对同一归属与 `createProtocol >= 2`；不靠页面上一次点击的结果（`a candidate…`、`the pre-write review re-confirms…` 两条回归固定）。
- **回包消费前统一前置 `acceptReply`**（`pages/sample-form/index.js`），核实、封存、预核、正式保存、冻结重放五条路径共用：① 回包必须回显同一轮归属与兼容协议（`echoScope`）；② **消费时再取一次快照确认当前归属仍是这一轮**——回包到达前切了账号／换仓／云函数回滚，旧页面只置 `stale`，不清他人的槽、不跳转；③ 终态形状可核对（`readTerminal`）。任一不成立都保持原号冻结。
- **终态形状统一且按动作限定**：`committed` 必须带非空字符串样品编号，缺编号一律当不可核对（既不跳 `id=undefined`，也不算已登记）；`rejectedFinal` 不带编号——**同时带编号按矛盾终态处理**，既不清槽也不当成封存；`needsReview` 只由保存／预核回包给出；只读核实与封存只认 `pending`／`committed`／`rejectedFinal`，且 `pending` 不得带编号；**预核只有明确的「无候选」回包（`status:'pending'` + 空 `candidates`）才算通过**，未知状态一律不得被当成通过而继续正式提交；**保存类（正式保存与冻结重放共用）只认白名单**——首次保存的寄样本体 `status` 必须是 `pending`／`transit`／`stored` 三者之一且带编号，其他状态即使带字符串编号也不算落地（`SAVED_STATUSES`），保持原号冻结等人工核对。`openSaved` 另有一道编号守卫作为兜底。
- **每轮发出都捕获一份契约**（`captureRound`）：原号与页面归属在发出前固定，回包消费（`acceptReply`）与清槽（`finishPending`）都要求页面仍停在那一轮（`sameRound`：未作废、归属未变、本机待核实原号仍是这一条）。迟到的回包既不能清掉此后另一笔待核实提交，也不能凭它补建第二份寄样。
- 落地守卫：回包既不是终态又没可用样品编号时，不当成已登记，原号保持冻结、留在核实流程（`send`、`replayPending`）。


## 原号冻结（本轮核心）

- 本机槽（`services/warehouse-api.js`）记录原号、意图、核对令牌、冻结参数与范围，以及 `attempts`（同一内容发出几次）。**没有「结果未知」状态位**：槽只在真正发出前写入，因此「槽存在」就等于「原号已发出」。
- **原号与冻结参数一经落盘就不再改写**：内容、意图**与核对令牌**三者都参与比较（同号换令牌等于把已发出的原号指向另一份核对结果），任一变化都要求先在服务端结束原号。离开冻结只有两条路：服务端确认 `committed`（取回并打开原寄样）或服务端封存为 `rejectedFinal`（才允许改稿换号）。
- **编辑既有寄样的保存与建档槽无关**：编辑页保存成功后不再清理任何建档槽（旧实现会在这一步清掉同账号下另一笔无终态的建档原号），也不动草稿以外的本机记录。**编辑页也不再读取建档槽**：打开既有寄样时既不展示「待核实原寄样提交」面板、也不自动按原号核实，只提示到「新增样品」页处理。旧实现在 `onLoad` 里无条件 `resolvePending`，于是本机留着已落账但回包丢失的 B 时，打开 A 的编辑页会把槽清掉、把页面 ID 换成 B 并跳到 B 的详情（`opening an edit page never takes over a landed pending creation` 固定：零核实请求、零跳转、A 的表单不动、B 的槽保留，保存 A 之后回到新增页仍能按原号取回 B 且只有一份）。
- 旧实现把「服务端明确回了一次零写入（`REJECTED` 等）」当作解冻依据。这只能证明**那一次调用**没写入：先有一次结果未知的调用在途时，它仍可能迟到落账。因此该通道整条移除（`ZERO_WRITE_CODES`、`markPendingCreate` 均已删除）。复审用真实本地 handler 复现的正是这条：档案在正式保存前刚归档 → `REJECTED` → 槽被解冻 → 核实仅回 `pending` → 页面用同一原号把 `useExisting` 改成 `createNew` 并落账，全程没有封存（`an ordinary rejection after the formal send keeps the original number and parameters` 把这条探针转成经过真实发送入口的回归）。
- 每次提交都先按原号向服务端核实：`committed` → 打开原寄样（按当前权限）；`rejectedFinal` → 清槽、换新号；`unverifiable` → 转人工；`pending` → 只给「原内容重新提交」「结束原提交」「稍后处理」。
- 正式发送后的同名候选变化（`needsReview`）与冻结重放同一处理：**不再允许重新核定新建内容，也不允许同号改选已有档案**（否则等于同一原号先发 `createNew` 再发 `useExisting`）。只把候选行逐项展示（名称 · 规格 · 编号 · 可用件 · 可选资格），然后只给「结束原提交并改稿」或「稍后处理」；终态确认后才换新号重填（`a candidate that appears after the pre-flight…` 把这条复审探针转成经过真实发送入口的回归）。

## 规格档案与共享

- 档案字段：`spec`、`category`、`archived`、`visibility`（`public`/`private`）、`ownerId`。历史档案缺字段时**不默认公开**。
- 两个判据分开：
  - `typeShared`（共享依据）：管理员、本人档案、显式 `visibility:'public'`。候选、新寄样选用、同事可见性都只按它判定。
  - `typeVisible`（查阅资格）：`typeShared` 之外再加上「本人有该档案下未归档寄样」。因此历史归属、扫码与库存继续可查，但这不构成他人的新选资格，也不构成本人再次选用的资格。
  - `typeSelectable` = `typeShared` 且未归档。
- 历史档案（无 `visibility`）在同事侧不出现在快照与候选里，直接选用与「档案不存在」同一提示；本人可查阅自己寄样所属的历史档案，但列表标注「仅历史归属，未开放共享」，且不能再选用。管理员可显式 `updateType(typeId,{visibility:'public'})` 开放共享。
- 新建档案写 `visibility = NEW_TYPE_VISIBILITY = 'public'`。默认共享的依据：规格档案是仓库内共用资料，候选核对本身就是让同事看到同名档案并复用；买手在建档时显式选择「新建规格档案」，界面同时说明「新建档案对仓库内成员可见，管理员可收窄可见范围」。
- 档案分类只由有权查阅的资料推导：管理员与共享档案取全部在办寄样，其余人只取本人寄样；归档寄样不贡献档案资料。
- 寄样／单件／货架视图按**同一查阅资格**脱敏（`warehouse.js` 的 `typeFieldsHidden` 是唯一规则）：无权查阅该档案时，寄样视图 `typeCode`／`typeId` 均置空、`typeReadable:false`，其单件也不序列化 `typeId` 与带档案编号前缀的 `code`；货架扫码同样按单件逐个脱敏，仍按权限过滤寄样列表；`resolveCode` 对私有档案直接返回 `null`。**单件扫码（`kind:'unit'`）也走同一条规则**：无权查阅时不带出 `typeId` 与带前缀的 `code`，只留 `sampleId`／`unitId`／货架与状态；有权查阅的本人与管理员保持原归属与编号（`tests/cloud-create-request.test.js` 的「a read exit never serializes an archive the viewer may not read」固定了同事、本人、管理员三侧）。

## 签名与停写

- `reviewToken = HMAC-SHA256(密钥, {v:2, key:userId:requestId, profile, rows})`：绑定成员与原号、规范化新档资料（名称／分类／规格／品牌）与当次有权候选快照（ID、辨认字段、可选资格，不含库存数）。候选新增、消失、归档、权限变化或资料变化（含候选清空）都会使令牌失配并零写入。
- 密钥取 `SENCHE_WAREHOUSE_SIGNING_KEY`。**未配置时只有测试／隔离环境**（`ENV` 含 `test`／`isolated`）才按构建派生值签发；其余环境拒绝 `createNew` 并回 `SIGNING`，不用可推导的缺省密钥签发可信令牌。显式选已有档案不受影响。
- 停写闸门 `SENCHE_CREATE_PAUSE=1`：部署级开关，同时挡住新协议与旧客户端的建档（都回 `PAUSE`、零写入），查询与封存照常以便收敛原号；快照下发 `createPaused`，页面在每个动作前重取快照即可发现。
- 页面把**停写与收敛入口分开**：`confirmScope(page,{writing:true})` 才把停写算作拒绝，仅用于 `submit`／预核／正式发送／冻结重放；原号核实（`getCreateRequestResult`）与结束原提交（`sealCreateRequest`）不受停写阻断，界面同时提示「原编号仍可核实或结束」。旧实现把 `createPaused` 同时用于三者，停写期间页面无法收敛原号。
- **待核实区域有独立入口**：面板上固定两个按钮——`verifyPending`（按原号只读核实，按终态打开原寄样／放开新号／继续给重放与结束选项）与 `endPending`（确认后封存原号）。两者都不经过 `submit` 的写入门禁，也不经过候选预核，因此停写期间留在原页也能再次核实并结束原号（`a paused deployment still lets the page verify and close an original number` 不再依赖退出重进）。
- **同页入口动作串行化**：`submit`、`verifyPending`、`endPending` 与打开页面时的核实都经过同一个 `runAction` 闸门——上一个动作还在等回包时不接受第二个入口（提示「上一个操作仍在进行，请稍候」），避免「核实 A 还在途时结束 A 并发 B」这类串号。串行化之外还保留了上一条的「发出时捕获本轮」绑定作为兜底。
- **作废页面不恢复操作**：归属变化后 `confirmScope` 直接按已作废处理，`runAction` 也在入口挡住三个动作；切回原账号不会让旧页面重新可用，必须退出重进。
- **卸载纳入页面有效性判断**（`pageAlive`：未作废且未卸载）：`onUnload` 置 `this.unloaded`，此后 `acceptReply`／`sameRound`／`openSaved`／`landCommitted`／`runAction` 一律拒绝——在途的成功回包不再清槽、不再 `wx.redirectTo`，也不在别的页面上弹提示；本机槽原样保留，重进后仍按原号取回同一笔（`a reply that arrives after the page unloaded never redirects` 固定）。
- **卸载判定必须跨过每一次异步等待再判一次**：`openSaved` 在 `clearDraft()`（内部还要取一次快照）返回后重新判页面有效性，然后才 `setData({id})`、`wx.disableAlertBeforeUnload()` 与 `wx.redirectTo`；`confirmScope` 在快照返回后判一次并把「已卸载」作为独立结果（`UNLOADED_STOP`）返回，`send` 据此在**写本机槽之前**收手，并另有发出前最后一道 `pageAlive`（`a reply that arrives after the draft cleanup never redirects`、`a page that unloads during the last scope snapshot never sends the save` 把复审两条探针转成经过真实入口的回归：前者零跳转零提示、后者零保存调用且零新寄样）。
- **卸载后的反馈静默收敛**：`pageToast`／`pageError` 与 `guardPage` 的失败出口都先看卸载标记——只读核实的网络拒绝、保存失败、存草稿与图片选图（含写盘失败与成功两种收尾）在页面退出后既不弹提示、也不写回已卸载的页面数据，更不给下一个页面装／卸离开提示（`a read exit that fails after the page unloaded reports nothing`、`a save that fails after the page unloaded reports nothing`、`a draft save that finishes after the page unloaded changes nothing`、`an image selection that fails/lands after the page unloaded…`）。
- **服务端 `SCOPE` 五条路径一致作废**：`noteFailure` 是唯一出口——预核、只读核实、冻结重放、正式保存、封存任一处收到 `code:'SCOPE'` 即置 `stale`（旧实现只有重放／保存／封存三条 catch 这么做，预核与核实收到的 `SCOPE` 只是提示，切回原账号后旧页能再次发送，预核路径还会真的登记一笔）。作废后三个入口都由 `runAction` 挡住，`revision` 与业务记录零变化（`a server scope change on the pre-flight/read exit invalidates the page` 用真实 handler 通过「范围确认之后、请求发出之前换账号」制造真实 `SCOPE`）。
- `createHandler({ read, commit, …, env })` 支持注入环境对象：测试不再改进程环境变量或模块缓存，`env` 缺省仍是 `process.env`。

## 兼容矩阵（按原样 `main@4d48cf0` 实测，非推测）

`tests/legacy-interop.test.js` 把 `main@4d48cf0` 的 `handler.js`／`warehouse.js` 逐字节快照写入临时目录后 `require`，与新版 handler 共用同一份文档：

| 场景 | 实测结果 |
| --- | --- |
| 旧 handler 读新版写过的仓库 | 正常返回快照，但**没有** `workspace`／`createProtocol`（新版客户端据此暂停建档）。 |
| 旧 handler 用旧客户端建过的号重试（新版已成功） | `CONFLICT`，不返回空 id、不重复写入。原号摘要只看 `args[0]`，与新版内容指纹不同，因此只能判冲突。 |
| 旧 handler 命中新版封存记录 | `CONFLICT`；新版按原号仍读到 `rejectedFinal`。 |
| 旧 handler 写入的旧成功记录（`{digest,id}`） | 新版按原字段回放为 `committed`，不新增档案。 |
| 回滚到原版 handler 后旧客户端空 `typeId` 建档 | 仍会新建同名档案——**这是未消除的回滚窗口缺口**，靠发布门禁而不是代码保证。 |

## 发布／回滚（仅方案，本轮不部署）

1. 先发布新版小程序：服务端缺能力标识时新版会**主动暂停建档**，因此客户端先行安全。旧云函数忽略第 4 个参数这一事实不能再当作兼容保证。
2. 再发布云函数：启用意图校验、范围校验、写前预核、令牌、查询与封存。配置 `SENCHE_WAREHOUSE_SIGNING_KEY`，否则新版会拒绝新建档案（`SIGNING`）。
3. 观察窗口：建档零重复、`SCOPE`／`SIGNING`／`PAUSE` 出现即为需要处理的信号；`pending/CAPACITY`、`pending/CONFLICT`、`needsReview` 后是否都被显式核对；`SEAL_QUOTA_75`／`PAYLOAD_QUOTA_75` 指标到人。
4. 灰度结束后置 `SENCHE_LEGACY_CREATE=block` 停写旧客户端建档路径。
5. **回滚**：先把停写闸门打开（`SENCHE_CREATE_PAUSE=1`，同一份新版代码即可），确认旧客户端建档已被拒（`tests/cloud-create-request.test.js` 的停写用例是这条门禁的回归），再回滚云函数；回滚窗口内小程序入口同步停用建档。已产生的终态与本机槽必须保留，兼容服务恢复后再由本人按原号收敛。

## 回滚后仍生效的服务端停写措施（仅方案与待验证前置，本轮不部署、不改云端配置）

前提事实：`SENCHE_CREATE_PAUSE`／`SENCHE_LEGACY_CREATE` 都在**新版 handler 里**，回滚到原样 `4d48cf0` 后两者一起消失（兼容矩阵末行实测）。因此在旧版本仍被使用的窗口里，停写只能来自**代码之外**，且必须满足两条：不依赖旧代码读任何新开关；失败语义是**零写入**。以下是三个候选，按推荐顺序，均未实施、未验证。

1. **数据层隔离（推荐）——把活动文档改名／改集合。** 新旧版都只读写一个固定文档（`senche_warehouse`／`main`，新版可用 `SENCHE_WAREHOUSE_COLLECTION`／`SENCHE_WAREHOUSE_DOCUMENT` 指到别的名字），旧版这两个名字是常量。把数据迁到新名字后，旧 handler 读到的是空文档。
   - 待验证前置：旧 handler 对「目标文档不存在」的实际返回（**已在本地 fixture 上实测**：`tests/legacy-interop.test.js` 的「the original handler writes nothing when its document is gone」固定了 `SETUP`、`commit` 零调用与数据零变化；真实云文档需再确认一次）；旧客户端收到 `SETUP` 时只报错、不重试建档、不误判为成功；`bootstrapOpenId`／`revision:0` 字段在空文档下不会让某个旧客户端走「引导账号」分支写入；旧版固定函数名下的集合名不会被环境变量覆盖。
   - **工作区标识会随集合／文档名变化**：`WORKSPACE_ID = sha256(functionName/collection/document)[:16]`，而本机槽的键与内嵌范围都含它。因此改名等同于换一个新的工作区：演练必须覆盖「恢复后旧工作区（原集合名）的本机槽与终态仍能按原号关联」——要么演练时保留原名、只改文档名并接受上述连带变化，要么明确写明恢复后旧槽只能转人工核对。这项演练本轮**未执行**。
   - 残余风险：迁移本身要一次停写窗口（读旧文档 → 写新文档 → 切集合名）；回滚后再前进时需要反向迁移。
2. **数据层凭据——收窄写入权限。** 把集合写权限改为只读、或让云函数侧写入凭据失效，使旧 handler 的 `commit` 在数据库层失败。
   - 待验证前置：云开发服务端 SDK（云函数内）是否受集合安全规则约束（服务端身份通常绕过安全规则，必须先实测，不能假定有效）；写入失败时旧 handler 是否回 `UNAVAILABLE`／`CONFLICT` 而**不会**先写 payload 再写 revision（现版本是单文档 CAS 更新，理论上一夫一写，但需实测）；恢复写权限后旧客户端重试的行为。
   - 残余风险：权限层同时掐断新版云函数，收敛原号需要另一条有写权限的通道。
3. **运维层——停用云函数。** 在平台上停用该云函数，所有动作失败、零写入。
   - 待验证前置：停用后旧客户端的错误分支不会把失败当成功（旧 handler 被掐断时客户端只会拿到调用失败）；停用与恢复的操作时长与审批路径。
   - 残余风险：核实与封存也一并不可用，回滚窗口内原号无法收敛，必须在恢复后补做。

共同要求（三条候选都要满足才能上线）：先在隔离环境用**已发布旧客户端 + 原样 `4d48cf0` handler** 实测「建档被拒且 `createRequests`、`state.samples`、`state.types`、`revision` 四者零变化」，再在灰度环境的回滚演练里复测；演练中保留的本机槽与终态必须在恢复后按原号收敛。本轮不做上述任何一步，也不提供可直接执行的云端命令。

## 已知边界（未实现或未验证，需评审或业务确认）

- **旧版本停写无法由代码共同保证**：原样 `4d48cf0` handler 不认 `SENCHE_LEGACY_CREATE`，也没有停写闸门；一旦回滚到它，旧客户端仍能空 `typeId` 建档（上表末行实测）。上一节给出的是**候选方案与待验证前置**，均未实施、未验证；本轮不得把它当作已消除该缺口。
- 页面归属一旦变更就要求整页重进：已在编辑中的表单内容（含草稿）需重新填写或另行存草稿后才能继续，UI 未提供「恢复草稿并重进」的自动链路。
- 读出口脱敏只落实了寄样视图、货架扫码与单件扫码三个入口；快照里的日志（logs）、任务（tasks）与包裹（parcels）沿用原有的身份过滤，未逐字段重审。
- 回包落地现在多一次快照请求（消费前重确认归属），加上每次发送前的确认与预核，弱网下往返次数随之增加；真机未测。
- 原号一经发出就只能靠服务端封存离开冻结态，因此「改稿」会持续占用该成员的封存额度（32 条不回收）；对拒错后只想改一个字的用户也走这条路，属于首期取舍。
- 冻结候选行展示依赖手机端弹窗长度：候选超过四项时靠 `choose` 的翻页，长规格文字在窄屏可能被截断，真机未测。
- 同页串行化只在**页面入口**生效：连续点击会得到「上一个操作仍在进行」的提示而不是排队重放，用户需要再点一次；真机上停顿与提示时机未测。若同一笔建档同时由两个页面实例（页面栈里前后两次进入）操作，仍由服务端原号终态兜底，本机槽以最后写入者为准。
- 卸载在**回包落地、发送前与导航前**都已生效：`onUnload` 之后不会清槽、不会发出新的保存、不会跳转，也不会弹提示；但已经发出的请求仍在服务端执行（可能已落账）；因此重进后必须按原号核实才能收敛，不能假定未落地就未登记。
- **编辑页的「存在待核实提交」提示只按本机索引回答**：`readPendingMarker` 只看索引（写槽／清槽时同步维护）不再逐条打开记录，因此编辑页不读槽内容、也拿不到原号；代价是索引与槽记录若因清缓存以外的异常而不一致，提示可能比实际多一次（只影响提示，不影响核实与操作，操作必须回到「新增样品」页）。
- 图片选图与存草稿的卸载判定只覆盖**本轮 Async 等待**（落盘／写盘、快照）；`wx.chooseMedia`／`wx.previewImage` 等系统界面的真实返回时机与真机离开动画未测。
- 封存额度是设计限额，没有云端容量实测；成员／仓库额度不回收，耗尽后「改稿换号」只能人工处置。
- 规格档案的可见范围有数据字段与管理员 action，但**没有界面入口**；部门级共享规则仍未定义，历史档案的共享授予需业务确认后由管理员逐个开放。
- `reviewToken` 能证明签发方、所属请求与原号、当次资料与候选快照一致，但不能证明「人真的读过候选行」。
- 候选「可用件」沿用现有口径（已上架且未处置单件）；「允许交付」尚无独立字段。
- 客户端每次提交都会多一次快照请求与一次预核请求（范围确认 + 预核），弱网下是额外的往返；真实小程序与真机未测。
- `services/mock-api.js` 的本地原型补齐了 `workspace`／`createProtocol`／`createPaused` 与回包范围回显，但不实现 `reviewCreate`／封存／本机槽，因此本地原型走的是「无预核、无恢复」的简化路径。

## 本地验证（可重复）

```bash
node --check cloudfunctions/sencheWarehouse/handler.js
node --check cloudfunctions/sencheWarehouse/warehouse.js
node --check pages/sample-form/index.js
node --check services/warehouse-api.js
node --test tests/*.test.js          # 155 项全通过
node --test tests/e2e/*.test.js      # 13 项全通过

git diff --check
```

覆盖的关键项（本轮新增，8 条）：**草稿清理后卸载不导航**（卡住 `clearDraft()` 内的快照，`onUnload` 后零跳转、零提示、页面 ID 不变、寄样仍只有一份）、**最后一次范围快照后卸载不发送**（卡住 `send` 自己那次快照，零保存调用、零新寄样、零本机槽）、**卸载后的失败与收尾反馈静默**（只读核实网络拒绝、编辑保存在卸载后失败、存草稿、图片选图失败与成功两条收尾，均零提示、零页面写入、零离开提示改动）、**编辑页只按索引回答存在性**（断言 `getStorageSync` 里没有任何槽记录键）。上轮各项：保存回包白名单（正式保存与冻结重放各一条）、编辑页不接管已落账的建档原号、卸载后回包不跳转、服务端 `SCOPE` 作废页面（预核与只读核实各一条）；再往前各项：预核只认显式通过形状、封存回包带编号按矛盾终态保留原号、编辑保存不碰建档槽、核对令牌属于冻结参数、同页串行与迟到核实绑定、作废页切回账号不恢复核实／结束／提交，以及（回包消费前重确认当前归属与协议、终态形状统一校验、正式发送后的普通拒绝保持原号原参数、单件扫码字段规则三侧断言、原页独立核实／结束入口、同一原号不得先 `createNew` 再改选档案、每次发送前都落盘冻结、页面归属固定、停写期间仍可核实与结束原号、读出口字段规则、缺范围／范围不匹配零写入、签名密钥、停写闸门、历史档案不默认公开、写前预核、原样 `4d48cf0` 五项互操作、空 `typeId` 不再隐式建档、同号回放／冲突、坏形状不可覆盖、终态先于意图形状、两种 CAS 胜序、额度零写入、归档与私有档案、账号切换与换仓、冻结重放候选行只允许结束）全部保留。

本轮 8 条新回归都逐一做过反向验证（在临时副本上撤掉对应修复后各自失败，再恢复）：撤掉 `openSaved` 里 `clearDraft()` 之后的页面复判 → 草稿清理用例失败；撤掉 `confirmScope` 的卸载判定与 `send` 的发出前最后一道 → 最后一次快照用例失败；核实失败出口退回普通 `toast`、撤掉 `guardPage` 的卸载早退 → 对应的三条失败反馈用例分别失败；撤掉存草稿与图片落盘后的卸载判定、图片失败退回普通 `toast` → 对应用例失败；把 `readPendingMarker` 退回逐条读槽 → 编辑页索引用例失败。上一轮的 6 条同样逐一反向验证过。

## 未运行项

- 真实小程序 UI 与真机：候选面板、断网／弱网时序、真实跨账号与跨设备恢复。
- 真实云端容量与 384 KiB／条目额度实测；仅用构造文档验证拒绝路径。
- 云函数部署、灰度、签名密钥配置与线上观察；权限配置改动。
- 旧版本客户端（已发布版本）与新云函数的真实兼容回归；线上回滚窗口的写入行为；上一节三个停写候选的任一步。
- E2E 真实 UI 脚本仍未执行（只改了入口）。
