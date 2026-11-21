# Figma 迁移结果

[打开 Figma 设计稿](https://www.figma.com/design/G7Bsw3TRbJCb4QMqRRIyXt?node-id=6-12)

当前 V1.3 为30张小程序设计及状态。新增 [H1–H5 货架维护与入库选择](https://www.figma.com/design/G7Bsw3TRbJCb4QMqRRIyXt?node-id=40-338)，并更新 A1 管理入口、M4 货架查询及 D1 货架操作示例。新增表单共9个现有本地按钮组件实例，图片复用原有独立素材，二维码保持矢量结构。

V1.3 回读：952个文字图层、926个矢量节点、143个按钮实例、40处独立图片，全部30张宽390px、字体 Noto Sans SC，没有整页截图图层。已检查[货架组渲染图](figma-shelf-v1.3.png)和[H4二维码](figma-H4-v1.3.png)，后者实际识别出 `senche://shelf/shelf-a`。当前结构见 [verification.json](verification.json)，V1.2 快照另存 [verification-v1.2.json](verification-v1.2.json)。以下版本为历史记录。

当前 V1.2 为25张小程序设计及状态：原22张已迁移，新增 C1–C3 管理员分类维护；A1 增加分类管理入口，S8 改为图片导出，M3 同步入口说明。M2/M3/A1/S5/S8 的同一样品卖点统一为已填内容，移除生成器补出的宣传断言。

V1.2 回读：所有画板宽390px；817个文字图层、819个矢量节点、134个按钮实例、38处独立图片，无整页截图填充。新增分类表单复用现有本地按钮组件和颜色变量。参见[当前结构](verification.json)、[分类管理预览](figma-category-v1.2.png)、[S8图片预览](figma-S8-v1.2.png)。以下为首次迁移的历史记录。

已迁移22张当前小程序页面及交互状态，按买手、管理员、审计与资料预览组织。用户下载的两个目录中22个HTML与当前定稿逐字节一致，直接作为迁移依据；网页稿与旧DESKTOP稿未迁移。

验收回读：所有画板宽度390px；760个原生文字图层、734个矢量节点、130个按钮实例、38处独立图片。没有以整页截图充当设计图层。另有106个本地按钮组件，沿用当前稿的外观及项目颜色变量，并非官方TDesign远程库。

Figma 环境无苹方，中文使用 Noto Sans SC。已核对代表页的换行与布局并修正短标签折行；该字体差异保留记录，不宣称与Mac截图逐像素相同。

验证文件：[结构回读](verification.json)、[下载源比对](download-source-comparison.json)、[整体预览](figma-overview.png)、[列表预览](figma-M1.png)。

这是设计图层迁移，保留了原有静态页面和交互状态。Figma跨画板点击原型、小程序前端交互、业务mock联动及真实API均不属于本次迁移完成的验证范围。
