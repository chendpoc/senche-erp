# 双端 UI 重设计 Prompt 集合

本目录用于森澈样品 ERP 的小程序与 Web 管理后台 UI 重设计。每个页面或独立模块对应一份可直接交给 Kimi Design 的 Prompt。

## 使用方法

1. 每次只选择一个页面或模块，复制对应 Markdown 文件的全部内容到 Kimi Design。
2. 首轮设计可同时附上 [共享设计约束](00-shared-design-brief.md)，后续同端页面只需使用各自的独立 Prompt。
3. 先确认主路径、信息层级和默认状态，再补充弹层、空数据、加载、失败及无权限状态。
4. 一个页面验收后再开始下一个页面，避免跨页面同时生成导致结构和组件不一致。

## 共同要求

- **这是第一版系统，从产品功能和业务闭环重新设计，不复刻现有页面。** 现有实现只作为业务盘点参考。
- **简洁、清晰、简单是最高优先级。** 先保证找得到、看得懂、能完成，再考虑视觉表现。
- 每份 Prompt 先要求定义目标用户、核心任务、V1 保留/合并/后置功能，再生成高保真页面。
- 小程序聚焦扫码、现场收样和本人移动办理；Web 聚焦管理、批量处理、配置和审计。**供应商与产品会例外：管理员在小程序也拥有完整管理闭环和直接入口。**
- 小程序使用 **TDesign 默认主题和默认颜色**；Web 使用 **Vue 3 + Ant Design Vue 4 默认主题和默认颜色**。
- 保留权限、盲审、审计、幂等和数量口径等业务约束，但不把机制说明堆到界面上。
- 输出中文、可编辑的高保真设计稿和必要的交互标注，使用可信的 ERP 示例数据，避免营销页式表达。

## 小程序 Prompt

| 顺序 | 页面 / 模块 | Prompt |
|---|---|---|
| 00 | 应用导航与工作台 | [00-app-shell-workbench](miniprogram/00-app-shell-workbench.md) |
| 01 | 样品库 | [01-sample-library](miniprogram/01-sample-library.md) |
| 02 | 样品详情与八类资料 | [02-sample-detail](miniprogram/02-sample-detail.md) |
| 03 | 样品提报与编辑 | [03-sample-form](miniprogram/03-sample-form.md) |
| 04 | 登记收样与确认入库 | [04-sample-receive](miniprogram/04-sample-receive.md) |
| 05 | 我的待办 | [05-my-tasks](miniprogram/05-my-tasks.md) |
| 06A | 产品会列表与场次管理 | [06-meeting-list](miniprogram/06-meeting-list.md) |
| 06B | 产品会详情与完整评审 | [06-meeting](miniprogram/06-meeting.md) |
| 07 | 样品快查 | [07-sample-query](miniprogram/07-sample-query.md) |
| 08 | 台账导入导出 | [08-sample-export](miniprogram/08-sample-export.md) |
| 09 | 产品卡 | [09-product-card](miniprogram/09-product-card.md) |
| 10 | 样品图片浏览 | [10-sample-gallery](miniprogram/10-sample-gallery.md) |
| 11 | 分类管理与分类选择 | [11-categories](miniprogram/11-categories.md) |
| 12 | 货架管理与货架样品 | [12-shelves](miniprogram/12-shelves.md) |
| 13 | 成员管理与工作交接 | [13-membership](miniprogram/13-membership.md) |
| 14 | 个人信息 | [14-profile](miniprogram/14-profile.md) |
| 15 | 邀请码准入与身份绑定 | [15-auth-gate](miniprogram/15-auth-gate.md) |
| 16 | 操作日志弹层 | [16-audit-log](miniprogram/16-audit-log.md) |
| 17 | 供应商列表（管理员） | [17-supplier-list](miniprogram/17-supplier-list.md) |
| 18 | 供应商详情与完整管理 | [18-supplier-detail](miniprogram/18-supplier-detail.md) |

## Web Prompt

| 顺序 | 页面 / 模块 | Prompt |
|---|---|---|
| 00 | 应用框架与权限导航 | [00-app-shell](web/00-app-shell.md) |
| 01 | 登录与访问状态 | [01-login-access](web/01-login-access.md) |
| 02 | 供应商列表、详情与审核 | [02-suppliers](web/02-suppliers.md) |
| 03 | 样品列表 | [03-sample-list](web/03-sample-list.md) |
| 04 | 样品新建与编辑 | [04-sample-editor](web/04-sample-editor.md) |
| 05 | 样品详情与业务办理 | [05-sample-detail](web/05-sample-detail.md) |
| 06 | 收样与确认入库 | [06-inbound](web/06-inbound.md) |
| 07 | 扫码查询 | [07-scan](web/07-scan.md) |
| 08 | 货架列表与详情 | [08-shelves](web/08-shelves.md) |
| 09 | 类别树与类别详情 | [09-categories](web/09-categories.md) |
| 10 | Excel 台账 | [10-excel](web/10-excel.md) |
| 11 | 成员、部门与邀请 | [11-members-invites](web/11-members-invites.md) |
| 12 | 角色与权限 | [12-roles-permissions](web/12-roles-permissions.md) |
| 13 | 操作审计日志 | [13-audit](web/13-audit.md) |
| 14 | 产品会列表（场次） | [14-meeting-list](web/14-meeting-list.md) |
| 15 | 产品会详情与评审 | [15-meeting-detail](web/15-meeting-detail.md) |

## 推荐设计顺序

先完成双端的应用框架、样品列表、双端供应商列表、双端产品会列表和样品详情，再完成提报、收样入库等核心操作，随后处理其他主数据、成员权限、审计和低频页面。小程序的供应商与产品会按管理员完整业务闭环设计，提供直接入口，不以只读页面或 Web 跳转代替。产品会先设计场次列表，再进入某一场的上会名单与评审。每轮只引入本页需要的业务状态，历史工作区的流程节点和冻结模板按当前工作区模式单独呈现。

业务依据见 [Web 产品总纲](../web-admin/PRD.md)、[样品管理规则](../web-admin/modules/02-samples.md) 和 [独立样品管理说明](../../specs/sample-independent.md)。
