# CDPF-11 防重复建档修复 · 实施记录

实现依据：CDPF-11 方案修订 `9cb940e`（已独立审读通过）、PR #5 三轮独立审查（`01a20564-73f4`、`01a2058c-a749`、`01a205a3-93c1`）。基线 `main@4d48cf0`；整改提交追加在原 PR 分支 `agent/ds/cdpf-11-duplicate-create` 之上，保留原提交历史。

本轮只做代码与本地验证：未部署云函数、不改权限、不写云端业务数据、不迁移或归并历史数据、不实现人员与补收能力。人员设计稿属另一运行，未混入本 PR。

## 改动范围

| 位置 | 内容 |
| --- | --- |
| `cloudfunctions/sencheWarehouse/warehouse.js` | 档案共享判据拆成「共享依据」与「查阅资格」；新建档案默认共享常量 `NEW_TYPE_VISIBILITY`；`updateType` 管理入口；**寄样视图与货架扫码按同一查阅资格同时脱敏档案关联 ID、档案编号与带档案前缀的单件编号**（`typeFieldsHidden`）；分类只由有权查阅的资料推导 |
| `cloudfunctions/sencheWarehouse/handler.js` | 建档意图协议、逐动作范围校验、写前预核 `reviewCreate`、签名令牌与可信签发、版本化内容指纹、封存与本人查询、停写闸门、记录形状精确判定、判定顺序、旧入口开关、能力标识 |
| `services/warehouse-api.js` | 新 action 接线；未决槽按「范围 + 是否还有结果未知的调用」管理，冻结内容不可改写、核对令牌可单独刷新；**每次写槽都重新冻结（`unresolved:true`），只有观察到本次零写入回包才解开** |
| `pages/sample-form/index.js`、`index.wxml` | 默认未选、显式新建（含可辨认规格）、**页面打开时确认的归属固定不被回写**、范围变化后整页作废要求重进、每次发出前逐动作重确认归属与兼容协议、回包先核对再动槽、写前预核、原号查询／原样重放／结束、停写只挡写入、正式发送后的候选只允许结束原提交、冻结候选行展示 |
| `pages/samples/index.wxml` | 类型合集显示规格、「已归档」与「仅历史归属，未开放共享」 |
| `tests/cloud-create-request.test.js` | 协议、范围、预核、签名、停写、两种 CAS 胜序、额度与零写入、档案资格／规格／令牌绑定／坏形状／判定顺序／旧入口开关、**读出口字段脱敏（寄样视图 + 货架扫码）** |
| `tests/create-request-client.test.js` | 页面 + 真实云函数（本机内存文档）端到端：槽位范围、账号切换、换仓、换账号后拒绝发送、回滚协议、停写、冻结内容、预核候选、重放、封存、离线；**固定归属与重新进入、回包协议不匹配不落地、预核发出前重确认、正式发送后的迟到候选、每次发送前落盘冻结、停写期间核实与封存** |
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
- 回包先核对再动槽：`echoScope` 要求回包带同一轮归属**与**兼容协议。核对通过才清槽、换号或落地；不通过则整页作废、原号保持冻结（`a create reply that cannot be matched…`）。
- 落地守卫：回包既不是终态又没有字符串样品编号时，不当成已登记，原号保持冻结、留在核实流程（`send`）。

## 原号冻结（本轮核心）

- 本机槽（`services/warehouse-api.js`）除原号、意图、冻结参数外，只记两个状态位：`attempts`（同一内容发出几次）与 `unresolved`（是否还有结果未知的调用）。
- **每次都写槽、每次写槽都冻结**：`savePendingCreate` 一律写 `unresolved:true`（落盘即「即将发出／已发出」），因此第二次、第三次发送在保存调用进行中留下的也是冻结态。旧实现保留了上一次回包解开后的 `false`，回包丢失后会被恢复成可改稿（复审两条探针之一）。只有**观察到本次调用的零写入回包**（`REJECTED`/`ACTION`/`IMAGE`/`CONFLICT`/`SCOPE`/`SETUP`/`MEMBERSHIP`/`SIGNING`/`PAUSE`）才把它置回 `false`；网络中断、超时、`UNAVAILABLE`、写盘失败一律保持 `true`。
- 改内容或改意图只在 `unresolved === false` 时允许。一次零写入回包**不能**证明更早的调用已终止：如果先有一次结果未知的调用，后来的零写入回包不会解锁改写（`tests/create-request-client.test.js` 的「a later unknown send re-freezes…」用例固定了这个规则，「every formal send persists the frozen slot…」则改成**经过真实发送入口**验证两次保存调用时的落盘状态都是冻结）。
- 每次提交都先按原号向服务端核实：`committed` → 打开原寄样（按当前权限）；`rejectedFinal` → 清槽、换新号；`unverifiable` → 转人工；`pending` 且 `unresolved` → 只给「原内容重新提交」「结束原提交」「稍后处理」；`pending` 且无未知调用 → 同号可改稿。正式发送后的普通业务拒绝也不回到可直接改稿：槽保留、原样核实后才开改稿。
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
- 寄样／单件／货架视图按**同一查阅资格**脱敏（`warehouse.js` 的 `typeFieldsHidden` 是唯一规则）：无权查阅该档案时，寄样视图 `typeCode`／`typeId` 均置空、`typeReadable:false`，其单件也不序列化 `typeId` 与带档案编号前缀的 `code`；货架扫码同样按单件逐个脱敏，仍按权限过滤寄样列表；`resolveCode` 对私有档案直接返回 `null`。有权查阅的原寄样与单件归属、编号不变（`tests/cloud-create-request.test.js` 的「a read exit never serializes an archive the viewer may not read」固定了同事侧与本人侧两侧）。

## 签名与停写

- `reviewToken = HMAC-SHA256(密钥, {v:2, key:userId:requestId, profile, rows})`：绑定成员与原号、规范化新档资料（名称／分类／规格／品牌）与当次有权候选快照（ID、辨认字段、可选资格，不含库存数）。候选新增、消失、归档、权限变化或资料变化（含候选清空）都会使令牌失配并零写入。
- 密钥取 `SENCHE_WAREHOUSE_SIGNING_KEY`。**未配置时只有测试／隔离环境**（`ENV` 含 `test`／`isolated`）才按构建派生值签发；其余环境拒绝 `createNew` 并回 `SIGNING`，不用可推导的缺省密钥签发可信令牌。显式选已有档案不受影响。
- 停写闸门 `SENCHE_CREATE_PAUSE=1`：部署级开关，同时挡住新协议与旧客户端的建档（都回 `PAUSE`、零写入），查询与封存照常以便收敛原号；快照下发 `createPaused`，页面在每个动作前重取快照即可发现。
- 页面把**停写与收敛入口分开**：`confirmScope(page,{writing:true})` 才把停写算作拒绝，仅用于 `submit`／预核／正式发送／冻结重放；原号核实（`getCreateRequestResult`）与结束原提交（`sealCreateRequest`）不受停写阻断，界面同时提示「原编号仍可核实或结束」。旧实现把 `createPaused` 同时用于三者，停写期间页面无法收敛原号（`a paused deployment still lets the page verify and close an original number` 固定了这一点）。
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
- 读出口脱敏只落实了寄样视图与货架扫码两个入口；快照里的日志（logs）、任务（tasks）与包裹（parcels）沿用原有的身份过滤，未逐字段重审。
- 冻结候选行展示依赖手机端弹窗长度：候选超过四项时靠 `choose` 的翻页，长规格文字在窄屏可能被截断，真机未测。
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
node --test tests/*.test.js          # 132 项全通过
node --test tests/e2e/*.test.js      # 13 项全通过

git diff --check
```

覆盖的关键项（本轮新增/加强）：**同一原号不得先 `createNew` 再改选档案**（正式保存前出现的同名候选只允许结束原提交）；**每次发送前都落盘冻结**（两次进入保存调用时的 `unresolved` 都是 `true`）；**页面归属固定、范围变化后要求重进**（新范围不回写旧页面）；**每次发送前重确认归属与协议**（预核与正式发送各自重取快照）；**回包协议不匹配则不落地、不解冻**；**停写期间仍可核实与结束原号**；**读出口字段规则**（无权档案的寄样与单件不序列化 `typeId`、`typeCode` 与带档案前缀的 `code`）；此前各项（缺范围／范围不匹配零写入、签名密钥、停写闸门、历史档案不默认公开、写前预核、原样 `4d48cf0` 五项互操作、空 `typeId` 不再隐式建档、同号回放／冲突、坏形状不可覆盖、终态先于意图形状、两种 CAS 胜序、额度零写入、归档与私有档案、账号切换与换仓、冻结重放候选行只允许结束）全部保留。

## 未运行项

- 真实小程序 UI 与真机：候选面板、断网／弱网时序、真实跨账号与跨设备恢复。
- 真实云端容量与 384 KiB／条目额度实测；仅用构造文档验证拒绝路径。
- 云函数部署、灰度、签名密钥配置与线上观察；权限配置改动。
- 旧版本客户端（已发布版本）与新云函数的真实兼容回归；线上回滚窗口的写入行为；上一节三个停写候选的任一步。
- E2E 真实 UI 脚本仍未执行（只改了入口）。
