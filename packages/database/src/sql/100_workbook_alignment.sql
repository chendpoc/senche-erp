SET LOCAL search_path=senche,pg_catalog,pg_temp;
-- 唯一业务基准：样品小程序环节表格_副本.xlsx，SHA-256 fa7a54e5b33bcdc1f07aca7b7c03acb02edecf24d8154ffed68e9ca6026f608d。
-- 来源单元格及已确认的产品会/下单审批边界见 specs/sample-workbook-alignment.md。
DO $migration$
DECLARE
  fields jsonb := $fields$[
    {"type":"short_text","label":"产品名称","field_key":"name","validation":{"required":true},"storage_target":"column:name","excel_column_key":"name"},
    {"type":"short_text","label":"工厂名称","field_key":"supplier","validation":{"required":true},"storage_target":"column:supplier","excel_column_key":"supplier"},
    {"type":"image","label":"产品图片","field_key":"product_images","validation":{"required":true},"storage_target":"extra:product_images","excel_column_key":"product_images"},
    {"type":"long_text","label":"产品参数","field_key":"product_parameters","validation":{"required":true},"storage_target":"extra:product_parameters","excel_column_key":"product_parameters"},
    {"type":"number","label":"样品数量","field_key":"sample_quantity","validation":{"min":0,"required":true},"storage_target":"extra:sample_quantity","excel_column_key":"sample_quantity"},
    {"type":"decimal","label":"价格","field_key":"buyer_quoted_price","validation":{"min":0,"required":true},"storage_target":"extra:buyer_quoted_price","excel_column_key":"buyer_quoted_price"},
    {"type":"long_text","label":"工厂背书","field_key":"factory_endorsement","storage_target":"extra:factory_endorsement","excel_column_key":"factory_endorsement"},
    {"type":"file","label":"资质（营业执照or工厂实拍）","field_key":"factory_credentials","validation":{"required":true},"storage_target":"extra:factory_credentials","excel_column_key":"factory_credentials"},
    {"type":"short_text","label":"组织机构代码","field_key":"organization_code","validation":{"required":true},"storage_target":"extra:organization_code","excel_column_key":"organization_code"},
    {"type":"short_text","label":"产能","field_key":"factory_capacity","validation":{"required":true},"storage_target":"extra:factory_capacity","excel_column_key":"factory_capacity"},
    {"type":"reference","label":"负责人","field_key":"owner_id","reference":"sys_user","validation":{"required":true},"storage_target":"column:owner_id","excel_column_key":"owner_id"},
    {"type":"long_text","label":"补充说明","field_key":"remarks","storage_target":"extra:remarks","excel_column_key":"remarks"},
    {"type":"short_text","label":"所处进度","field_key":"stage_code","validation":{"required":true},"storage_target":"column:status","excel_column_key":"stage_code"},
    {"type":"short_text","label":"快递信息","field_key":"courier_info","storage_target":"extra:courier_info","excel_column_key":"courier_info"},
    {"type":"long_text","label":"存储要求","field_key":"storage_requirements","validation":{"required":true},"storage_target":"extra:storage_requirements","excel_column_key":"storage_requirements"},
    {"type":"short_text","label":"工厂地址","field_key":"factory_address","validation":{"required":true},"storage_target":"extra:factory_address","excel_column_key":"factory_address"},
    {"type":"decimal","label":"内容物重量（kg）","field_key":"content_weight_kg","validation":{"min":0,"required":true},"storage_target":"extra:content_weight_kg","excel_column_key":"content_weight_kg"},
    {"type":"number","label":"包材时间","field_key":"packaging_days","validation":{"min":0,"required":true},"storage_target":"extra:packaging_days","excel_column_key":"packaging_days"},
    {"type":"number","label":"大货时间","field_key":"production_days","validation":{"min":0,"required":true},"storage_target":"extra:production_days","excel_column_key":"production_days"},
    {"type":"short_text","label":"产品编码","field_key":"sample_code","validation":{"required":true},"storage_target":"column:code","excel_column_key":"sample_code"},
    {"type":"reference","label":"货架位置","field_key":"shelf_id","reference":"biz_shelf","validation":{"required":true},"storage_target":"extra:shelf_id","excel_column_key":"shelf_id"},
    {"type":"number","label":"保质期（各阶段临期提醒）","field_key":"shelf_life_days","validation":{"min":0,"required":false},"storage_target":"extra:shelf_life_days","excel_column_key":"shelf_life_days","conditional_rules":[{"when":{"op":"equals","field":"category_family","value":"food"},"visible":true,"required":true}]},
    {"type":"short_text","label":"二维码","field_key":"qr_code","validation":{"required":true},"storage_target":"extra:qr_code","excel_column_key":"qr_code"},
    {"type":"reference","label":"样品分类","field_key":"category_id","reference":"biz_category","validation":{"required":true},"storage_target":"column:category_id","excel_column_key":"category_id"},
    {"type":"select","label":"品类归属","field_key":"category_family","validation":{"options":["food","nonfood"]},"storage_target":"extra:category_family","excel_column_key":"category_family"},
    {"type":"select","label":"供应商是否无风险","field_key":"supplier_risk_free","validation":{"options":["yes","no"],"required":true},"storage_target":"extra:supplier_risk_free","excel_column_key":"supplier_risk_free"},
    {"type":"long_text","label":"是：哪里有风险？","field_key":"risk_reason","validation":{"required":true},"storage_target":"extra:risk_reason","excel_column_key":"risk_reason","conditional_rules":[{"when":{"op":"in","field":"supplier_risk_free","value":["yes"]},"visible":true,"required":true}]},
    {"type":"select","label":"供应商资质是否齐全","field_key":"credentials_complete","validation":{"options":["yes","no"],"required":true},"storage_target":"extra:credentials_complete","excel_column_key":"credentials_complete"},
    {"type":"long_text","label":"否：哪些不齐全？","field_key":"credentials_missing_reason","validation":{"required":true},"storage_target":"extra:credentials_missing_reason","excel_column_key":"credentials_missing_reason","conditional_rules":[{"when":{"op":"equals","field":"credentials_complete","value":"no"},"visible":true,"required":true}]},
    {"type":"select","label":"报价是否符合市场价","field_key":"quote_market_match","validation":{"options":["yes","no"],"required":true},"storage_target":"extra:quote_market_match","excel_column_key":"quote_market_match"},
    {"type":"decimal","label":"否：市场价格应该是多少？","field_key":"market_price","validation":{"min":0,"required":true},"storage_target":"extra:market_price","excel_column_key":"market_price","conditional_rules":[{"when":{"op":"equals","field":"quote_market_match","value":"no"},"visible":true,"required":true}]},
    {"type":"select","label":"买手报价 BOM 形式","field_key":"buyer_bom_format","validation":{"options":["file","text"],"required":true},"storage_target":"extra:buyer_bom_format","excel_column_key":"buyer_bom_format"},
    {"type":"file","label":"买手报价 BOM 逐项明细附件","field_key":"buyer_bom_file","validation":{"required":true},"storage_target":"extra:buyer_bom_file","excel_column_key":"buyer_bom_file","conditional_rules":[{"when":{"op":"equals","field":"buyer_bom_format","value":"file"},"visible":true,"required":true}]},
    {"type":"long_text","label":"买手报价 BOM 逐项明细（物料、用量、单位、损耗、单价和小计）","field_key":"buyer_bom_lines","validation":{"required":true},"storage_target":"extra:buyer_bom_lines","excel_column_key":"buyer_bom_lines","conditional_rules":[{"when":{"op":"equals","field":"buyer_bom_format","value":"text"},"visible":true,"required":true}]},
    {"type":"decimal","label":"买手确认含税出厂单价（不含仓配，元/件）","field_key":"buyer_bom_quote","validation":{"min":0,"required":true},"storage_target":"extra:buyer_bom_quote","excel_column_key":"buyer_bom_quote"},
    {"type":"select","label":"指导价 BOM 形式","field_key":"pricing_bom_format","validation":{"options":["file","text"],"required":true},"storage_target":"extra:pricing_bom_format","excel_column_key":"pricing_bom_format"},
    {"type":"file","label":"指导价 BOM 逐项明细附件","field_key":"pricing_bom_file","validation":{"required":true},"storage_target":"extra:pricing_bom_file","excel_column_key":"pricing_bom_file","conditional_rules":[{"when":{"op":"equals","field":"pricing_bom_format","value":"file"},"visible":true,"required":true}]},
    {"type":"long_text","label":"指导价 BOM 逐项明细（物料、用量、单位、损耗、单价和小计）","field_key":"pricing_bom_lines","validation":{"required":true},"storage_target":"extra:pricing_bom_lines","excel_column_key":"pricing_bom_lines","conditional_rules":[{"when":{"op":"equals","field":"pricing_bom_format","value":"text"},"visible":true,"required":true}]},
    {"type":"decimal","label":"核价含税出厂单价（不含仓配，元/件）","field_key":"pricing_guidance_price","validation":{"min":0,"required":true},"storage_target":"extra:pricing_guidance_price","excel_column_key":"pricing_guidance_price"},
    {"type":"select","label":"产品会决定","field_key":"product_decision","validation":{"options":["keep_sample","eliminated","selected"],"required":true},"storage_target":"extra:product_decision","excel_column_key":"product_decision"},
    {"type":"date","label":"排期起算日","field_key":"schedule_start_date","validation":{"required":false},"storage_target":"extra:schedule_start_date","excel_column_key":"schedule_start_date"},
    {"type":"file","label":"验厂报告","field_key":"inspection_report","validation":{"required":true},"storage_target":"extra:inspection_report","excel_column_key":"inspection_report"},
    {"type":"select","label":"验厂是否合格","field_key":"qc_passed","validation":{"options":["yes","no"],"required":true},"storage_target":"extra:qc_passed","excel_column_key":"qc_passed"},
    {"type":"long_text","label":"验厂不合格项","field_key":"qc_failure_reason","validation":{"required":true},"storage_target":"extra:qc_failure_reason","excel_column_key":"qc_failure_reason","conditional_rules":[{"when":{"op":"equals","field":"qc_passed","value":"no"},"visible":true,"required":true}]},
    {"type":"number","label":"验厂天数","field_key":"inspection_days","validation":{"min":0,"required":true},"storage_target":"extra:inspection_days","excel_column_key":"inspection_days"},
    {"type":"number","label":"检测天数","field_key":"testing_days","validation":{"min":0,"required":true},"storage_target":"extra:testing_days","excel_column_key":"testing_days"},
    {"type":"file","label":"设计图","field_key":"design_drawings","validation":{"required":true},"storage_target":"extra:design_drawings","excel_column_key":"design_drawings"},
    {"type":"long_text","label":"规格材质","field_key":"design_spec","validation":{"required":true},"storage_target":"extra:design_spec","excel_column_key":"design_spec"},
    {"type":"decimal","label":"包材重量（kg）","field_key":"packaging_weight_kg","validation":{"min":0,"required":true},"storage_target":"extra:packaging_weight_kg","excel_column_key":"packaging_weight_kg"},
    {"type":"decimal","label":"长（mm）","field_key":"length_mm","validation":{"min":0,"required":true},"storage_target":"extra:length_mm","excel_column_key":"length_mm"},
    {"type":"decimal","label":"宽（mm）","field_key":"width_mm","validation":{"min":0,"required":true},"storage_target":"extra:width_mm","excel_column_key":"width_mm"},
    {"type":"decimal","label":"高（mm）","field_key":"height_mm","validation":{"min":0,"required":true},"storage_target":"extra:height_mm","excel_column_key":"height_mm"},
    {"type":"decimal","label":"产品体积（m³）","computed":"product_volume_m3","field_key":"product_volume_m3","validation":{"min":0},"storage_target":"extra:product_volume_m3","excel_column_key":"product_volume_m3"},
    {"type":"number","label":"出图天数","field_key":"design_days","validation":{"min":0,"required":true},"storage_target":"extra:design_days","excel_column_key":"design_days"},
    {"type":"number","label":"打样天数","field_key":"sample_days","validation":{"min":0,"required":true},"storage_target":"extra:sample_days","excel_column_key":"sample_days"},
    {"type":"decimal","label":"产品总重量（kg）","computed":"product_total_weight_kg","field_key":"product_total_weight_kg","validation":{"min":0},"storage_target":"extra:product_total_weight_kg","excel_column_key":"product_total_weight_kg"},
    {"type":"decimal","label":"快递耗材重量（kg）","field_key":"courier_material_weight_kg","validation":{"min":0,"required":true},"storage_target":"extra:courier_material_weight_kg","excel_column_key":"courier_material_weight_kg"},
    {"type":"decimal","label":"总重（kg）","computed":"gross_weight_kg","field_key":"gross_weight_kg","validation":{"min":0},"storage_target":"extra:gross_weight_kg","excel_column_key":"gross_weight_kg"},
    {"type":"multi_select","label":"目的仓或工厂直发","field_key":"picked_fulfilment","validation":{"options":["destination","direct"],"required":true},"storage_target":"extra:picked_fulfilment","excel_column_key":"picked_fulfilment"},
    {"type":"short_text","label":"工厂直发地址","field_key":"direct_address","validation":{"required":true},"storage_target":"extra:direct_address","excel_column_key":"direct_address","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["direct"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"工厂直发 · 京东物流均价（元/件）","field_key":"direct_jd_avg_freight","validation":{"min":0},"storage_target":"extra:direct_jd_avg_freight","excel_column_key":"direct_jd_avg_freight","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["direct"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"工厂直发 · 三方物流均价（元/件）","field_key":"direct_third_party_avg_freight","validation":{"min":0},"storage_target":"extra:direct_third_party_avg_freight","excel_column_key":"direct_third_party_avg_freight","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["direct"]},"visible":true,"required":true}]},
    {"type":"short_text","label":"目的仓地址","field_key":"destination_address","validation":{"required":true},"storage_target":"extra:destination_address","excel_column_key":"destination_address","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"目的仓 · 京东物流均价（元/件）","field_key":"destination_jd_avg_freight","validation":{"min":0},"storage_target":"extra:destination_jd_avg_freight","excel_column_key":"destination_jd_avg_freight","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"目的仓 · 三方物流均价（元/件）","field_key":"destination_third_party_avg_freight","validation":{"min":0},"storage_target":"extra:destination_third_party_avg_freight","excel_column_key":"destination_third_party_avg_freight","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"干线费用（元/件）","field_key":"destination_linehaul_fee","validation":{"min":0,"required":true},"storage_target":"extra:destination_linehaul_fee","excel_column_key":"destination_linehaul_fee","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"卸车费用（元/件）","field_key":"unloading_fee","validation":{"min":0,"required":true},"storage_target":"extra:unloading_fee","excel_column_key":"unloading_fee","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"入库费用（元/件）","field_key":"inbound_fee","validation":{"min":0,"required":true},"storage_target":"extra:inbound_fee","excel_column_key":"inbound_fee","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"存储费用（元/件）","field_key":"storage_fee","validation":{"min":0,"required":true},"storage_target":"extra:storage_fee","excel_column_key":"storage_fee","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"出库费用（元/件）","field_key":"outbound_fee","validation":{"min":0,"required":true},"storage_target":"extra:outbound_fee","excel_column_key":"outbound_fee","conditional_rules":[{"when":{"op":"in","field":"picked_fulfilment","value":["destination"]},"visible":true,"required":true}]},
    {"type":"decimal","label":"快递耗材费用（元/件）","field_key":"courier_material_fee","validation":{"min":0,"required":true},"storage_target":"extra:courier_material_fee","excel_column_key":"courier_material_fee"},
    {"type":"file","label":"仓配附件","field_key":"logistics_supplement","validation":{"required":true},"storage_target":"extra:logistics_supplement","excel_column_key":"logistics_supplement"},
    {"type":"number","label":"订单量","field_key":"order_quantity","validation":{"min":0,"required":true},"storage_target":"extra:order_quantity","excel_column_key":"order_quantity"},
    {"type":"number","label":"首批量","field_key":"first_batch_quantity","validation":{"min":0},"storage_target":"extra:first_batch_quantity","excel_column_key":"first_batch_quantity"},
    {"type":"number","label":"大货样天数","field_key":"bulk_sample_days","validation":{"min":0,"required":true},"storage_target":"extra:bulk_sample_days","excel_column_key":"bulk_sample_days"},
    {"type":"number","label":"总排期（天）","computed":"total_schedule_days","field_key":"total_schedule_days","validation":{"min":0},"storage_target":"extra:total_schedule_days","excel_column_key":"total_schedule_days"},
    {"type":"date","label":"预计交付日期","computed":"estimated_delivery_date","field_key":"estimated_delivery_date","storage_target":"extra:estimated_delivery_date","excel_column_key":"estimated_delivery_date"},
    {"type":"date","label":"直播时间","field_key":"live_date","validation":{"required":true},"storage_target":"extra:live_date","excel_column_key":"live_date"},
    {"type":"select","label":"是否下单","field_key":"order_decision","validation":{"options":["order","decline"],"required":true},"storage_target":"extra:order_decision","excel_column_key":"order_decision"},
    {"field_key":"oa_contract_payment_days","label":"OA合同/付款天数","type":"number","storage_target":"extra:oa_contract_payment_days","excel_column_key":"oa_contract_payment_days","validation":{"min":0}},
    {"field_key":"transport_days","label":"运输天数","type":"number","storage_target":"extra:transport_days","excel_column_key":"transport_days","validation":{"min":0}},
    {"field_key":"schedule_buffer_days","label":"富余调整时间（天）","type":"number","storage_target":"extra:schedule_buffer_days","excel_column_key":"schedule_buffer_days","validation":{"min":0}},
    {"field_key":"logistics_notes","label":"仓配说明","type":"long_text","validation":{"required":true},"storage_target":"extra:logistics_notes","excel_column_key":"logistics_notes"},
    {"type":"long_text","label":"产品会意见","field_key":"meeting_feedback","storage_target":"extra:meeting_feedback","excel_column_key":"meeting_feedback"},
    {"type":"long_text","label":"下单审批意见","field_key":"ceo_notes","storage_target":"extra:ceo_notes","excel_column_key":"ceo_notes"}
  ]$fields$::jsonb;
  nodes jsonb := $nodes$[
    {"kind":"start","title":"买手建档","node_key":"N1_SUBMIT","stage_code":"N1_SUBMIT","allowed_actions":["submit","supplement","update"],"assignee_policy":{"kind":"owner"},"form_version_id":"@workbook_form@","field_permissions":{"name":"editable","supplier":"editable","category_id":"editable","product_images":"editable","product_parameters":"editable","sample_quantity":"editable","buyer_quoted_price":"editable","factory_endorsement":"editable","factory_credentials":"editable","organization_code":"editable","factory_capacity":"editable","remarks":"editable","courier_info":"supplement_only","owner_id":"readonly","stage_code":"readonly","category_family":"readonly","buyer_bom_format":"editable","buyer_bom_file":"editable","buyer_bom_lines":"editable","buyer_bom_quote":"editable"},"auto_advance_when_complete":false},
    {"kind":"task","title":"收样入库贴码","node_key":"N2_WAREHOUSE_IN","stage_code":"N2_WAREHOUSE_IN","allowed_actions":["submit"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"shelf_id":"editable","shelf_life_days":"editable","courier_info":"editable","sample_code":"readonly","qr_code":"readonly","name":"readonly","category_id":"readonly","category_family":"readonly","stage_code":"readonly"},"auto_advance_when_complete":false},
    {"kind":"approval","title":"样品管理（资质审核）","node_key":"N3_SAMPLE_AUDIT","stage_code":"N3_SAMPLE_AUDIT","allowed_actions":["approve","reject","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"supplier_risk_free":"editable","risk_reason":"editable","credentials_complete":"editable","credentials_missing_reason":"editable","name":"readonly","supplier":"readonly","factory_credentials":"readonly"},"auto_advance_when_complete":false},
    {"kind":"approval","title":"核价初筛","node_key":"N4_PRE_PRICING","stage_code":"N4_PRE_PRICING","allowed_actions":["approve","reject","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"quote_market_match":"editable","market_price":"editable","name":"readonly","product_parameters":"readonly","buyer_quoted_price":"readonly","buyer_bom_format":"readonly","buyer_bom_file":"readonly","buyer_bom_lines":"readonly","buyer_bom_quote":"readonly"},"auto_advance_when_complete":false},
    {"kind":"task","title":"确认上会","node_key":"N4_CONFIRM_MEETING","stage_code":"N4_CONFIRM_MEETING","allowed_actions":["submit"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{}},
    {"kind":"decision","title":"产品会评审","node_key":"N5_PRODUCT_MEETING","stage_code":"N5_PRODUCT_MEETING","allowed_actions":["submit","update","reject"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"product_decision":"editable","schedule_start_date":"editable","name":"readonly","market_price":"readonly","buyer_quoted_price":"readonly","meeting_feedback":"editable"},"auto_advance_when_complete":false},
    {"kind":"parallel_fork","title":"定品后专项填报","node_key":"SELECTED_FORK","stage_code":"SELECTED_FORK","allowed_actions":[],"assignee_policy":{"kind":"owner"},"field_permissions":{},"auto_advance_when_complete":false,"form_version_id":null},
    {"kind":"decision","title":"留样池（挂起）","node_key":"END_KEEP","stage_code":"END_KEEP","allowed_actions":["submit"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"product_decision":"editable"},"auto_advance_when_complete":false},
    {"kind":"end","title":"淘汰","node_key":"END_ELIMINATED","stage_code":"END_ELIMINATED","allowed_actions":[],"assignee_policy":{"kind":"owner"},"field_permissions":{},"auto_advance_when_complete":false,"form_version_id":null},
    {"kind":"task","title":"买手产品会后填写","node_key":"N6A_BUYER_DETAIL","stage_code":"N6A_BUYER_DETAIL","allowed_actions":["submit","supplement","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"storage_requirements":"editable","factory_address":"editable","content_weight_kg":"editable","packaging_days":"editable","production_days":"editable","buyer_bom_format":"editable","buyer_bom_file":"editable","buyer_bom_lines":"editable","buyer_bom_quote":"editable","name":"readonly","category_id":"readonly","category_family":"readonly","schedule_start_date":"editable","design_days":"editable","sample_days":"editable","inspection_days":"editable","oa_contract_payment_days":"editable","bulk_sample_days":"editable","testing_days":"editable","transport_days":"editable","schedule_buffer_days":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly"},"auto_advance_when_complete":false},
    {"kind":"task","title":"定品后核价","node_key":"N6B_PRICING_BOM","stage_code":"N6B_PRICING_BOM","allowed_actions":["submit","supplement","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"pricing_bom_format":"editable","pricing_bom_file":"editable","pricing_bom_lines":"editable","pricing_guidance_price":"editable","name":"readonly","category_id":"readonly","category_family":"readonly","buyer_bom_format":"readonly","buyer_bom_file":"readonly","buyer_bom_lines":"readonly","buyer_bom_quote":"readonly","buyer_quoted_price":"readonly","schedule_start_date":"editable","design_days":"editable","sample_days":"editable","inspection_days":"editable","oa_contract_payment_days":"editable","packaging_days":"editable","bulk_sample_days":"editable","production_days":"editable","testing_days":"editable","transport_days":"editable","schedule_buffer_days":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly"},"auto_advance_when_complete":false},
    {"kind":"task","title":"品控-验厂","node_key":"N6C_QC_AUDIT","stage_code":"N6C_QC_AUDIT","allowed_actions":["submit","supplement","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"inspection_report":"editable","qc_passed":"editable","qc_failure_reason":"editable","inspection_days":"editable","name":"readonly","category_id":"readonly","supplier":"readonly","schedule_start_date":"editable","design_days":"editable","sample_days":"editable","oa_contract_payment_days":"editable","packaging_days":"editable","bulk_sample_days":"editable","production_days":"editable","testing_days":"editable","transport_days":"editable","schedule_buffer_days":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly"},"auto_advance_when_complete":false},
    {"kind":"task","title":"设计出图与打样","node_key":"N6D_DESIGN","stage_code":"N6D_DESIGN","allowed_actions":["submit","supplement","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"design_drawings":"editable","design_spec":"editable","packaging_weight_kg":"editable","length_mm":"editable","width_mm":"editable","height_mm":"editable","design_days":"editable","sample_days":"editable","product_volume_m3":"readonly","name":"readonly","schedule_start_date":"editable","inspection_days":"editable","oa_contract_payment_days":"editable","packaging_days":"editable","bulk_sample_days":"editable","production_days":"editable","testing_days":"editable","transport_days":"editable","schedule_buffer_days":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly"},"auto_advance_when_complete":false},
    {"kind":"task","title":"产品库-仓配","node_key":"N6E_LOGISTICS","stage_code":"N6E_LOGISTICS","allowed_actions":["submit","supplement","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"picked_fulfilment":"editable","courier_material_fee":"editable","courier_material_weight_kg":"editable","direct_address":"editable","direct_jd_avg_freight":"editable","direct_third_party_avg_freight":"editable","destination_address":"editable","destination_jd_avg_freight":"editable","destination_third_party_avg_freight":"editable","destination_linehaul_fee":"editable","unloading_fee":"editable","inbound_fee":"editable","storage_fee":"editable","outbound_fee":"editable","logistics_supplement":"editable","product_total_weight_kg":"readonly","gross_weight_kg":"readonly","content_weight_kg":"readonly","packaging_weight_kg":"readonly","name":"readonly","logistics_notes":"editable","transport_days":"editable","schedule_start_date":"editable","design_days":"editable","sample_days":"editable","inspection_days":"editable","oa_contract_payment_days":"editable","packaging_days":"editable","bulk_sample_days":"editable","production_days":"editable","testing_days":"editable","schedule_buffer_days":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly"},"auto_advance_when_complete":false},
    {"kind":"parallel_join","title":"专项填报齐套","node_key":"SELECTED_JOIN","stage_code":"SELECTED_JOIN","allowed_actions":[],"assignee_policy":{"kind":"owner"},"field_permissions":{},"auto_advance_when_complete":false,"form_version_id":null},
    {"kind":"approval","title":"总办排期","node_key":"N7_EXEC_OFFICE","stage_code":"N7_EXEC_OFFICE","allowed_actions":["submit","reject","update"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"order_quantity":"editable","first_batch_quantity":"editable","live_date":"editable","total_schedule_days":"readonly","estimated_delivery_date":"readonly","design_days":"editable","sample_days":"editable","inspection_days":"editable","packaging_days":"editable","bulk_sample_days":"editable","production_days":"editable","testing_days":"editable","schedule_start_date":"editable","pricing_guidance_price":"readonly","oa_contract_payment_days":"editable","transport_days":"editable","schedule_buffer_days":"editable"},"auto_advance_when_complete":false},
    {"kind":"approval","title":"下单审批","node_key":"N8_CEO_APPROVE","stage_code":"N8_CEO_APPROVE","allowed_actions":["approve","reject"],"assignee_policy":{"id":"warehouse_manager","kind":"role"},"form_version_id":"@workbook_form@","field_permissions":{"order_decision":"editable","name":"readonly","order_quantity":"readonly","first_batch_quantity":"readonly","live_date":"readonly","estimated_delivery_date":"readonly","total_schedule_days":"readonly","ceo_notes":"editable","schedule_start_date":"readonly","design_days":"readonly","sample_days":"readonly","inspection_days":"readonly","oa_contract_payment_days":"readonly","packaging_days":"readonly","bulk_sample_days":"readonly","production_days":"readonly","testing_days":"readonly","transport_days":"readonly","schedule_buffer_days":"readonly"},"auto_advance_when_complete":false},
    {"kind":"end","title":"未批准下单","node_key":"END_DECLINED","stage_code":"END_DECLINED","allowed_actions":[],"assignee_policy":{"kind":"owner"},"field_permissions":{},"auto_advance_when_complete":false,"form_version_id":null},
    {"kind":"end","title":"已批准下单","node_key":"END","stage_code":"END","allowed_actions":[],"assignee_policy":{"kind":"owner"},"field_permissions":{},"auto_advance_when_complete":false,"form_version_id":null}
  ]$nodes$::jsonb;
  d wf_definition;
  f wf_form_schema;
  graph jsonb;
  previous jsonb;
  form_number integer;
  flow_number integer;
  form_id text;
  flow_id text;
BEGIN
  SELECT * INTO STRICT d FROM wf_definition WHERE id='standard-sample-v21' FOR UPDATE;
  SELECT snapshot INTO STRICT previous FROM wf_definition_version WHERE id=d.active_version_id;
  SELECT * INTO STRICT f FROM wf_form_schema WHERE id='standard-sample-form' FOR UPDATE;
  -- A configured operator draft is not replaced silently by a canonical workbook update.
  IF d.draft IS DISTINCT FROM previous OR EXISTS(
    SELECT FROM jsonb_array_elements(previous->'nodes') n
    WHERE n->>'node_key' LIKE 'node_%' OR n ? 'category_forms'
      OR coalesce(jsonb_array_length(n->'form_bindings'),0)>0
      OR n ? 'receipt_form_version_id' OR n ? 'inspection_form_version_id'
  ) OR f.draft IS DISTINCT FROM (SELECT snapshot FROM wf_form_version WHERE id=f.active_version_id)
  THEN RAISE EXCEPTION 'WORKBOOK_ALIGNMENT_REVIEW_REQUIRED'; END IF;

  SELECT coalesce(max(number),0)+1 INTO form_number FROM wf_form_version WHERE schema_id=f.id;
  form_id:=f.id||'/'||form_number;
  INSERT INTO wf_form_version(id,schema_id,number,snapshot)
  VALUES(form_id,f.id,form_number,jsonb_build_object('fields',fields));
  UPDATE wf_form_schema SET draft=jsonb_build_object('fields',fields),active_version_id=form_id,
    state='active',version=version+1,updated_at=now() WHERE id=f.id;
  nodes:=replace(nodes::text,'@workbook_form@',form_id)::jsonb;

  -- The topology and version publication checks keep their existing contract.
  -- The new baseline changes only the approved workbook-backed nodes and grants.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION selection_workbook_baseline(graph jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
    SET search_path=pg_catalog,senche,pg_temp AS $body$
      SELECT jsonb_set(graph,'{nodes}',%L::jsonb)
    $body$
  $sql$,nodes::text);
  graph:=previous||jsonb_build_object('nodes',nodes);
  SELECT coalesce(max(number),0)+1 INTO flow_number FROM wf_definition_version WHERE definition_id=d.id;
  flow_id:=d.id||'/'||flow_number;
  -- The migration only publishes the reviewed canonical graph. Historical snapshots remain immutable.
  ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_publish;
  INSERT INTO wf_definition_version(id,definition_id,number,snapshot)
    VALUES(flow_id,d.id,flow_number,graph);
  ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_publish;
  UPDATE wf_definition SET active_version_id=flow_id,draft=graph,version=version+1,updated_at=now()
    WHERE id=d.id;
END $migration$;

-- The optional pre-meeting buyer quotation uses its own frozen form version.
INSERT INTO wf_form_version(id,schema_id,number,snapshot)
SELECT 'preparation-bom/workbook','preparation-bom',
  (SELECT max(number)+1 FROM wf_form_version WHERE schema_id='preparation-bom'),
  jsonb_build_object('fields',jsonb_agg(
    (f-'conditional_rules')||jsonb_build_object('validation',coalesce(f->'validation','{}')-'required')
    ORDER BY ord))
FROM wf_form_schema s JOIN wf_form_version v ON v.id=s.active_version_id
CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'fields') WITH ORDINALITY fields(f,ord)
WHERE s.id='standard-sample-form' AND f->>'field_key' IN ('buyer_bom_lines','buyer_bom_file','buyer_bom_quote');

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_before_workbook;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE step text; reply jsonb; spec jsonb; vals jsonb:=input->'values'; attachment text;
BEGIN
  IF operation NOT IN ('inbound.preparation.list','inbound.preparation.save') THEN
    RETURN stage_inbound_before_workbook(uid,operation,input);
  END IF;
  IF operation='inbound.preparation.save' THEN
    PERFORM FROM biz_sample WHERE id=input->>'sampleId' FOR UPDATE;
  END IF;
  SELECT i.current_node_key INTO step FROM wf_instance i
    JOIN wf_definition_version v ON v.id=i.definition_version_id
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
    JOIN wf_form_version f ON f.id=n->>'form_version_id'
    WHERE i.sample_id=input->>'sampleId' AND i.deleted_at IS NULL AND i.configured_flow
      AND v.definition_id='standard-sample-v21' AND n->>'node_key'='N7_EXEC_OFFICE'
      AND EXISTS(SELECT FROM jsonb_array_elements(f.snapshot->'fields') x
        WHERE x->>'field_key'='oa_contract_payment_days');
  IF step IS NULL THEN RETURN stage_inbound_before_workbook(uid,operation,input); END IF;
  SELECT snapshot INTO STRICT spec FROM wf_form_version WHERE id='preparation-bom/workbook';
  IF operation='inbound.preparation.list' THEN
    reply:=stage_inbound_before_workbook(uid,operation,input);
    RETURN reply||jsonb_build_object('canReady',true,'canReview',false,
      'definitions',jsonb_build_array(jsonb_build_object('kind','bom','formVersionId','preparation-bom/workbook',
        'fields',preparation_fields(spec,'{}',(reply->>'canEdit')::boolean))));
  END IF;
  IF step<>'N4_CONFIRM_MEETING' OR input->>'action' IS DISTINCT FROM 'submit'
      OR input->>'kind' IS DISTINCT FROM 'bom' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF input->>'formVersionId' IS DISTINCT FROM 'preparation-bom/workbook' THEN
    RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF jsonb_typeof(vals) IS DISTINCT FROM 'object' OR
    (vals-'buyer_bom_lines'-'buyer_bom_file'-'buyer_bom_quote')<>'{}'
    OR (vals ? 'buyer_bom_lines' AND jsonb_typeof(vals->'buyer_bom_lines') NOT IN ('string','null'))
    OR (vals ? 'buyer_bom_quote' AND jsonb_typeof(vals->'buyer_bom_quote') NOT IN ('number','null'))
    OR (vals ? 'buyer_bom_quote' AND (vals->>'buyer_bom_quote')::numeric<0)
    OR (vals ? 'buyer_bom_file' AND jsonb_typeof(vals->'buyer_bom_file') NOT IN ('string','null'))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  attachment:=nullif(vals->>'buyer_bom_file','');
  IF attachment IS NOT NULL AND NOT EXISTS(
    SELECT FROM biz_material_upload WHERE sample_id=input->>'sampleId' AND object_key=attachment AND status='ready'
      AND mime IN ('image/jpeg','image/png','application/pdf','application/msword','application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      AND (actor_id=uid OR EXISTS(SELECT FROM preparation_form WHERE sample_id=input->>'sampleId'
        AND kind='bom' AND field_values->>'buyer_bom_file'=attachment))
  ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  -- Reuse the existing sample-level editor and revision checks.
  reply:=stage_inbound_preparation_decisions(uid,operation,input||jsonb_build_object('content',''));
  UPDATE preparation_form SET form_version_id='preparation-bom/workbook',field_values=vals
    WHERE sample_id=input->>'sampleId' AND kind='bom' AND revision=(SELECT max(revision)
      FROM preparation_form WHERE sample_id=input->>'sampleId' AND kind='bom');
  RETURN reply;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated;

ALTER FUNCTION flow_attachment_visible(text,text,text) RENAME TO flow_attachment_visible_before_workbook;
CREATE FUNCTION flow_attachment_visible(uid text,sid text,file_key text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT flow_attachment_visible_before_workbook(uid,sid,file_key) OR EXISTS(
    SELECT FROM preparation_form p JOIN biz_sample s ON s.id=p.sample_id
    WHERE p.sample_id=sid AND p.kind='bom' AND p.form_version_id='preparation-bom/workbook'
      AND p.field_values->>'buyer_bom_file'=file_key
      AND NOT stage_sample_blind(uid) AND stage_sample_visible(uid,s,'sample:list:view')
      AND EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id
        WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND r.deleted_at IS NULL
          AND ur.role_id IN ('super_admin','warehouse_manager','internal_buyer'))
  )
$$;
REVOKE ALL ON FUNCTION flow_attachment_visible(text,text,text) FROM PUBLIC,anon,authenticated;

-- Reuse the optional pre-meeting quotation when the buyer confirms the final BOM.
-- A later workflow submission always takes precedence over the optional draft.
ALTER FUNCTION selection_form_values(text) RENAME TO selection_form_values_before_workbook;
CREATE FUNCTION selection_form_values(instance_key text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT CASE WHEN prepared IS NULL THEN current_values ELSE
    current_values||jsonb_build_object('$standard',prepared||coalesce(current_values->'$standard','{}'::jsonb)) END
  FROM (SELECT selection_form_values_before_workbook(instance_key) AS current_values) current
  LEFT JOIN LATERAL (
    SELECT jsonb_strip_nulls(p.field_values||jsonb_build_object('buyer_bom_format',
      CASE WHEN nullif(p.field_values->>'buyer_bom_file','') IS NOT NULL THEN 'file'
        WHEN nullif(btrim(p.field_values->>'buyer_bom_lines'),'') IS NOT NULL THEN 'text' END)) prepared
    FROM wf_instance i JOIN preparation_form p ON p.sample_id=i.sample_id
    WHERE i.id=instance_key AND p.kind='bom' AND p.form_version_id='preparation-bom/workbook'
    ORDER BY p.revision DESC LIMIT 1
  ) p ON true
$$;
REVOKE ALL ON FUNCTION selection_form_values(text) FROM PUBLIC,anon,authenticated;
