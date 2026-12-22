# 样品流程与表单 Excel 对齐

以下映射保留原工作簿字段供追溯。标准样品的食品和非食品 BOM 均上传填好的 .xls 或 .xlsx 文件，取消逐项录入、市场价问答和产品会排期起算日。

## 唯一业务基准

《样品小程序环节表格_副本.xlsx》，SHA-256 `fa7a54e5b33bcdc1f07aca7b7c03acb02edecf24d8154ffed68e9ca6026f608d`。四张可见工作表，无隐藏工作表、批注、流程图或单元格数据验证。现有 PRD、状态图、预置流程和表单用于查找实现差异，不能补充原表未规定的业务语义。产品会定品、留样、淘汰、重审以及总办之后的独立下单审批为用户本轮明确确认的业务决策边界。示例数值不作为固定校验规则。

版本基线：`release/1.0.35` / `84f1c710d4d3bdc21b6da1184c8bc352b356f6fa`。当前对齐分支 `codex/sample-workbook-alignment`。目标发布版本为 `release/1.0.36`。

## 节点来源与差异

| Excel 来源 | 原表环节 | 当前节点 | 需对齐 |
|---|---|---|---|
| 总节点!A2:C2、买手&小心!A1:N3、T1:W3 | 产品会前 · 买手&小心 | N1_SUBMIT 买手建档、N2_WAREHOUSE_IN 收样入库贴码 | 建档及仓库各自使用原表栏目；自动生成的进度、产品编码和二维码只读；仓库实物库存状态是独立业务记录 |
| 总节点!C3:E5 | 样品管理 | N3_SAMPLE_AUDIT 资质审核 | 两项是/否和对应说明；按用户确认，选择“是”时填写风险说明 |
| 总节点!C6:F7 | 核价（产品会前） | N4_PRE_PRICING 核价初筛 | 上传已填写的 BOM Excel，取消市场价问答 |
| 总节点!A2、A8 | 产品会前/定品后边界 | N4_CONFIRM_MEETING、N5_PRODUCT_MEETING、END_KEEP、END_ELIMINATED、SELECTED_FORK | 按用户确认，保留确认上会、产品会、定品、留样、淘汰和重审，作为初筛到售卖准备的决策边界 |
| 买手&小心!O1:S2、总节点!C8:F8 | 买手产品会后填写、核价 | N6A_BUYER_DETAIL、N6B_PRICING_BOM | 买手补齐存储要求、工厂地址、内容物重量、包材及大货时间；核价组上传填写好的 Excel |
| 总节点!C9:G10 | 品控-验厂 | N6C_QC_AUDIT | 验厂附件、合格或不合格说明、验厂 5 天 |
| 总节点!C11:M11 | 设计 | N6D_DESIGN | 设计图、规格材质、包材重量、长宽高、体积、出图/打样天数 |
| 总节点!C12:T13 | 产品库-仓配 | N6E_LOGISTICS | 两种发货方案可同步测算、重量计算、地址、物流均价、仓储费项、快递耗材费用及运输天数 |
| 总节点!C14:N18 | 总办 | N7_EXEC_OFFICE | 订单量、首批量（如有）、排期（产品会后同步收集、实时调整、全员可见可编辑）、总办填写直播时间 |
| 用户本轮确认 | 专项填写之后的下单确认 | SELECTED_JOIN、N8_CEO_APPROVE、END、END_DECLINED | 保留并行办理后的技术汇合、独立下单审批以及批准/未批准终态 |

原表未定义的现有机制（包括五项并行、跳过、退回指定专项、角色盲审、下单审批等）须明确授权或有原表证据才可作为样品流程业务规则。认证、工作区、记录审计、版本冻结及库存记录是系统约束，继续保留；不作为必填业务表单项目出现。

## 表单逐项回读

| 原表来源 | 原表字段 | 现有对应键 |
|---|---|---|
| 买手&小心!A2:N2 | 产品名称、工厂名称、产品图片、产品参数、样品数量、价格、工厂背书、资质、组织机构代码、产能、负责人、补充说明、所处进度、快递信息 | name、supplier、product_images、product_parameters、sample_quantity、buyer_quoted_price、factory_endorsement、factory_credentials、organization_code、factory_capacity、owner_id、remarks、stage_code、courier_info |
| 买手&小心!O2:S2 | 存储要求、工厂地址、内容物重量、包材时间、大货时间 | storage_requirements、factory_address、content_weight_kg、packaging_days、production_days |
| 买手&小心!T2:W3 | 产品编码、货架位置、保质期（食品）、二维码 | sample_code、shelf_id、shelf_life_days、qr_code |
| 总节点!C4:E5 | 供应商是否无风险、风险说明、供应商资质是否齐全、不齐全说明 | supplier_risk_free、risk_reason、credentials_complete、credentials_missing_reason |
| 总节点!C7:E7 | 报价是否符合市场价、市场价格 | quote_market_match、market_price |
| 总节点!F6,F8 | BOM 附件或文本；买手逐项报价、核价逐项指导价 | buyer_bom_format、buyer_bom_file、buyer_bom_lines、buyer_bom_quote、pricing_bom_format、pricing_bom_file、pricing_bom_lines、pricing_guidance_price |
| 总节点!F10:G10 | 验厂附件、合格结论、不合格说明、验厂天数 | inspection_report、qc_passed、qc_failure_reason、inspection_days |
| 总节点!F11:M11 | 设计图、规格材质、包材重量、长、宽、高、产品体积、出图、打样天数 | design_drawings、design_spec、packaging_weight_kg、length_mm、width_mm、height_mm、product_volume_m3、design_days、sample_days |
| 总节点!F12:T13 | 仓配文本及附件，产品总重、耗材重量、总重、两种发货方案及地址、京东/三方物流均价、干线/卸车/入库/存储/出库/快递耗材费用、运输天数 | product_total_weight_kg、courier_material_weight_kg、gross_weight_kg、picked_fulfilment、direct_address、destination_address、direct_jd_avg_freight、direct_third_party_avg_freight、destination_jd_avg_freight、destination_third_party_avg_freight、destination_linehaul_fee、unloading_fee、inbound_fee、storage_fee、outbound_fee、courier_material_fee；运输天数尚无独立标准字段 |
| 总节点!C15:D16、C18:F18 | 订单量、首批量（如有）、直播时间（日期） | order_quantity、first_batch_quantity、live_date |
| 总节点!G17:N17 | 出图、打样/验厂、OA合同/付款、包材、大货样、生产大货、检测、运输、富余调整、总天数、最终日期 | design_days、sample_days、inspection_days、packaging_days、bulk_sample_days、production_days、testing_days、total_schedule_days、estimated_delivery_date；OA/运输/富余未独立投影，现有公式硬编码 |
| 非食品BOM表!A2:L60 | 报价信息、原料/辅材/工序/人工质检/公摊明细、成本和出厂价公式 | 仅以原模板及其公式对齐，不将保鲜膜预填示例当全品类固定业务数据 |
| 食品BOM表!A2:O70 | 厂商等报价信息、报价和核价双栏、原辅料/制造成本/利润/品牌溢价/IP/税费/包装/快递及供货价 | 仅以原模板及其公式对齐，示例厂商、商品和报价不是业务要求 |

### 已确认的实现差异

- 096 迁移创建的标准表单 /2 有 91 个字段。当前实际权限矩阵包含产品会反馈、审批意见、设计稿及打样经赵总确认、品控检测项目及检测价格等原表未列业务字段。新版本移除额外专项表单项，保留已确认的产品会和审批的可选决策意见及审计原因；排期起算日作为最终日期计算输入。
- 原表仅说明按品类生成产品编码及食品保质期，品类是必要的系统参考。提报渠道、承运方选择、各阶段“补充依据”等栏目不存在于原表，不作为新版本业务表单输入。
- `产品总重量=内容物重量+包材重量`、`总重=产品总重量+快递耗材重量`（总节点!G13/I13）；/2 迁移丢失了旧版对这些字段及体积的 `computed` 属性，导致服务端计算器不再自动更新，需要恢复与原表直接对应的计算语义。
- 总节点!F17 要求产品会后同步收集排期、实时调整及全员可见可编辑；现有总办行仅直接写订单量、首批量、直播时间。“全员”以已有样品数据授权及参与岗位为边界，共享排期字段不能成为每个专项的额外完成门槛。各专项只校验本环节负责的排期项，总办负责汇总及调整。原表要求定品后各专项收集资料，新版本不提供整项跳过；核价提交前需完成买手 BOM。历史版本保持其原有跳过语义。
- 原表没有为所有表头定义必填约束。不得从旧表单要求或空白模板推断。明确的例外包括定品前 BOM 可不填、定品后必须填、首批量如有、快递信息随时补充、食品保质期、指定条件的说明/费用。字段的具体必填范围需按确认后的业务节点规则决定。
- 原表 C4 是“供应商是否无风险”，E4 却写“是：哪里有风险？”；既有代码为“否”时显示风险说明。用户已确认严格按表，选择“是”时填写。
- 原表 M17 的 43 天是示例值，用户明确要求关注栏目与选项格式。沿用已有阶段计算关系（打样/验厂并行），使用实际填写天数及 OA/运输/富余项，不验证是否等于 43 天。

## 实施与验收

1. 采用本轮用户确认的产品会与最终审批例外；严格按 Excel 固化其他栏目、选项及计算关系。
2. 建立新版本的流程图、发布表单、Excel 模板和字段权限映射，每个用户可见的业务数据字段均有来源单元格。历史发布快照保持可回读，不原地改历史迁移和已发布版本。
3. 同步直接 PostgreSQL 和共享 RPC 的流转、字段校验、计算及版本发布，避免双端自行维护状态字典。Web 和小程序以服务端返回的当前流程、状态和节点字段为准。
4. 按原表逐栏核对，验证 BOM 会前可选/定品后必填、验厂/设计/仓配、双方案测算、排期、条件必填、自动计算、历史数据、Excel 列序及两端相同记录的状态与权限。
5. 隔离 PostgreSQL 回归 + Web/小程序 UI 走查；只在明确新版本与线上迁移方案后发布。

部署时先检查线上草稿与当前发布快照，存在差异则停止迁移并复核。迁移 100 生成新版本，不改写历史发布快照或在途实例绑定。

本轮实施另外保留旧版会前资料历史，新增版本仅展示可选的买手 BOM 文本、附件及报价，复用至定品后买手填报。

## 标准表单管理交互

标准表单的字段总量来自 Excel；配置界面按流程草稿中的节点权限映射浏览字段。默认进入第一个业务环节，左侧切换环节，中间紧凑字段列表，右侧修改选中字段的属性。定品后五个专项与总办均共享的排期字段只在“共享排期”组中配置一次。新增、搜索、删除、排序均作用于原表单草稿；隐藏未绑定字段不会影响保存，新增项可在“未绑定”中定位。整个字段表仍一次保存、整体发布，版本及接口不变。普通独立表单保留全字段视图。验收包含环节切换、跨环节搜索、完整草稿保存及字段排序。

初期填写复用现有样品建档接口，Web 与小程序均展示产品参数和补充说明两个原表栏目。组织机构代码由关联供应商资料维护，入库批次及库存事实继续使用已有仓储记录。
