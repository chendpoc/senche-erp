# Web V1.0 实施计划

**CFG-V21**　按定义与库存、配置画布、跨端办理、组织授权、隔离库验收分批实施。保留历史实例与旧版只读画布。 详见[配置中心 V2.1](workflow-v21.md)。

[总纲](PRD.md) · [验收矩阵](acceptance.md) · [基线与进度](README.md)

先核对契约，沿用已有接口完成一条可操作、可回归的业务路径。需求编号用三位数字，任务用两位数字，如 SMP-008 → SMP-08 → AC-SMP-08。表中交付列界定建议 PR 范围，验收列直达用例。编号不决定排期或 PR 数量。

## 里程碑

| 阶段 | 规模 | 进入条件与交付结果 |
|---|---|---|
| 0 契约盘点 | M | 对照 main 和工作区，逐项核对授权、路由、状态与数量。先解决受影响任务的待定规则，锁定旧字段语义和验收数据 |
| 1 基础框架 | L | WEB-01～04 建立菜单、授权回退、表格和选择页。旧入口逐个迁移，新页面可用前保留原入口 |
| 2 样品闭环 | XL | 先 SMP-09 量化对账，再完成列表、详情、批次、移库、归档与交接。先用已有主数据、角色与冻结流程验证 |
| 3 供应商与货架分类 | XL | SUP、INV 完成关联查询及维护，复验风险、占用与编码约束 |
| 4 组织权限 | XL | IAM 完成授权管理和双端加入，验证撤权、并发及跨仓隔离 |
| 5 流程与模板 | XL | CFG 完成配置、冻结及导入。用新旧实例复验阶段 2 的运行路径 |
| 6 审计与综合验收 | L | AUD 汇总查询、脱敏与回归。按矩阵分开记录浏览器、真机、自动化、发布证据 |

阶段是交付顺序。每个写操作随功能交付服务端鉴权、版本检查、幂等和事务审计。已有权限、审计和流程运行能力从阶段 0 起复用。表中依赖指具体可复用的结果，可先交付选择器、查询或契约，再切换入口，避免等待整个模块。

## 估算与拆分

- S 约 0.5–1 人日，局部交互或复用已有接口。M 约 1–3 人日，完整页面或单个操作含回归。
- L 约 3–5 人日，涉及跨端、事务或复杂权限。XL 超过 5 人日，只用于阶段，实施前必须拆至 S/M/L。
- P0 是本期核心路径，P1 可单独交付。规模不代表优先级，估算不作为工期承诺。先扣除已有能力，再估剩余工作。
- 端别中“服务”含 Nest 与所需 PostgreSQL 契约，“双端”指 Web 和小程序，涉及共享写入时并核共享 RPC 与直连路径。仅标 Web 的任务仍须验证现有服务端拒绝越权。

## 复用与迁移

| 已有入口或能力 | 最小改动及切换条件 |
|---|---|
| /master 与三个子路由 | 沿用 master 查询与维护接口及子路径，分至供应商、货架与分类两组。旧根路径跳首个授权子页 |
| /inbound | 复用 inbound/receipts、claim、confirm 和 #176 选批器。详情可独立完成登记、认领、确认后，旧链接有样品则进详情，否则进选择页。保留只有入库权者的授权路径 |
| /scan | 隐藏独立菜单，保留原扫码解析与权限检查，结果进入对应详情。无效码提示重新选择 |
| /access、/excel、/audit | 复用现有路由，分别归组织、配置、审计。先补缺少的管理动作，不重写认证与导入服务 |
| #173～#175 | 复用库存投影、货位筛选和完整分页。验证大集合与跨端口径，避免新增全量逐行详情请求 |
| 工作区 037～039 | 分别核对成员邀请、样品投影及操作审计，先评审已有差异再补缺口。特别比对 038 重定义投影后盲审与 036 数量语义 |

## 任务表

状态按本次盘点记录，详见[进度说明](README.md)。依赖列列出前置任务，所有任务默认依赖阶段 0。各行的交付边界包括对应回归测试。

### 公共导航与页面

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="web-01"></a>WEB-01 | [默认入口与六模块](PRD.md#web-001) | M | P0 | — | Web | 部分实现 | [用例](acceptance.md#ac-web-01) |
| <a id="web-02"></a>WEB-02 | [路由与权限回退](PRD.md#web-002) | M | P0 | WEB-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-web-02) |
| <a id="web-03"></a>WEB-03 | [统一列表](PRD.md#web-003) | M | P0 | — | Web | 开发中，未合并 | [用例](acceptance.md#ac-web-03) |
| <a id="web-04"></a>WEB-04 | [详情引导与入口迁移](PRD.md#web-004) | M | P0 | WEB-02 | Web | 开发中，未合并 | [用例](acceptance.md#ac-web-04) |

### 样品管理

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="smp-01"></a>SMP-01 | [样品列表与筛选](modules/02-samples.md#smp-001) | M | P0 | WEB-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-smp-01) |
| <a id="smp-02"></a>SMP-02 | [提报、编辑与附件](modules/02-samples.md#smp-002) | L | P0 | SMP-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-smp-02) |
| <a id="smp-03"></a>SMP-03 | [三区详情](modules/02-samples.md#smp-003) | M | P0 | SMP-01、WEB-04 | Web、服务 | 开发中，未合并 | [用例](acceptance.md#ac-smp-03) |
| <a id="smp-04"></a>SMP-04 | [只读流程图](modules/02-samples.md#smp-004) | M | P0 | SMP-03 | Web | 开发中，未合并 | [用例](acceptance.md#ac-smp-04) |
| <a id="smp-05"></a>SMP-05 | [业务时间线](modules/02-samples.md#smp-005) | M | P0 | SMP-03 | Web、服务 | 开发中，未合并 | [用例](acceptance.md#ac-smp-05) |
| <a id="smp-06"></a>SMP-06 | [阶段表单与动作](modules/02-samples.md#smp-006) | L | P0 | SMP-03 | Web、服务 | 开发中，未合并 | [用例](acceptance.md#ac-smp-06) |
| <a id="smp-07"></a>SMP-07 | [登记与追加批次](modules/02-samples.md#smp-007) | L | P0 | SMP-03、SMP-09 | 双端、服务 | 需确认业务规则 | [用例](acceptance.md#ac-smp-07) |
| <a id="smp-08"></a>SMP-08 | [选批与确认入库](modules/02-samples.md#smp-008) | M | P0 | SMP-07 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-smp-08) |
| <a id="smp-09"></a>SMP-09 | [数量与逐批对账](modules/02-samples.md#smp-009) | L | P0 | — | 双端、服务 | 需确认业务规则 | [用例](acceptance.md#ac-smp-09) |
| <a id="smp-10"></a>SMP-10 | [移库与库存记录](modules/02-samples.md#smp-010) | L | P0 | SMP-08 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-smp-10) |
| <a id="smp-11"></a>SMP-11 | [分批、短收与补到](modules/02-samples.md#smp-011) | L | P0 | SMP-08 | 双端、服务 | 需确认业务规则 | [用例](acceptance.md#ac-smp-11) |
| <a id="smp-12"></a>SMP-12 | [归档与恢复](modules/02-samples.md#smp-012) | M | P0 | SMP-09、SMP-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-smp-12) |
| <a id="smp-13"></a>SMP-13 | [批量转派与交接](modules/02-samples.md#smp-013) | M | P0 | SMP-01 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-smp-13) |

### 供应商管理

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="sup-01"></a>SUP-01 | [供应商列表与档案](modules/01-suppliers.md#sup-001) | M | P0 | WEB-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-sup-01) |
| <a id="sup-02"></a>SUP-02 | [资质与详情](modules/01-suppliers.md#sup-002) | M | P0 | SUP-01、WEB-04 | Web、服务 | 未实现 | [用例](acceptance.md#ac-sup-02) |
| <a id="sup-03"></a>SUP-03 | [风险与资质审核](modules/01-suppliers.md#sup-003) | L | P0 | SUP-02 | Web、服务 | 未实现 | [用例](acceptance.md#ac-sup-03) |
| <a id="sup-04"></a>SUP-04 | [关联样品与停用](modules/01-suppliers.md#sup-004) | M | P0 | SUP-01、SMP-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-sup-04) |

### 货架与分类管理

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="inv-01"></a>INV-01 | [货架列表与启停](modules/03-shelves-categories.md#inv-001) | M | P0 | WEB-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-inv-01) |
| <a id="inv-02"></a>INV-02 | [货位详情与二维码](modules/03-shelves-categories.md#inv-002) | M | P0 | INV-01、WEB-04 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-inv-02) |
| <a id="inv-03"></a>INV-03 | [多级类别树](modules/03-shelves-categories.md#inv-003) | M | P0 | WEB-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-inv-03) |
| <a id="inv-04"></a>INV-04 | [编码与食品属性](modules/03-shelves-categories.md#inv-004) | L | P0 | INV-03 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-inv-04) |
| <a id="inv-05"></a>INV-05 | [类别详情与统计](modules/03-shelves-categories.md#inv-005) | M | P1 | INV-03、SMP-09 | Web、服务 | 未实现 | [用例](acceptance.md#ac-inv-05) |

### 组织与权限

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="iam-01"></a>IAM-01 | [成员与部门](modules/05-organization-rbac.md#iam-001) | M | P0 | WEB-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-iam-01) |
| <a id="iam-02"></a>IAM-02 | [邀请生成与作废](modules/05-organization-rbac.md#iam-002) | M | P0 | IAM-01 | Web、服务 | 开发中，未合并 | [用例](acceptance.md#ac-iam-02) |
| <a id="iam-03"></a>IAM-03 | [双端核销与身份](modules/05-organization-rbac.md#iam-003) | L | P0 | IAM-02 | 双端、服务 | 开发中，未合并 | [用例](acceptance.md#ac-iam-03) |
| <a id="iam-04"></a>IAM-04 | [角色与功能权限](modules/05-organization-rbac.md#iam-004) | L | P0 | IAM-01 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-iam-04) |
| <a id="iam-05"></a>IAM-05 | [数据范围与盲审](modules/05-organization-rbac.md#iam-005) | L | P0 | IAM-04 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-iam-05) |
| <a id="iam-06"></a>IAM-06 | [停用、解绑与撤权](modules/05-organization-rbac.md#iam-006) | L | P0 | IAM-01 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-iam-06) |

### 流程与模板配置中心

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="cfg-01"></a>CFG-01 | [流程与节点定义](modules/04-workflow-templates.md#cfg-001) | L | P0 | WEB-02 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-01) |
| <a id="cfg-02"></a>CFG-02 | [动作、条件与退回](modules/04-workflow-templates.md#cfg-002) | L | P0 | CFG-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-02) |
| <a id="cfg-03"></a>CFG-03 | [版本发布与归档](modules/04-workflow-templates.md#cfg-003) | L | P0 | CFG-02、CFG-05 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-03) |
| <a id="cfg-04"></a>CFG-04 | [动态表单](modules/04-workflow-templates.md#cfg-004) | L | P0 | WEB-02 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-04) |
| <a id="cfg-05"></a>CFG-05 | [字段权限矩阵](modules/04-workflow-templates.md#cfg-005) | L | P0 | CFG-01、CFG-04 | 双端、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-05) |
| <a id="cfg-06"></a>CFG-06 | [受保护模板](modules/04-workflow-templates.md#cfg-006) | L | P0 | CFG-03 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-06) |
| <a id="cfg-07"></a>CFG-07 | [预检与差异回执](modules/04-workflow-templates.md#cfg-007) | L | P0 | CFG-06 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-07) |
| <a id="cfg-08"></a>CFG-08 | [确认导入与历史](modules/04-workflow-templates.md#cfg-008) | L | P0 | CFG-07 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-cfg-08) |

### 操作审计日志

| 任务 | 交付边界 | 规模 | 优先级 | 依赖 | 涉及端 | 状态 | 验收 |
|---|---|---|---|---|---|---|---|
| <a id="aud-01"></a>AUD-01 | [事件与变更快照](modules/06-audit.md#aud-001) | L | P0 | — | 双端、服务 | 开发中，未合并 | [用例](acceptance.md#ac-aud-01) |
| <a id="aud-02"></a>AUD-02 | [日志检索与详情](modules/06-audit.md#aud-002) | M | P0 | WEB-02、AUD-01 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-aud-02) |
| <a id="aud-03"></a>AUD-03 | [审计脱敏与关联](modules/06-audit.md#aud-003) | M | P0 | AUD-02、IAM-05 | Web、服务 | 部分实现 | [用例](acceptance.md#ac-aud-03) |

### CFG-06～08 · Web Excel 云存储

1. 清理页面技术说明，保留工作簿选择、模板维护、导入导出与回执。
2. 复用原生云存储，按版本保存模板源文件、导入原件、导出文件和回执。仅服务端签发短期链接。模板更新保留旧文件，按当前权限生成可填写副本。
3. Nest 复用签名、字段投影与预检，CloudBase RPC 负责鉴权、版本核对、事务提交和审计。验收覆盖模板更新、历史下载、重复提交、失权和失败回滚。

### 样品详情与选品表单简化

1. 操作记录固定高度独立滚动。右侧通过标签切换当前任务、基本信息、会前资料、收样入库、批次和附件，保留库存直达链接。各仓储动作按权限显示，一次办理一件事。
2. 选品按单价直接填写，取消详细 BOM、自动成本与数值推导。保留必要的条件显隐、库存和审核规则，保留历史记录及旧流程。小程序使用现有 TDesign 表单控件。
3. 验证任务切换、表单值保留、权限、直接填价、仓配条件必填和滚动。仅本地实施。

### WEB-001 · 1.0.26 登录

按账号密码登录，取消图形验证码。先在 PostgreSQL 增加跨实例共享的失败计数与冷却，再接入两条 Nest 登录路径和 Web，最后部署并用临时测试账号验收。来源只做流量保护，用户名与手机号归并到同一账号。15 分钟内第 3、4、5 次失败分别等待 2、5、30 秒，再失败逐步延长至 5 分钟，成功清零。保留停用、版本、会话和审计规则。旧服务可回切，小程序、真实账号和业务数据不变。

### WEB-001 · 收样批次二维码

保留样品码。每次登记收样时，数据库生成唯一批次 ID，以 senche://receipt/ 加完整 ID 作为固定二维码内容。补货位、质检、确认入库沿用原码，历史批次无需回填。Web 收样批次、小程序历次收货均可出示。普通扫码复用样品可见性及初筛门禁，定位具体批次；作废、未认领或演示模式不开放批次查询。验收覆盖登记即有、不同批次不同码、跨端扫码及权限。

### 1.0.28 · 入库前准备
- 详情首屏按当前样品、绑定版本和实际收样批次展示建档、品类要求、已挂表单、收样、质检及审核。缺项优先，操作沿用已有权限与服务端校验。隐藏盲审、不可见表单和敏感内容。
- 顺序为待完善资料、待收样、待质检、待入库审核、待入库、已入库。首次审核与确认入库仍为同一事务，后续批次独立。失败可复检或关单，作废不参与。不改库存、资质及后续流程。
- 服务端给出只读进度，Web 和微信按同一结果展示并跳转。用同一样品验证跨端回读、切批、权限和重复确认。发布时保留上一版本和既有在途实例。

### 1.0.29 · 独立流程表单与批次填报
- 样品建档即对有范围的管理员可见。移除送审步骤，审核通过前由服务端校验基础资料和前置必填表，价格、规格选填。详情持续显示缺项。
- 节点主表和附表按任务、表单版本独立保存，不改样品资料。两端复用冻结定义，按权限显示当前办理项和历史。直连与 CloudBase 同步，保留并发、审计和盲审。
- 收样和质检分别只有一张填写表，固定数量或结论、原因等业务字段，附加已发布模板的自定义填空项和附件。批次独立，不跳过质检。附件支持 PDF、XLS/XLSX、DOC/DOCX、JPG/JPEG、PNG。
- 一套运行规则，不为旧数据开发兼容分支。优先复用现有记录，必要时仅清理开发测试数据。依次验证隔离库、双端操作和发布门禁，合入 main 后发布同一 SHA、体验版及跨端回读。

### 附件下载文件名

Web 和小程序上传时将所选文件名随附件登记，存储键和读取范围保持不变。Web 下载复用现有鉴权与文件下载组件，按已验证的文件类型输出安全文件名。验证中文、多点文件名、无原名时的扩展名、访问控制及跨端回读。Word 暂不专项验收。

### 1.0.31 · Excel 模板与导入导出（CFG-006）

以模板列表、详情抽屉和操作记录为入口，按权限提供下载、预检、导入和模板编辑。沿用已发布流程的节点与字段中文名称，不改变工作簿保护规则。先补齐模板查询和测试，再集成页面。通过 PR 和发布门禁后仅部署 Web、Server 及配套查询迁移，在线核对列表、搜索、详情、导入导出及操作记录，不写入业务数据。

### 1.0.32 流程配置与账号菜单

按 CFG-001、002、004 验证固定分支改名、切换节点取消未确认编辑、表单版本搜索和控件预览，再核对账号菜单及表单修改权限。复用 1.0.31 的 Excel 查询，单独迁移连线名称校验。发布前核对主干与发布树，CI 通过后验证线上画布、预览和菜单。
