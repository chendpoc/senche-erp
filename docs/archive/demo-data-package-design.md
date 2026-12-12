# 当天演示数据包：设计与可执行方案

CDPF-18 `todo` 阶段交付，供研发直接实施。核对与实测时间：2026-11-23（北京时间），
初版代码基线为 `728ce5e`。复核版也支持 CDPF-17 的 `6340d9f`，通过真实命令重放短少结案后补到并上架。复核数据见 `scripts/demo/README.md`。验证全程离线。
用户已确认演示时刻为 2026-11-23 20:00（UTC 12:00）。

配套可运行实现：`scripts/demo/`（`node scripts/demo/cli.cjs plan|build|verify|apply|reset-preview|selftest`）。
本文只解释决策与协议，数据事实以脚本输出为准。

## 1. 结论

- 现有云函数是**单文档 + 命令白名单**架构：`senche_warehouse/main` 一个文档保存全仓状态，
  payload ≤ 384 KiB，写入必须经过微信身份校验后的业务命令；**没有服务端导入动作**。
  因此「可重复导入」只能是受限管理端种子写入（写前校验 + 快照 + CAS + 写后核对），
  不能靠脚本伪造业务命令，也不能直接写一个看起来完整的 JSON 却跳过校验。
- 演示数据用**真实 handler 重放真实命令**生成：编号、单件、回执、异常、日志、幂等记录
  全部由生产代码产生，而不是手写。虚拟时钟保证同一版本重复生成**字节完全一致**
  （实测 `95` 次取时，payload 42,211 B）。
- 当前 8 场景 + 待认领包裹 + 人员交接的种子占上限 **10.7%**，离 75% 准入线还剩 252,701 B。
- 结案后**补到**、借还、图片 fileID、运行时新建库位、移位在当前 schema 下不可诚实覆盖，
  已逐条列为缺口，不伪造。

## 2. 实际 schema 与可用命令（读回事实）

来自 `cloudfunctions/sencheWarehouse/handler.js`、`warehouse.js`、`services/warehouse-api.js`、
`config/cloudbase.js`、`docs/cloudbase-integration.md`：

| 事实 | 内容 | 对数据包的影响 |
| --- | --- | --- |
| 存储 | 集合 `senche_warehouse`，文档 `main`，`payload` 为整仓状态 JSON | 一份种子 = 一份 payload |
| 容量 | `Buffer.byteLength(payload) > 384 KiB` → `CAPACITY`，**零写入** | 种子与彩排余量一起核算 |
| 身份 | `APPID` 固定，`OPENID` 合法即通过；`members` 为 `sha256(OPENID) → userId` | 真实账号只能靠重绑定成员键接入 |
| 读命令 | `getSnapshot`、`getSample`、`resolveCode` | 校验与验收读用 |
| 写命令 | `saveSample`、`deleteSample`、`shipSample`、`receiveSamples`、`disposeUnits`、`openException`、`addExceptionNote`、`resolveException`、`openUnclaimedParcel`、`linkParcelException`、`addUser`、`handoverUser`、`logScan`、`uploadImage` | 种子全部经这些命令生成 |
| 状态机 | 寄样 `pending/transit/stored` + `settled`；单件 `stored/consumed/returned/scrapped`；异常 `open/resolved` | 不允许出现 schema 外状态 |
| 短收 | `resolveException({shortClose:true})` 已存在，写 `shortClosedAt/shortCloseReason` 并置 `settled` | 「短少结清」可诚实覆盖 |
| 补到 | 无 `arrivals[]` / `arrivalCommands` / `shortCloseSnapshot` | 「补到 / 六数完整口径」**不可覆盖** |
| 库位 | 无库位命令；空仓只建 `shelf-a` | 多库位只能作为**配置种子**注入 |
| 供应商 | 仅寄样上的 `supplier` 文本，无独立主档 | 不虚构供方实体 |
| 敏感字段 | `cost`、`contact` 仅管理员可写；非管理员读视图被裁剪 | 需要至少一条管理员建档样品 |
| 成员 | 首位管理员由 `revision:0` + `bootstrapOpenId` 引导；`addUser` 需真实格式 OpenID | 离线种子用占位身份，导入时重绑定 |

角色只有 `buyer` / `admin` 两岗位。数据包**不扩展权限**：采购不能收货、处置、结案、
管理人员；管理员不能自授未批准的新能力。

## 3. 场景目录与固定契约

契约写在 `scripts/demo/manifest.cjs`，由 `verify.cjs` 与实测状态逐项比对（97 项检查）。
负责人沿用本地原型 `services/mock-api.js` 的角色设定：周宁（管理员）、林悦/陈嘉（采购）。

| 场景 | 负责人 | 申报 | 实收 | 单件状态 | 异常 | 关键预期 |
| --- | --- | --- | --- | --- | --- | --- |
| 待寄出 | 林悦 | 3 | 0 | — | 0 | 未补足 3 |
| 在途待收 | 陈嘉 | 4 | 0 | — | 0 | 未补足 4 |
| 分次到货 | 林悦 | 5 | 2 | 在库 2 | 开放 1 | 未补足 3，少量说明已记录 |
| 全收在库 | 周宁 | 4 | 2+2 | 在库 4（A-01 / C-01） | 已结 1 | 结清；含成本/联系人敏感字段 |
| 已领用 | 林悦 | 3 | 3 | 在库 2 / 领用 1 | 开放 1 | 异常含跟进记录 |
| 短少结清 | 陈嘉 | 5 | 4 | 在库 4 | 已结 1 | 短少 1，短收结案，未补足 0 |
| 退样与报废 | 林悦 | 3 | 3 | 在库 1 / 退样 1 / 报废 1 | 0 | 处置原因与去向齐全 |
| 已归档 | 陈嘉 | 2 | 2 | 在库 2 | 已结 1 | 登记→跟进→结案→归档，历史保留 |
| 待认领包裹 | 周宁 | — | — | — | 开放 1 | `YT-DEMO-9001`，无档案 |
| 人员交接 | 周宁 | — | — | — | — | 苏晴停用，样品零转移 |

实测汇总（`node scripts/demo/cli.cjs plan`）：4 人（启用 3：1 管理员 + 2 采购，停用 1）、
3 库位、8 规格、9 包裹、8 寄样（7 在册 + 1 归档）、18 单件（在库 15 / 领用 1 / 退样 1 / 报废 1）、
6 异常（3 开放 / 3 已结）、41 日志、7 收货回执。寄样编号 `SY-106`…`SY-153`、单件编号
`YP-202611-xxx-0000N` 由真实命令分配，可稳定复现。

**六数口径**：`申报 / 实收 / 短少 / 有效到货 / 未补足 / 超出待处理`。未结案时只记「未补足」，
结案后才记「短少」；当前无 `arrivals[]`，「有效到货 = 实收」、「超出待处理」恒为 0。
CDPF-12 落地后必须改为读 `arrivals`，并在反例场景验证冲销，不得沿用本口径冒充完整六数。

## 4. 生成机制（已实现并自证）

1. 内存文档 + 真实 `createHandler`（与 `tests/cloud-warehouse.test.js` 同构适配器），
   所有数据经 `saveSample / shipSample / receiveSamples / disposeUnits / openException /
   addExceptionNote / resolveException / openUnclaimedParcel / addUser / handoverUser /
   deleteSample` 产生；不写任何手搓实体。
2. 引导管理员后**只注入库存位配置**（`shelf-a/b/c`），其余全部走命令。
3. `clock.cjs` 用虚拟时钟替换无参 `Date`，每条记录时间从 `2026-11-20 09:00` 起按 7 分钟推进，
   因此同版本两次生成 payload **逐字节一致**（selftest 第 1 项）。
   例外是服务端随机值：CDPF-25 的 `saveSample` 在建档那一次提交里用 `randomBytes` 发现场码，
   重放产物里的 `sampleQrTokens` 每次不同。种子因此按「样品码功能上线前」的历史形状落盘——
   重放后删掉该顶层映射，码留给真实云函数在首次取码时按需补发（仍为服务端随机）。
   不注入固定令牌、不改云函数发码逻辑；selftest 第 10 项与 `tests/demo-seed.test.ts` 钉住两侧，
   演示需要预打印纸签时先在详情弹层逐个取码。
4. 生成后写入 payload 顶层 `demo = { runId, version, digest, generatedBy }`：
   handler 只读写 `members / state / createRequests`，额外顶层键随 `JSON.stringify(data)` 原样保留，
   因此**不需要改云函数**就能带演示标识（重置守卫的依据）。
5. `verify.cjs` 校验 `validateState`、逐场景契约、引用完整性（单件数 = 实收合计、
   类型序号 = 已建单件、单件编号规则）、停用成员无归属、隐私扫描、容量门槛。

这份生成器同时是**协议的活文档**：PR #5 / CDPF-12 改变命令参数或 schema 时，重放会直接
报错（例如「全收到货未生成数量异常，schema 行为已变化」），不会静默产出坏数据。

## 5. 导入、幂等、dry-run 与限定重置

现状：**没有服务端导入动作**，脚本也无法持真实微信身份调用业务命令。因此导入 = 受限管理端
种子写入，协议如下（`apply.cjs`，本轮只做 plan/dry-run 与守卫，实际写入器留待集成阶段）：

1. `--current <live.json>`：目标文档快照（`_id`、`revision`、`payload`）。
2. `--identities <ids.json>`：本地不入库的真实账号映射；种子成员键按 `sha256(openId)` 重绑定，
   不含任何真实 OpenID 入库或落盘到仓库。
3. 守卫（任一不满足即 `authorization-required`，并输出审核包）：目标四元组指纹与授权文件一致、
   授权覆盖本次 `runId`、授权未过期、**现有成员不被静默撤销**（有未映射成员即拒绝）。
4. 幂等：`payload.demo.digest + members` 与种子一致 → `no-op`，零变更（selftest 已证）。
   同键不同内容不覆盖；中断后重跑按 digest 与实体指纹判断，不重复造件。
5. 写入（授权后）：写前保存目标文档快照；`where({_id, revision})` CAS 提交
   `{ payload, revision+1, bootstrapOpenId: remove }`；写后核对 `revision` 递增、
   `demo.digest` 一致、六数与单件数一致、非成员与停用身份直调被拒。
   写入器待实现，当前授权预检通过后请求写入会返回 `blocked-not-implemented`。
6. 重置（`reset-preview`）要求目标带同批 `runId`。有种子外记录，或恢复会改变历史、回执、幂等记录时，预检拒绝。
   跨批引用、无标识、标识不符一律拒绝（selftest 覆盖三种拒绝与一种允许）。

当前线上既有文档已由真实账号绑定管理员，导入时 `identities.admin` **必须**是该管理员 OpenID，
否则等于换锁；守卫已把「未映射成员」变成显式阻断。

## 6. 容量核算（当前实测）

| 分项 | 字节 | 占比 |
| --- | --- | --- |
| 合计 | 42,211 | 10.7%（上限 393,216） |
| `commands`（收货回执缓存） | 16,590 | 39% |
| `logs` | 9,349 | 22% |
| `samples` | 6,305 | 15% |
| `units` | 3,323 | 8% |
| 其余（回执/异常/包裹/规格/库位/成员/建档案记录） | 6,644 | 16% |

- 75% 准入线 294,912 B，当前余量 252,701 B；本次演示规模**安全**。
- 但容量主要不是被样品吃掉：`commands` 存完整结果视图，彩排中的每次收货都会再涨。
  演示当天必须在**固定候选版本**上跑「种子 + 一次完整彩排」，记录峰值与各命名空间占用。
- 不通过时的动作顺序：先减少重复场景实体、复用同一库位交互，再谈容量修复；
  **禁止**删日志、删回执、关预警或全库重置来腾空间。长期修复按 CDPF-16 的集合拆分推进。

## 7. 缺口与未覆盖状态（必须如实出现在演示交付清单）

| 编号 | 缺口 | 影响 | 归属 |
| --- | --- | --- | --- |
| G-01 | 无 `arrivals[]` / `arrivalCommands` / `shortCloseSnapshot` | 结案后补到、有效到货六数、更正冲销无法覆盖 | PR #5 / CDPF-12，Mika |
| G-02 | 无借出/归还模型与命令 | 借还不能演示，不得用领用冒充 | 业务待决 + 后续实现 |
| G-03 | 无库位命令 | 运行时不能新建库位；本包以配置种子提供 3 个库位 | 需 Mika 决定是否补命令 |
| G-04 | 无服务端导入动作 | 只能受限管理端写入；脚本无法以真实身份重放命令 | 集成阶段实现写入器，或由 Mika 评估增加受限导入命令 |
| G-05 | 图片需真实上传取得 fileID | 本包 `images: []`，不得用公网占位图冒充 | 需授权目标环境后补拍补传 |
| G-06 | 无移位命令 | 移位不可演示 | 与 G-03 一并考虑 |
| G-07 | 无供应商主档 | 只有寄样上的 `supplier` 文本 | 产品范围待定 |
| G-08 | 敏感查看/导出权限未决 | 种子不扩权；成本/联系人仅管理员可读 | 业务待决，默认拒绝 |

数据包**未伪造**以上任何一种能力；场景覆盖表与 `manifest.cjs` 的 `UNSUPPORTED` 一致。

## 8. 文件与命令

```bash
node scripts/demo/cli.cjs plan          # 生成 + 97 项校验 + 容量，失败退出码 1
node scripts/demo/cli.cjs build --out scripts/demo/.out/seed.json
node scripts/demo/cli.cjs verify --payload scripts/demo/.out/seed.json --ledger scripts/demo/.out/seed.json.ledger.json
node scripts/demo/cli.cjs selftest      # 确定性 / 幂等 / 重置守卫 / 历史样品不发码 10 项自证
node scripts/demo/cli.cjs reset-preview --current live.json --seed scripts/demo/.out/seed.json
node scripts/demo/cli.cjs apply --seed seed.json --current live.json --identities ids.json \
  --target envId=<环境ID> [--approvals approval.json] [--confirm-write]
```

- `scripts/demo/manifest.cjs`：场景与契约、身份槽位、库位配置、未覆盖清单
- `scripts/demo/clock.cjs`：确定性虚拟时钟
- `scripts/demo/generate.cjs`：真实 handler 重放生成
- `scripts/demo/verify.cjs`：契约/引用/六数/隐私/容量校验、成员重绑定、重置守卫
- `scripts/demo/apply.cjs`：导入守卫与审核包（不自行写入）
- `scripts/demo/cli.cjs`：命令入口；`scripts/demo/README.md`：用法与统计
- `scripts/demo/.out/`：生成物，已 gitignore

## 9. 当天剩余实施步骤（14:00 数据交付 / 16:00 冻结 / 18:30 交付）

1. **固定候选版本后重跑**：把生成器指向集成 SHA（`cloudfunctions/sencheWarehouse/{handler,warehouse}.js`），
   重跑 `plan`，确认契约与容量；PR #5 合入后按其协议补 `typeId` 显式选档等参数。
2. **授权与写入**：拿到经确认的演示目标四元组 + 管理员 OpenID 映射后，实现受控写入器
   （备份 → CAS → 写后核对），按本文第 5 节产出 `before/after` 数量证据。
3. **真实账号绑定核对**：管理员/采购 A/采购 B/停用测试账号各一次 `getSnapshot`，
   核对可见范围与敏感字段裁剪；非成员直调被拒。
4. **图片链路**：在授权目标上传 1–2 张有权素材，取得真实 fileID 后回填对应寄样并重新校验，
   不用公网图片。
5. **彩排一次**：按演示顺序跑一遍，记录容量峰值、每一步数量变化与失败恢复入口；
   结果交 CDPF-20 做真实验收、CDPF-21 做彩排交付。

需要 Mika / 业务确认的事项：库位与移位是否补命令（G-03/G-06）、是否增加受限导入命令（G-04）、
补到 schema 的落地时间（G-01）、敏感查看/导出授权（G-08）、演示目标授权与管理员 OpenID。

## 10. 风险与回退

- **协议漂移**：重放对 schema 敏感，PR #5 合入后必须重跑；报错即视为数据需重生成，不降级兼容。
- **误换锁**：导入会整体替换成员表；守卫拦住未映射成员，`identities.admin` 必须为当前已绑定管理员。
- **容量**：当前 10.7%，彩排会持续增长；以固定候选版实测峰值为准，超 75% 先减重复实体。
- **回退**：写入前保存文档快照与存储清单；回退只恢复该快照，不反向迁移 schema、不删审计。
- **边界**：本轮只新增 `scripts/demo/` 与本文；未改云函数、共享服务、业务页面、PR #5 分支，
  未部署、未写云端、未创建付费资源。
