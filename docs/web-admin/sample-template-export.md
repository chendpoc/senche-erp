# 样品原模板下载

管理员在「台账导入导出 → 样品详情导出模板」选择私有原工作簿和配套映射。请使用已核对的模板，保留表头、固定说明和公式，并为所有可能含业务数据的格位配置映射。模板中不应夹带与下载样品无关的历史业务数据。上传权限为 `workflow:def:manage`。首次登记修订号是 0，替换时使用上次返回的修订号。

以下仅说明映射格式，位置均为合成示例。实际工作表名、输入格位与公式由模板维护者核对原件。原文件及映射所引用的私有业务资料不进入仓库。

```json
{
  "workflowVersionId": "standard-sample-v1/1",
  "expectedRevision": 0,
  "sheets": [
    {
      "sheetName": "合成核价",
      "nodeKey": "N6B_PRICING_BOM",
      "formVersionId": "standard-sample-form/1",
      "categoryFamily": "food",
      "cells": [
        { "address": "B5", "fieldKey": "buyer_bom_lines", "columnKey": "B8" },
        { "address": "F5", "fieldKey": "pricing_bom_lines", "columnKey": "F8" }
      ]
    },
    {
      "sheetName": "合成资质",
      "nodeKey": "premeeting",
      "formVersionId": "risk/1",
      "cells": [
        { "address": "C4", "fieldKey": "qualified" },
        { "address": "D4", "fieldKey": "risk" }
      ]
    }
  ]
}
```

- `categoryFamily` 可选，食品用 `food`，非食品用 `nonfood`。两个类别分别映射到原件各自的工作表。
- 单元格可覆盖 `nodeKey` 和 `formVersionId` 以绑定同一工作表上另一份授权表单。普通字段使用 `fieldKey`；BOM 存量逐格明细使用 `columnKey` 选取原记录中的键；多行数据使用从 0 开始的 `rowIndex` 和 `columnKey`。输入格不得覆盖公式或合并区从属格位。
- 会前风控、报价分别使用 `risk/1`、`quote/1`，复用会前记录列表的数据可见范围。普通字段映射最新可见记录；`records` 按时间降序提供每位提交人的最新一条，配置多行可逐条取值。表单附件标识和历史版本不参与填值。
- 在样品详情可逐表下载或合并下载。获取列表、每次下载都检查账号的样品可见范围和该样品的导出权限，填值前再按记录与字段投影过滤。无流程实例的样品沿用当前标准流程版本的模板。
- 直连 PostgreSQL 运行时可单独配置私有 CloudBase 存储使用的 `CLOUDBASE_API_KEY`。共享 RPC 模式暂缺 #189 的表单读取契约。使用合成工作簿做回归，私有原件的逐格对照、实际公式重算及 Excel 真机验收另行完成。
