# V2 增量设计 Prompt

本目录只包含本轮需要调整的**小程序供应商与产品会模块**。原有 `docs/design` 下的 V1 Prompt 不作为本轮修改对象。

> 按上下文，“产品列表”对应产品会场次列表。

## 文件

| 模块 | 文件 | 用途 |
|---|---|---|
| 共享覆盖约束 | [00-v2-overrides](00-v2-overrides.md) | 管理员入口、默认主题、双模块完整闭环 |
| 供应商 | [01-miniprogram-supplier-list](01-miniprogram-supplier-list.md) | 供应商列表、筛选、新建入口 |
| 供应商 | [02-miniprogram-supplier-detail](02-miniprogram-supplier-detail.md) | 档案、资质、审核、关联样品、启停和历史 |
| 产品会 | [03-miniprogram-product-meeting-list](03-miniprogram-product-meeting-list.md) | 会议场次列表、新建、编辑、取消和状态入口 |
| 产品会 | [04-miniprogram-product-meeting-detail](04-miniprogram-product-meeting-detail.md) | 名单准备、开始、逐款评审、结束和历史 |

## 提交方式

在新的 Kimi Design 会话中，每次提交：

1. `00-v2-overrides.md`
2. 当前要设计的一份页面 Prompt

例如设计供应商列表时，提交 `00-v2-overrides.md` 与 `01-miniprogram-supplier-list.md`。设计产品会列表时，提交 `00-v2-overrides.md` 与 `03-miniprogram-product-meeting-list.md`。

同一会话的后续修改直接描述调整意见，并附上当前设计稿。V2 与 V1 分开提交，避免覆盖已经完成的 V1 设计上下文。
