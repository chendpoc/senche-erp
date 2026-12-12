# **森澈样品仓储管理系统演进方案：完整网页后台 \+ 微信小程序 \+ 统一业务 Server**

文档路径：`specs/cloudbase-run-unified-backend-plan.md`  
适用对象：产品负责人（评审与决策）、研发团队（拆解工作包与排期）  
规划定位：架构与实施 Plan（仅调研与规划，不涉及代码改动）

> 历史方案。当前版本以 [森澈 ERP 1.0.10 项目总览](../docs/senche-erp-1.0.10/README.md) 的 CloudBase 目标和认证架构为准。

# **0\. 调研基线、已查核资料与缺失材料说明**

## **0.1 实际查核的代码基线与资料**

* **远端仓库与分支**：[chendpoc/senche-erp](https://github.com/chendpoc/senche-erp)，默认分支 `main`。  
* **最新核实提交**：`a70277e`（`Resolve warehouse identity from CloudBase runtime metadata (#106)`），以及近期关联提交 `#97`–`#105`（覆盖上海 `combined-pony` 演示环境配置、私有/共享 PostgreSQL 迁移与会话鉴权、一致性共享快照读取、首次管理员手机号预留匹配、PG 环境 `wx-server-sdk` 打包等）。  
* **已核实的核心代码与测试资产**：  
  * 根配置与脚本：`package.json`、`pnpm-workspace.yaml`、`cloudbaserc.json`、`scripts/postgres-{bootstrap,import}.ts`、`scripts/migrate-shared.ts`；
  * 小程序端（`apps/miniprogram`，原生 \+ TDesign，13 个页面）：`samples`、`auth-gate`、`my-tasks`、`product-card`、`sample-query`、`sample-export`、`sample-detail`、`sample-gallery`、`sample-form`、`sample-receive`、`membership`、`categories`、`shelves`；  
  * Web 后台端（`apps/web`，原生 TS 5.9 \+ HTML/CSS）：`src/{access,client,excel,flow}.ts`，目前由云函数 `adminHttp` 托管并通过 Cloudflare 暴露于 `https://senche.space/mini`；  
  * 服务端与 PostgreSQL 模块（`cloudfunctions/sencheWarehouse`）：`index.js`、`handler.js`、`warehouse.js`、`membership.js`、`admin/http.ts`、`export/index.ts`、`postgres/001_schema.sql`–`015_excel_job_snapshot.sql`、`postgres/{database,migrate,repositories,snapshot,workspace,bff,auth,auth-captcha,rbac*,shared-mp-auth,shared-warehouse-read,flow-*,excel-*}.ts`；
  * 原稿引用的历史业务基线（本轮未复测 PG）：隔离 PG 测试 `31/31` 全绿；P0 已核实并收口"旧批次逐批累计入库/待核对"与"导出经办人及盲审防侧信道筛选"两项缺口；  
  * 真实业务表单与流程图：`样品小程序环节表格.xlsx`（`总节点`、`买手&小心`、`非食品BOM表`、`食品BOM表`）与样品状态示意图；  
  * 官方技术文档：[CloudBase PG 模式概述](https://docs.cloudbase.net/quick-start/pg-overview)、[CloudBase PostgreSQL 连接指南](https://docs.cloudbase.net/database/postgresql/connecting-to-postgresql)、[CloudBase PostgreSQL HTTP API](https://docs.cloudbase.net/http-api/pgdb/postgresql-restful-api)、[CloudBase 云托管介绍](https://docs.cloudbase.net/run/introduction)、[微信小程序订阅消息开发指南](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/subscribe-message.html)。

## **0.2 原稿来源与本机复核范围**

以下为附件作者撰稿时的材料限制，本机已定位四组 DOCX 和已有上线计划。原作者当时未能直接读取原文，Plan 中凡涉及对应编号或文档细则之处均已显式标注「待本地核对」：

* **本机未跟踪文件**：`/Users/chenjiayu/WeChatProjects/senche-erp` 下的 `specs/combined-pony-admin-rollout.md` 与 `docs/prd/`（云端环境无法访问本机磁盘）。  
* **未直接读取正文的远端文档与 Issue**：`AGENTS.md`、`CONTRIBUTING.md`、`specs/prd-{postgresql,rbac,workflow,excel}.md`、`docs/warehouse-web-admin.md`、`docs/phone-admission.md`，以及 GitHub **Issue \#70–\#78、\#86、\#107** 的逐字正文（受私有仓库访问策略限制未能拉取原文；本 Plan 严格依据已核实的仓内代码结构、提交记录、本会话 01–04 分阶段文档与项目负责人提供的事实进行推演，不编造未读条目）。

本轮本机在 `a70277e` 执行 `sh scripts/test-business.sh`，481 项通过。该命令覆盖 JS/TS 业务回归；PG 集成套件需要隔离 PostgreSQL 和独立测试命令。云托管写入、微信授权和真机撤权仍待现场验证。

# **1\. 交付范围、现状盘点与能力拆解**

## **1.1 角色 × 业务动作全景矩阵**

关键业务约束：**「收样」与「确认入库」是两个独立业务动作**（收样登记物流/到货与异常，确认入库完成货位上架、品编/二维码生成及库存生效）；外部买手仅看本人提交样品，内部买手按授权可看同仓样品，核价与品控在定品后执行盲审（屏蔽买手信息）。

| 业务域 | 核心角色 | 业务动作 | 网页入口（apps/web） | 小程序入口（apps/miniprogram） | 权限范围（Data Scope） | 当前完成度 | 验收证据 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **准入与撤权** | 超级管理员、仓储主管 | 白名单增删改停、批量导入、成员审核/禁用、角色与菜单分配、实时撤权踢下线 | `access.ts`（白名单/成员/角色管理） | `pages/auth-gate`、`pages/membership`（仅按权展示） | 全仓（`ALL`）；撤权秒级吊销 `mp`/`web` 会话 | 核心 PG 代码与单测已落地；云端 `/mini` 写路径待端到端验收 | 网页新增白名单 \-\> 真机授权通过 \-\> 网页撤权 \-\> 旧会话再提交返回 401 |
| **样品及批次** | 外部买手、内部买手、工厂销售、管理员 | 样品提报（现场/快递）、批次关联、快递单号随时补录、台账查询 | 样品台账列表与详情（`client.ts`） | `pages/sample-form`、`pages/samples`、`pages/sample-query`、`pages/sample-detail` | 外部买手 `SELF`（仅本人）；内部买手按授权同仓；管理员 `ALL` | 主干读写、快查与 PG 共享读已落地；需接通统一 Server 写路径 | 买手提报样品后，网页同仓管理员立即读到同一 `sample_id` 与批次号 |
| **收样与确认入库** | 仓管（小心）、管理员 | **动作一：收样**（签收核对、未认领包裹关联、异常/迟到件登记）；**动作二：确认入库**（分配货架、品类自动编码、生成二维码、食品临期提醒、批次累计对账） | 仓储收样/入库管理视图与异常处置 | `pages/sample-receive`、`pages/shelves`、`pages/categories` | 仓管 `DEPT_AND_CHILD` / 指定仓；买手只读进度 | 逐批核收对账（含补到/隔离/冲销/已处置/待核对）P0 已修复并过测；需统一 Server 事务上云 | 多次收样 \+ 确认入库后，累计入库数、待核对标记与货位三端（快查/详情/XLSX）一致 |
| **流程与动态表单** | 买手、样品管理、核价、品控、设计、仓配、总办、赵总 | 会前串行准入（样品管理/初筛核价/产品会决策）；定品后 5 路并行会签；阶段内 `supplement` 补录 / `update` 更新 / `submit` 提交 / `reject` 退回；跨表单自动算式（重量/体积/排期） | `flow.ts`（流程版本发布、节点表单、权限矩阵） | `pages/my-tasks`、`pages/sample-detail`、`pages/sample-form` | 按「节点 × 角色 × 字段」五态权限控制；核价/品控对买手字段强制 `hidden` 盲审 | `flow-*` 引擎与 `009`–`011` 迁移已落仓；需按《样品小程序环节表格.xlsx》做 P1 规则对齐 | 并行会签、盲审接口不含买手字段、跨表单重量/排期自动重算测试全绿 |
| **库存与领用追溯** | 仓管、管理员、人事、总办 | 货架调整、领用/归还/处置、临期提醒、产品库资源池留痕、人事月度劳务买手入库统计 | 库存台账、处置记录、总办/人事统计视图 | `pages/shelves`、`pages/sample-detail` | 人事仅看月度入库聚合数；仓管与管理员管库存明细 | 货架与处置基础逻辑已在仓内；人事/总办聚合看板需按新流程图复核补齐 | 领用/处置流水与现存量对账一致；人事视图不泄露无关明细 |
| **扫码双模式** | 买手、仓管、管理员、产品会汇报人 | **普通扫码**：查样品/收样；**产品会汇报模式（转产品卡）**：大屏投屏 \+ 手机扫码看进度/核价/价格 | 电脑端产品卡投屏联动（待接通） | `pages/product-card`、`resolveCode` 扫码入口 | 未过「样品管理+核价」初审普通扫码不显信息，且仅管理员/本人可扫；产品卡需汇报权限 | `pages/product-card` 已建页；初审门槛与双模式权限需 P1 真机复核 | 未过初审样品普通扫码被拒；过审样品在汇报模式展示产品卡 |
| **附件管理** | 买手、品控、设计、仓管 | 样品图、资质照、验厂报告、设计图签名直传与回显 | 附件预览与下载 | `pages/sample-gallery`、`reserveSamplePhoto` | 随所属样品 `data_scope` 与字段可见性受控 | `photo-upload.js` 与 `flow-attachment.ts` 已落地，\#102 已剔除本地签名密钥 | 真机上传附件至 COS/云存储并在网页端正常鉴权预览 |
| **Excel 导入导出** | 买手、核价、仓管、管理员 | 台账筛选导出（含原提报人/现负责人/收样经办人）；受保护固定字段模板导出；食品/非食品 BOM 双角色分区锁定；两阶段零信任导入（预检 \+ 落库） | `excel.ts`（模板管理、下载、预检、错误回执、确认导入） | `pages/sample-export`（台账导出与模板链接） | 需 `sample:export:xlsx` / `sample:import:xlsx` \+ `data_scope`；盲审混合导出隐藏买手并拒绝负责人筛选 | `excel-*` 模块、`012`–`015` 迁移与 P0 盲审导出已落地；BOM 双栏与服务端重算待 P2 核验 | 篡改只读列/BOM 公式格被拦截；盲审导出买手列全空；导入生成完整 `field_diffs` |
| **审计与留痕** | 超级管理员、审计/总办 | 登录/撤权/角色变更审计（`sys_audit_log`）、表单补录更新留痕（`wf_form_submission`）、导入任务明细日志 | 审计日志查询与导出 | 样品详情变更时间轴 | 仅管理员/审计只读，不可删改 | PG 审计表与写入点已建；需验证统一 Server 下所有写接口 100% 落审计 | 每次白名单变更、提报、入库、导入均有可追溯操作人、时间与 diff |

## **1.2 现有代码与 Issue（\#70–\#78、\#86、\#107）复用与缺口分类**

注：因未能直接拉取 GitHub Issue `#70–#78`、`#86`、`#107` 原文，下表基于仓内已落地的真实模块与本会话确认的架构目标进行归类，研发团队开工前请在本地仓库核对各 Issue 具体编号并逐条勾稽。

* **可直接复用的既有代码能力（高成熟度）**：  
  * PostgreSQL 完整 Schema 迁移（`001_schema.sql`–`015_excel_job_snapshot.sql`）、`pg.Pool` 连接配置、Repository 与乐观锁事务封装；  
  * `postgres/bff.ts` 内部业务分发器（`dispatchAuth`、`dispatchRbac`、`dispatchFlow*`、`ExcelFiles`、`createGateway`）；
  * RBAC 权限、手机号 HMAC 白名单、逐批入库/待核对对账、盲审导出口径（P0 已收口）；  
  * 小程序 13 个页面与 Web 后台 `access.ts`/`flow.ts`/`excel.ts` 前端视图层。  
* **属于部署与链路接入缺口（架构演进主战场，对应 Issue \#107 核心）**：  
  * 将现有打入云函数包的 `admin/http.ts` 与 `postgres/bff.ts` 抽离并容器化部署为 **CloudBase Run 统一 Node.js Server**；
  * 打通 Cloudflare（`senche.space`）-\> CloudBase Run 的生产路由、TLS、同源 Cookie（`HttpOnly; Secure; SameSite=Strict`）与真实管理员端到端登录；  
  * 打通 **微信云函数（身份桥接）-\> CloudBase Run（统一 Server）** 的可信身份签发与验签链路；  
  * 核实并打通 **CloudBase Run \-\> 共享型 `combined-pony` PostgreSQL** 的生产级事务写通路（当前云端仅核对到 `senche_mp_auth_v1`、`senche_mp_read_v1` 两个只读/鉴权 RPC）。  
* **仍需开发或业务对齐收口的能力**：  
  * P1：按《样品小程序环节表格.xlsx》与状态图补齐或核验定品后 5 路并行会签/汇合闸口、核价按品类自动分配、跨表单自动算式及产品会大屏汇报模式；  
  * P2：按真实《食品BOM表》/《非食品BOM表》核验双角色分区解锁与服务端高精度公式重算；  
  * 独立能力（非基础仓储阻塞项）：**微信服务通知（订阅消息）** 完整发送链路；  
  * 工程基线维护项：核对附件所记载的历史环境中的 4 项故障（1 个模拟云 UI 命令、3 个 Windows Git hook 测试）。

## **1.3 微信服务通知能力划界（与基础仓储上线解耦）**

当前源码中尚未发现完整的订阅消息发送链路。**建议明确将"基础仓储系统上线"与"微信服务通知验收"拆分为两个独立里程碑**，基础仓储上线不被通知审批阻塞。微信服务通知的独立依赖清单如下：

* **模板依赖**：需在微信公众平台按小程序服务类目申请对应一次性订阅模板（普通商业/内部工具类目通常仅支持一次性订阅，难以获批长期订阅），并注意字段格式强限制（如 `thing.DATA` ≤ 20 字符、`character_string.DATA` ≤ 32 字符）。  
* **用户订阅依赖**：必须在小程序端真实用户**点击事件**内调用 `wx.requestSubscribeMessage`（单次最多 5 个不同标题模板），用户每次同意仅获得 1 次下发额度，需在服务端记录用户剩余订阅次数。  
* **触发事件与异步解耦**：在统一 Server 内通过事件表/异步队列（Outbox 模式）解耦核心业务与消息发送（典型触发点：入库确认、审核驳回补录、定品并行任务派发），避免微信 API 超时拖垮主事务。  
* **真机送达验收**：开发版/体验版/正式版需正确传入 `miniprogram_state`（`developer`/`trial`/`formal`），且必须以微信真机实际收到服务通知卡片、点击跳转目标详情页为准（模拟器无法替代）。

# **2\. 系统边界与信任模型**

## **2.1 端到端调用关系拓扑**

系统演进后的唯一业务大脑为 **CloudBase Run 统一 Node.js Server**，数据唯一真相源为 **CloudBase PostgreSQL**，微信云函数退化为极薄的**微信生态可信身份桥接层**：

* **Web 浏览器链路**：  
  `浏览器（Web 后台）` \-\> `Cloudflare（senche.space 域名入口 / WAF / TLS / 路由转发）` \-\> `CloudBase Run（统一 Node.js Server：托管静态资源 + 提供 /api/*）` \-\> `CloudBase PostgreSQL（业务数据与会话/审计）` \+ `CloudBase 云存储/COS（签名直传附件）`  
* **微信小程序链路（登录/手机号授权）**：  
  `微信小程序` \-\> `微信云函数（sencheAuthBridge：在微信可信运行时获取 wxContext.OPENID/UNIONID 与 getPhoneNumber 手机号，签发 60 秒短时签名断言）` \-\> `CloudBase Run（验签断言、查白名单与角色、签发业务会话 Token）` \-\> `CloudBase PostgreSQL`  
* **微信小程序链路（日常业务读写）**：  
  `微信小程序（携带业务 Access Token）` \-\> `Cloudflare（https://senche.space/api/mp/*）` \-\> `CloudBase Run（实时查库鉴权 + 事务读写 + 审计）` \-\> `CloudBase PostgreSQL` \+ `CloudBase 云存储/COS（凭 Server 下发的临时签名直传图片）`  
  *(备选过渡期：若小程序业务域名备案尚未就绪，可先经轻量微信云函数透传至 CloudBase Run 内网/HTTPS，待域名配置完成后切直连 Cloudflare。)*

## **2.2 四权归属边界**

| 职责 | 唯一归属组件 | 严禁越权行为 |
| :---- | :---- | :---- |
| **验证身份** | 微信身份由**微信云函数**取证并签名；账号密码与业务会话由 **CloudBase Run Server** 核验 | 严禁浏览器或小程序客户端自报 `openid`、`userId`、`phone` 或 `workspaceId` |
| **决定权限** | **CloudBase Run Server**（每次请求实时查 PostgreSQL 核验 `status`、`token_version`、角色权限码与 `data_scope`） | 严禁信任 JWT 内嵌静态角色或前端传入的角色/盲审标记 |
| **执行写入** | **CloudBase Run Server** 经由 PostgreSQL 事务执行（或经受控 `SECURITY DEFINER` RPC 事务执行） | 严禁浏览器、小程序或外部脚本绕过 Server 直接写核心业务表 |
| **记录审计** | **CloudBase Run Server** 在业务写入的**同一数据库事务**内写入 `sys_audit_log` / `wf_form_submission` | 严禁事后异步补写导致"业务成功但审计丢失" |

## **2.3 身份传递、仓库绑定与撤权失效机制**

* **Server 如何信任微信身份（防客户端自报）**：  
  * 小程序调用微信云函数 `authBridge`（仅传入 `getPhoneNumber` 返回的一次性 `code`）。  
  * 云函数通过微信原生可信上下文 `cloud.getWXContext()` 获取 `OPENID`/`UNIONID`，通过 `cloud.openapi.phonenumber.getPhoneNumber` 换取明文手机号，随后使用云函数与 CloudBase Run 共享的高强度密钥（`WX_BRIDGE_SIGNING_KEY`，注入于环境变量/密钥管理，严禁入仓）生成 **HMAC-SHA256 / Ed25519 签名断言**：载荷包含 `{ iss: 'wx-cloud-bridge', openid, unionid, phone_e164, appid, jti, iat, exp: iat + 60 }`。  
  * CloudBase Run 收到断言后校验签名、`appid` 白名单、`exp` 未过期，并在 PostgreSQL（或短期防重放表）原子消费 `jti`（防 60 秒内重放），随后计算 `phone_hmac` 校验 `sys_mp_allowlist` 并签发正式会话。  
* **如何绑定仓库（Workspace Isolation）**：  
  * 借鉴 `#106` 运行时元数据解析原则，每个 CloudBase Run 服务实例通过启动环境变量（`SENCHE_WORKSPACE_ID`、`SENCHE_ENV_MODE=demo|prod`）或域名宿主映射强绑定唯一仓库，拒绝客户端请求体中任意覆盖 `workspace_id`；所有 SQL 查询与写入均在事务上下文中显式带入服务端绑定的 `workspace_id`。  
* **管理员撤权后已有会话何时失效**：  
  * 管理员在网页端执行「停用/移除白名单」「禁用成员」「解除微信绑定」或「变更角色」时，Server 在同一事务内：① 更新 `sys_mp_allowlist` / `sys_user` 状态；② 递增 `sys_user.token_version = token_version + 1`；③ 将 `sys_user_access_token` 中该用户对应端（或全端）活跃令牌置 `revoked_at = NOW()`；④ 写入 `sys_audit_log`。  
  * 因 Server 每次鉴权均实时核对 `token_version` 与 `revoked_at IS NULL`，**撤权事务提交完成后，买手已有会话的下一次任意 API 请求须返回与认证契约一致的拒绝响应**，小程序全局拦截器即刻清态并跳转 `pages/auth-gate`。

# **3\. 读写路径、共享 PostgreSQL 能力核实与失败处理**

## **3.1 `combined-pony-d8g6eu28363d20b29` 三层能力边界核实**

| 运行层级 | 当前已核实状态 | 能证明 / 承载什么 | 不能证明 / 存在的缺口 |
| :---- | :---- | :---- | :---- |
| **1\. 本地直连 PostgreSQL 测试**（`pnpm test:postgres`） | 附件记载历史结果 `31/31`（隔离 PG 实例，覆盖 `001`–`015` 迁移） | 证明 SQL Schema、Repository 事务、乐观锁与业务逻辑在标准 PG 协议下正确 | 不能证明上海区域共享型 `combined-pony` 的网络连通、连接池上限与云端角色权限 |
| **2\. 云端共享网关 / RPC 能力** | 已核对到 `senche_mp_auth_v1` 与 `senche_mp_read_v1` 两个森澈 RPC | 证明共享实例支持 `SECURITY DEFINER` 函数执行小程序鉴权与一致快照只读 | **尚无通用业务写 RPC**；无法直接靠这两个 RPC 完成白名单写入、样品提交与确认入库 |
| **3. CloudBase Run 访问共享 PG** | 已核对实例类型为 SHARED，云托管写入待验 | 通过托管网关执行限定用途的事务 RPC | 需验证服务身份授权、超时后重放、事务回滚和审计一致性 |

**共享 PostgreSQL 写入实现路径与最小验证方法**：

* **实例约束**：目标共享实例通过网关访问。现有连接池代码可作为本地 PostgreSQL 行为参照；共享实例所需的多表事务在数据库 RPC 内执行。
* **写入接口**：按白名单、样品提交、入库分别设计 RPC。事务内核对权限、仓库、版本和幂等标识，同时写业务事实与审计。收紧执行授权和对象访问范围。
* **WP-0 验证**：从隔离预览服务调用测试仓 RPC，分别验证授权写入、故意失败时整笔回滚、相同请求重试和并发提交。回读记录和审计，保存修订号、响应及耗时。

## **3.2 三大代表动作的事务边界、并发与失败处理**

| 维度 | 动作一：白名单变更（新增 / 停用撤权） | 动作二：样品提交（买手新建 / 节点提交） | 动作三：确认入库（对已收样批次确认上架） |
| :---- | :---- | :---- | :---- |
| **数据所有者** | `sys_mp_allowlist`、`sys_user`、`sys_user_access_token`（管理员写） | `biz_sample`、`wf_instance`、`wf_task`、`wf_form_submission`（买手/当前节点责任人写） | `biz_sample`、`biz_sample_unit`、`biz_shelf`、`wf_task`（仓管/小心写，独立于"收样"动作） |
| **事务边界** | 单事务：`SELECT ... FOR UPDATE` 锁白名单行 \-\> 更新状态/角色 \-\>（若撤权）更新 `sys_user.token_version + 1` 并吊销 `sys_user_access_token` \-\> 写 `sys_audit_log` \-\> `COMMIT` | 单事务：校验 `Idempotency-Key` \-\> 校验权限与字段五态规则 \-\> 写入/更新 `biz_sample`（带 `version`）-\> 建/推 `wf_instance` & `wf_task` \-\> 写 `wf_form_submission`（含 `field_diffs`）-\> 写 `sys_audit_log` \-\> `COMMIT` | 单事务：锁 `biz_sample` 与目标已收样批次行 \-\> 校验批次前置状态为"已收样未入库"且非隔离/冲销 \-\> 校验货架存在 \-\> 生成品类编码与二维码元数据 \-\> 更新 `biz_sample_unit` 状态与货位 \-\> 推进节点并写对账快照 \-\> 写 `sys_audit_log` \-\> `COMMIT` |
| **重复请求（幂等）** | 新增以 `(workspace_id, phone_hmac)` 唯一索引防重；撤权天然幂等（重复撤权返回当前已撤销态，不报错） | 请求头强制携带 `X-Idempotency-Key`（由客户端生成 UUID，入库 `sys_idempotency_key` 表 TTL 24h），同键重试直接返回首次成功响应，防止弱网双击生成双样品 | 以 `(sample_id, receipt_batch_id)` 入库确认状态 \+ `X-Idempotency-Key` 双重幂等，已确认入库的批次重复提交返回原入库单结果而非重复加库存 |
| **并发修改** | `SELECT ... FOR UPDATE` 串行化同一手机号白名单的编辑与撤权；若买手并发首次绑定，绑定事务同样锁该白名单行，确保撤权与绑定绝不竞态 | 更新/节点提交强制带 `expected_version`，SQL 条件 `WHERE id = $1 AND version = $2`，影响行数为 0 返回 `409 CONFLICT_VERSION_MISMATCH`，引导前端刷新重提 | 并发对同一收样批次分配货架或冲销时，通过 `biz_sample.version` 乐观锁 \+ 批次行锁拦截，后到请求返回 `409` 提示刷新最新收样批次态 |
| **请求超时处理** | 事务超时（8s）自动回滚；管理端按钮进入防重锁，超时后自动回查列表确认最终态 | 客户端超时不自动盲目换新 key 重试，而是携带**同一 `X-Idempotency-Key`** 发起重试或回查我的提交列表，避免产生脏数据 | 客户端超时后先调用只读查询核对批次是否已变为"已入库"，再决定是否原 key 重试 |
| **审计记录** | 同事务写 `sys_audit_log`（操作人、脱敏手机号、变更前后状态/角色、吊销令牌数） | 同事务写 `wf_form_submission`（完整快照 \+ `field_diffs` \+ `source_client`）与 `sys_audit_log` | 同事务写 `sys_audit_log`（收样批次号、原货位/新货位、入库件数、经办人 ID、核收时间戳，保障后续逐批对账有据可查） |

# **4\. 部署、切换、数据隔离与安全回滚方案**

## **4.1 统一 Server 与 Web 后台发布形态**

* **推荐形态（同源容器一体化发布）**：将统一 Node.js Server（复用 `cloudfunctions/sencheWarehouse/postgres/` 业务逻辑与 HTTP 路由层）与 `apps/web` 构建产物打包为单一 Docker 镜像，部署至 **腾讯云托管 CloudBase Run**（生产建议“白天持续运行 \+ 夜间自动缩容”或持续运行至少 1 实例，避免冷启动影响 Web 体验）。  
* **管理端会话**：现有 Cookie 限定 Path=/mini。预览与切换均须验证真实浏览器发出的 Cookie 路径、Origin 及退出行为。初次迁移保留现有网页请求地址；新增 API 路径时独立验收会话范围。
* **健康探针与发布门禁**：镜像内置 `/api/health/live`（进程存活）与 `/api/health/ready`（PostgreSQL 连通性与当前 Schema 迁移版本核验），CloudBase Run 仅在就绪探针通过后才切入流量。

**切流前的已知兼容问题**：仓库内 Worker 仅向上游转发值为 64 位十六进制的 senche_admin Cookie，PG 网页认证则可写入 access_token.refresh_token 组合值。现有转发代码还固定指向 cloud1 网关。WP-1 应通过真实代理入口测试登录后的第二次请求、刷新与退出，并回读实际部署的 Worker 目标；单独请求登录页无法验证这三项。

## **4.2 现有 /mini 路由平滑切换与小程序版本配对**

1. **Cloudflare 渐进切流策略**：  
   1. **阶段 A（并存验收）**：保持现有 `https://senche.space/mini` 指向云函数 `adminHttp` 不动；在 Cloudflare 新增独立路由（如 `https://senche.space/app/*` 或 `https://admin-next.senche.space/*`）指向 CloudBase Run，完成浏览器全功能与第一条跨端闭环验收。  
   2. **阶段 B（灰度切换）**：在 Cloudflare Worker 中按管理员测试 Cookie/Header 将 `/mini` 流量灰度切至 CloudBase Run，观察错误率、P95 延迟与 PG 连接数。  
   3. **阶段 C（全量切流与观察期）**：将 `/mini` 全量切至 CloudBase Run；原云函数 `adminHttp` 保留只读/热备观察 7 天，确认无回退需求后再从云函数包移除 Web 静态资源。  
2. **小程序与后端版本配对**：  
   1. 小程序每次请求携带 `X-Client-Version` 与 `X-Api-Schema`，统一 Server 遵循**向后兼容至少 2 个已发布小程序版本**的原则（新增字段可选、老字段保留兼容期），确保微信审核窗口期内新老客户端同时可用。  
   2. 开发版、体验版与正式版小程序统一使用经核验的生产 Server；微信身份桥接固定部署到小程序绑定的 `senche-erp-env-d2gpc6fa34f0b10e2`，Server/PostgreSQL 仍留在 `combined-pony`。禁止在小程序包内硬编码可切换数据库或注入签名密钥的调试开关（沿用 `#102` 不打包本地签名密钥的纪律）。

## **4.3 演示环境（combined-pony）与正式环境数据隔离及迁移决策影响**

* **仓库隔离**：业务目标为 combined-pony。由服务端绑定仓库和凭据；上线前逐项验证会话、名单、样品、附件和 RPC 的隔离边界。
* **「已有样品/成员/白名单是否迁入正式仓」决策的影响面**：  
  * **受该决策直接阻塞的步骤**：① 正式仓初始化方式（空库执行 Seed 冷启动 vs. 运行 `scripts/postgres-import.ts` 迁入旧快照并核对行数/哈希）；② 首批管理员与存量买手白名单的初始化路径；③ 历史已贴纸质二维码的存量样品在正式仓是否需要继续可扫。
  * **决策前即可 100% 并行推进的工作（零阻塞）**：  
    1\. CloudBase Run 容器化打包、`combined-pony` 写通路探针（WP-0）；  
    2\. 微信云函数身份桥接 \+ 第一条跨端闭环在演示仓端到端跑通（WP-1）；  
    3\. 收样/确认入库解耦、P1 业务流程规则对齐、P2 BOM 模板核验及全部本地/云端自动化测试（WP-2 \~ WP-5）；  
    4\. Cloudflare 灰度路由脚本与备份/回滚演练。

## **4.4 切换前核对、备份、回滚条件与“已写入新数据”的安全回退**

3. **切换前核对与备份清单**：  
   1. 对目标 PG 库执行完整逻辑备份（`pg_dump --format=custom`）并验证可恢复；若涉及旧文档库迁移，同时导出 `senche_warehouse/main` JSON 快照留档。  
   2. 核对环境变量：`SENCHE_WORKSPACE_ID`、`DATABASE_URL`、加密/签名密钥、COS 存储桶与回调域名，禁止存在演示占位值。  
4. **触发回滚的硬条件（任一满足即刻触发）**：  
   1. 登录或微信身份桥接成功率 \< 99%，或核心写接口 5xx 持续超过 3 分钟；  
   2. 出现跨仓数据串读、盲审字段泄露或批次入库对账错账；  
   3. 数据库连接池耗尽导致持续超时且扩容无效。  
5. **新版本已写入数据时的安全回退策略（防数据丢失）**：  
   1. **铁律：严禁直接用切换前的旧备份全量覆写数据库**（否则会永久丢失切换后用户新提交的样品与入库记录）。  
   2. **向前兼容 Schema（Expand-Contract）**：升级阶段只做增表、增列、增索引，不执行破坏性的删列或改类型操作，保证旧版应用仍可读兼容结构。  
   3. **安全回退四步法**：① Cloudflare 开启 1–2 分钟只读维护提示，排空在途写请求；② 按时间戳锚点（`created_at >= cutover_time` 或 `updated_at >= cutover_time`）导出切换后新增/变更的业务与审计记录快照留存；③ 将路由切回旧版应用镜像（若仅是新 Server 代码缺陷，直接回滚 CloudBase Run 至上一个稳定修订版，无需动数据库）；④ 解除维护态后，根据导出的增量记录评估是否需要人工/脚本对账补偿。

# **5\. 分阶段实施工作包（对标 Issue \#107 拆解）**

*说明：以下工作包按「先验证底座 \-\> 打通第一条跨端闭环 \-\> 逐模块迁移与对齐 \-\> 生产切换与独立通知」的顺序编排，每个工作包均可独立评审、独立测试与独立回退。*

| 工作包 | 目标 | 前置依赖 | 改动范围 | 可观察结果 | 测试要求 | 回退方式 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **WP-0：底座探针与隔离基线** | 验证 CloudBase Run \-\> `combined-pony` 写通路（受控事务 RPC），固化环境与仓库绑定规范 | 无 | CloudBase Run Dockerfile、健康探针脚本、环境配置模板 | `/api/health/ready` 在上海云托管稳定返回 200，确认并发请求的提交、回滚结果与耗时 | 云端探针实测报告 \+ 并发写回滚日志 | 销毁测试云托管实例，不影响现有 `/mini` |
| **WP-1：第一条跨端闭环（核心里程碑）** | 落地统一 Node.js Server 骨架、微信身份桥接签发/验签、网页白名单增删撤权、买手提报与网页读取 | WP-0 确定数据库写通路 | 新增统一 HTTP Server 入口（复用 `postgres/bff.ts`）、微信轻量 `authBridge` 云函数、`apps/web` 对接新 API | 跑通「网页加白名单 \-\> 真机微信授权提报 \-\> 网页读到同一样品 \-\> 网页撤权 \-\> 旧会话再提交 401」完整闭环 | 隔离 PG \+ 共享云实例 \+ 浏览器 \+ 微信真机 4 层验收全绿 | Cloudflare 保持 `/mini` 指向旧云函数，零影响关闭新测试路由 |
| **WP-2：收样/确认入库解耦与附件直传** | 将收样登记与确认入库拆分为独立事务接口上云，接入逐批累计对账与签名附件直传 | WP-1 | `warehouse.js` / `postgres/gateway` 入库事务拆解、`photo-upload.js` 迁移至统一 Server、小程序 `sample-receive` 对接 | 网页与小程序完整区分「已收样待入库」与「已确认入库」，附件直传与回显稳定 | 多次收样/入库/冲销/幂等重试/超时回查测试 \+ 真机拍照上传验证 | 路由回退至 WP-1 稳定修订版，保留兼容 Schema |
| **WP-3：RBAC 完整治理与扫码双模式** | 打通网页端角色/菜单/数据权限管理、小程序按权限码裁剪入口、扫码普通门槛 vs. 产品卡汇报模式 | WP-1 | `apps/web/src/access.ts`、`apps/miniprogram` 权限裁剪与 `product-card` 汇报鉴权 | 外部买手仅见本人样品、内部买手按授权看同仓；未过初审普通扫码拦截，过审汇报模式正常展示 | RBAC 越权测试、双模式扫码接口与真机测试 | 回滚至 WP-2 镜像，权限表向前兼容 |
| **WP-4：自定义流程与 P1 业务规则对齐** | 对照《样品小程序环节表格.xlsx》核验并补齐定品后 5 路并行会签/汇合闸口、盲审脱敏、跨表单算式与动态排期 | WP-2, WP-3 | `postgres/flow-*.ts`、`apps/web/src/flow.ts`、`pages/my-tasks`、`pages/sample-detail` | 定品后自动派生 5 路任务；核价/品控接口彻底隐藏买手；重量/体积/排期自动重算 | 状态机并行 Fork/Join、盲审脱敏与跨表单算式测试全绿 | 流程版本冻结机制保证老版本实例不受影响，可停用新版本模板 |
| **WP-5：受保护 Excel 模板与 BOM 零信任导入（P2）** | 落地固定字段受保护模板导出、食品/非食品 BOM 双角色分区锁定与服务端公式重算防篡改 | WP-4 | `postgres/excel-*.ts`、`apps/web/src/excel.ts`、`pages/sample-export` | 买手与核价师导出 BOM 解锁区互斥；篡改只读列/公式格上传 100% 拦截；盲审混合导出买手列全空 | `exceljs` 锁格回读断言、篡改拦截测试、1,000 行预检性能测试 | 关闭 Excel 导入入口开关，保留只读台账导出 |
| **WP-6：生产灰度切流与独立通知里程碑** | 1\) 完成 `/mini` 灰度切流与正式仓初始化；2) 【独立子包】接入微信订阅消息模板、订阅采集与 Outbox 异步发送 | WP-1\~WP-5 通过 \+ 负责人明确迁移决策 | Cloudflare 路由规则、正式仓备份/迁移脚本；独立通知 Outbox 表与 `subscribeMessage.send` 服务 | 正式仓稳定运行 7 天无回滚；通知子包真机收到订阅卡片并准确跳回样品详情页 | 切换演练、回滚演练；通知子包单独真机送达验收 | `/mini` 按 4.4 节安全回退四步法切回；通知功能独立开关降级不影响仓储主流程 |

# **6\. 验收体系与第一条跨端闭环方案**

## **6.1 第一条跨端闭环 5 步验收脚本（WP-1 准出硬标准）**

1. **网页端加白名单**：超级管理员在真实浏览器打开 CloudBase Run 托管的网页后台并登录（验证 `HttpOnly` Cookie 生效）-\> 新增测试买手手机号白名单（赋予外部买手 `SELF` 角色）-\> 核查 `sys_mp_allowlist` 新增记录（仅存 `phone_hmac` 与 `phone_masked`）及 `sys_audit_log` 留痕。  
2. **微信真机授权与提交样品**：测试买手在微信真机打开体验版小程序 \-\> 触发 `getPhoneNumber` \-\> 经微信云函数 `authBridge` 换取短时签名断言 \-\> 统一 Server 验签建号并签发会话 \-\> 买手在 `pages/sample-form` 提交 1 条带图样品（带 `X-Idempotency-Key`）-\> 核查 `biz_sample`、`wf_instance`、`wf_form_submission` 事务落库成功。  
3. **网页端同源读取**：管理员在网页后台刷新样品台账 \-\> 立即读到同一 `sample_id`、相同品名、价格、图片附件与原提报人信息，确认**浏览器与小程序共用同一 PostgreSQL 真相源**。  
4. **网页端实时撤权**：管理员在网页后台停用/移除该买手白名单 \-\> 核查数据库内 `sys_user.token_version` 递增且 `sys_user_access_token.revoked_at` 置为非空，`sys_audit_log` 记录撤权动作。  
5. **旧会话二次提交被拒**：买手在微信真机**不重新登录**，持原有会话再次尝试提交或编辑样品 \-\> 统一 Server 立即返回与认证契约一致的拒绝响应，数据库无新增脏数据，小程序端自动跳转 `pages/auth-gate` 提示无权限。

## **6.2 四层测试与验证能力边界**

| 验证层级 | 能够证明什么 | 不能证明什么（必须由上层补足） |
| :---- | :---- | :---- |
| **1\. 本地自动化**（`pnpm typecheck`、`test:business`、隔离 PG `test:postgres`） | 代码类型安全、DDL 迁移幂等、业务逻辑、逐批对账、盲审防侧信道、乐观锁与幂等键逻辑正确 | 无法证明上海云端网络连通、Cloudflare 路由、微信真实签名换取与真机 UI 交互 |
| **2\. 共享云实例实测**（`combined-pony` 探针与集成测试） | 证明 CloudBase Run 在真实上海云端网络下对共享 PG 的连接池稳定性、事务读写/回滚能力与角色权限无误 | 无法证明浏览器 Cookie/HTTPS 策略与微信真实登录授权链路 |
| **3\. 真实浏览器验收**（经 `https://senche.space` 访问 Web 后台） | 证明 Cloudflare 转发、TLS、`HttpOnly; SameSite=Strict` Cookie、登录态保持、表格/导入导出交互与附件预览端到端可用 | 无法证明小程序 `wx.cloud`、真机 `getPhoneNumber` 与扫码/拍照体验 |
| **4\. 微信真机验收**（体验版/正式版真机实测） | 证明真实微信 `OPENID` 与 `getPhoneNumber` 换号、签名断言桥接、弱网幂等重试、扫码双模式、拍照签名上传及（独立阶段）订阅消息真实送达 | 回归成本高、不适合替代自动化做全分支逻辑覆盖 |

# **7\. 待决策清单与技术建议**

## **7.1 需产品 / 业务负责人拍板的事项**

| 序号 | 待决事项 | 推荐选项 | 影响范围 | 最晚决策节点 |
| :---- | :---- | :---- | :---- | :---- |
| **D1** | **存量样品、成员与白名单是否迁入正式仓** | 若旧仓存在真实在途样品与已贴纸质码，选**迁移并校验**；若旧仓仅内部测试数据，强烈推荐**正式仓空库冷启动**（仅导入正式员工白名单） | 正式仓初始化脚本、首次管理员引导、历史二维码兼容性 | **WP-6 正式切换前 5 个工作日**（不阻塞 WP-0\~WP-5） |
| **D2** | 正式业务仓如何在 combined-pony 内隔离 | 核对现有表、唯一约束及 RPC 的仓库作用域，在隔离测试仓验证后确定切换路径 | 身份、角色、审计及恢复边界 | 正式仓初始化前 |
| **D3** | **外部买手与内部买手数据边界及离职交接规则** | 外部买手严格 `SELF` 仅看本人；内部买手按部门/仓库授权看同仓；离职买手撤权后样品归属保留于产品库资源池并支持管理员批量转派负责人 | RBAC `data_scope` 配置与产品库资源池视图 | **WP-3 验收前** |
| **D4** | **/mini 切换窗口与旧云函数下线周期** | 先以灰度路径验收，选非业务高峰（如工作日 21:00 后）切换 `/mini`，旧云函数 `adminHttp` 保留 7 天热备后下线 | Cloudflare 路由变更、一线仓管使用连续性 | **WP-6 切流前 3 个工作日** |
| **D5** | **微信服务通知模板类目与上线排期** | 作为 **WP-6 独立子包**，不阻塞基础仓储系统上线；优先确认小程序主体类目可申请的一次性订阅模板及首批 2–3 个核心提醒节点（如入库确认、审核驳回） | 小程序类目审核、前端点击订阅埋点与 Outbox 异步发送 | **基础仓储切流后、通知子包开工前** |

## **7.2 已有充分证据支撑的技术建议（可直接采纳）**

6. **统一 Server 托管形态**：采用 CloudBase Run 单容器同源托管统一 Node.js Server \+ `apps/web` 静态资源，直接复用意图清晰的 `postgres/bff.ts` 模块与同源 `HttpOnly` Cookie 安全模型。
7. **微信身份零信任桥接**：微信云函数只做极薄的身份取证与 60 秒短时签名断言签发，所有业务权限、仓库绑定、事务写入与审计收口至 CloudBase Run Server，彻底杜绝客户端自报身份。  
8. **共享 PG 写入**：优先在隔离仓验证受控事务 RPC 的授权、提交、回滚与重试。
9. **工程基线故障独立治理**：附件所述其他环境中的 4 项历史故障（1 项模拟云 UI 命令、3 项 Windows Git hook 测试）在对应环境复现后再决定是否建 Issue，不阻塞且不混入统一后端演进工作包。
