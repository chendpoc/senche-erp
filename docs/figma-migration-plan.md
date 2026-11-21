# Figma 迁移计划

来源：已核验的 Stitch 小程序 V1.1，`stitch-design/manifest.json` 中22张当前稿。网页稿、旧DESKTOP源稿不迁移。用户已授权迁移。

用户补充的下载源：`/Users/chenjiayu/Downloads/stitch_tdesign_v1` 与 `/Users/chenjiayu/Downloads/stitch_tdesign_v1 2`。共22个独立 `code.html`，SHA256核对全部与当前定稿一致；后续转换直接复用这些内容。附带PNG缩放到1600px长边，S6缺PNG，但HTML完整；转换保持390px逻辑尺寸，不按缩略PNG像素尺寸建画板。比对记录见 `figma-migration/download-source-comparison.json`。

交付：Figma Design 文件，按买手、管理员、审计和资料预览组织，保留390逻辑宽度和页面状态名称；尽量保留文字、容器、图标为可编辑节点，照片作为独立图片素材。不能将整页截图贴进去并声称完成可编辑设计迁移。

顺序：确认目标团队并建文件→登记Figma会话→检查中文字体与TDesign相关库→从已固化HTML提取结构和素材→先迁移并核对代表页面→迁移全部22稿→回读节点类型/数量/宽度和当前截图→返回文件链接与迁移范围。

验收：22张当前画板、390px逻辑宽度、无外层桌面容器；关键文案及业务操作保持原稿；可编辑结构与图片资产分开统计；实测导入效果及字体限制据实记录。迁移不代表小程序交互实现或真实业务API接通。

## V1.2 增量

新增 C1–C3 原生分类管理设计，当前25张；更新 A1 管理入口、S8 图片导出及 M3 入口文案，并统一 M2/M3/A1/S5/S8 卖点。当前结构验收及截图见 `figma-migration/README.md`，原22张迁移证据留存在 `verification-v1.1.json`。

## V1.3 增量

按用户批准补齐 H1–H5 货架管理，当前30张；更新 A1 维护入口、M4 货架查询与 D1 货架操作示例。验收包括原生图层、390px 宽、既有按钮/颜色复用、图片填充及 Figma 实际截图二维码识别。当前结构保存在 `verification.json`，25张时的快照保存在 `verification-v1.2.json`。此阶段仍为设计交付。
