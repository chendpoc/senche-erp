# 森澈流程编辑器选型调研

2026-12-01，选型评审稿。依据[自定义表单与流程编辑器技术方案](configurable-workflow-design.md)和当前 checkout。库能力来自官方文档、源码或 npm 发布记录。现有两张交互示意图验证的是界面表达。接入后的包体、性能、兼容性和长链路排线需要原型实测。

## 1. 推荐选择

**默认选 React + TypeScript + `@xyflow/react`，只在网页后台新增的流程编辑入口加载。** React Flow 负责画布、节点、连线、选择和视口。森澈负责节点与表单属性面板、字段绑定、条件编辑、试跑、发布及运行。它可以表现示意图里的产品会决策节点、可点选的分支线和并行任务组。可点选的边标签以及节点和边的键盘操作有官方文档。 [边标签](https://reactflow.dev/learn/customization/edge-labels/) · [无障碍](https://reactflow.dev/learn/advanced-use/accessibility/) · [子流程与分组](https://reactflow.dev/learn/layouting/sub-flows/)

**Vue Flow 是等价方向的主要替代。** 团队确定采用 Vue，或需要主要参考 n8n 对 Vue Flow 的交互实现时，可以选 Vue 3 + `@xyflow/vue`。n8n 当前公开源码使用的是 `@vue-flow/core` 1.48.0。新项目应按 Vue Flow v2 文档评估 `@xyflow/vue`，n8n 源码对 v1 的工程经验需要连同新版 API 差异一起看。React Flow 的推荐基于当前没有 Vue 基座、本项目依赖定制卡片和属性编辑的需求。没有跑过相同负载的测试，无法据此判定 React Flow 比 Vue Flow 更快或更轻。 [n8n 前端依赖](https://github.com/n8n-io/n8n/blob/master/packages/frontend/editor-ui/package.json) · [Vue Flow v2 迁移说明](https://vueflow.dev/learn/troubleshooting/migrate-to-v2)

**如果首版必须做到拖动时连线自动绕开其它节点，优先试 AntV X6。** X6 的原生 HTML/SVG 节点适合保留现有后台的前端方式，其 Manhattan 路由是具体优势。它在绕行失败时可退化到普通正交路径，连续拖动、多选时的可读性与速度也需要实测。 [X6 官方入门](https://x6.antv.antgroup.com/en/tutorial/getting-started) · [X6 路由](https://x6.antv.antgroup.com/en/api/registry/router)

## 2. 候选库按实际需求比较

| 候选 | 适合的情况 | 对森澈的成本和边界 |
| --- | --- | --- |
| **React Flow** `@xyflow/react` | React 节点编辑器，节点卡片、独立端口、可交互边标签、分组和内置键盘操作 | 引入新的前端构建入口。条件面板、保存、应用级撤销、表单与执行规则由应用开发。核心 MIT，部分官方高级示例有单独的 Pro 许可。 [连接验证](https://reactflow.dev/examples/interaction/validation) · [许可证](https://github.com/xyflow/xyflow#license) · [Pro 示例](https://reactflow.dev/examples/pro-examples) |
| **Vue Flow** `@xyflow/vue` | Vue 3 编辑器，用 Vue 组件编写节点，在画布内组织父子分组 | 业务模型可与 React Flow 方案相同。引入 Vue 的新构建入口，v1 示例不可原样混用。MIT。 [自定义节点](https://vueflow.dev/examples/nodes/custom-node) · [分组](https://vueflow.dev/learn/layouting/sub-flows) · [xyflow 仓库](https://github.com/xyflow/xyflow) |
| **AntV X6** `@antv/x6` | 需要 HTML/SVG 可编程节点、端口、强布线或希望图层直接嵌入原生后台 | 可以不引入 React/Vue。画布事件与属性面板之间的状态同步和键盘可办路径需要自行设计。MIT。 [X6 节点](https://x6.antv.antgroup.com/en/tutorial/basic/node/) · [X6 核心仓库](https://github.com/antvis/X6) |
| **LogicFlow** `@logicflow/core` | 业务流程图定制、中文工程文档、希望试用传统流程图风格 | 可作为国产备选。仍须验证分组、连线标签交互、长图退回线及与表单面板同步。Apache-2.0。 [LogicFlow 官方仓库](https://github.com/didi/LogicFlow) |
| **ProjectStorm React Diagrams** | React 项目已经围绕可扩展的 model、widget、factory 体系维护画布 | 能做自定义端口和节点。此项目用 React Flow 的组件配置更直接，ProjectStorm 的模型接入需要额外工作。本次查询的 npm latest 为 7.0.4，发布日期 2024-02-15。MIT。 [自定义节点](https://github.com/projectstorm/react-diagrams/blob/master/docs/customizing/nodes.md) · [npm 记录](https://www.npmjs.com/package/@projectstorm/react-diagrams) |
| **JointJS for React** `@joint/react` | 图编辑已是独立产品能力，需要更细的图元与 SVG 控制，且计划评估商业图形组件 | 社区核心 MPL-2.0，高级一体化组件的撤销、剪贴板等能力属于 JointJS+。森澈首版优先复用简单的画布能力。 [React 集成](https://docs.jointjs.com/react/) · [许可对照](https://www.jointjs.com/license) · [Plus 组件](https://docs.jointjs.com/react/features/diagram/) |
| **bpmn-js** | 确定要交付 BPMN 2.0 XML、网关和标准符号，与 OA 或既有流程设计工具交换 | 如果互操作是硬需求，重新比较 bpmn-js 和通用画布。其 modeler 解决 BPMN 编辑，业务写回和权限仍需定义。其许可证要求水印保持可见。 [bpmn-js 工具](https://bpmn.io/toolkit/bpmn-js/) · [许可证](https://bpmn.io/license/) |
| **Rete.js** | 节点本身主要处理数据，连线表示计算或控制，例如可视计算、参数编排 | 有数据流和控制流组件。森澈需要人工任务、版本、权限、事务和审计，这些没有从该计算引擎自然得到。 [Rete.js 引擎](https://retejs.org/docs/concepts/engine/) |
| **Archify** `tt-a1i/archify` | 用结构化 JSON 生成可校验的可分享图，适合评审稿或已发布流程的说明图 | 可在需要导出评审图时评估。选型关注其生成与校验能力，它的公开工作流主要围绕 JSON、CLI、HTML 和 SVG 产物。仓库现行 Apache-2.0，历史 MIT 授权条款另见 NOTICE。 [Archify 官方仓库](https://github.com/tt-a1i/archify) |

如果提到的是名称相近的 **Archiflow**，它是一个把 React Flow 编辑和 Archify 工具链组合起来的架构工作区，可以作为产品交互参考。其业务数据和编辑行为面向架构图，森澈仍需自有的表单、条件和运行模型。 [Archiflow 仓库](https://github.com/tgsatwit/archiflow)

本次 npm Registry 查询的 latest 为 React Flow `13.0.3`、Vue Flow `2.0.3`、AntV X6 `3.1.8` 和 LogicFlow `2.2.5`。React Flow 13 的事件变更及布局 API 要按 v13 资料验证。若选 React 与 Vue 其中一个，落地时将验证通过的具体版本固定在新增前端入口的锁文件。 [React Flow 发布记录](https://reactflow.dev/whats-new) · [React Flow v13 迁移](https://reactflow.dev/learn/troubleshooting/migrate-to-v13) · [Vue Flow npm](https://www.npmjs.com/package/@xyflow/vue)

### React Flow、AntV X6、LogicFlow 的选择条件

| 实际动作 | React Flow | AntV X6 | LogicFlow |
| --- | --- | --- | --- |
| 点条件标签并同步右侧属性 | 自定义节点和边标签可直接使用 React 组件，适合同一编辑器中维护节点、规则和表单面板 | 提供 SVG、HTML、React 标签示例，需将图编辑事件接到应用的表单状态 | 支持自定义节点和边、标签扩展。传统流程图交互比较直接，定制属性面板仍需应用负责 |
| 拖动节点后处理退回线 | 基础边样式可用。复杂避障或折点编辑需要自行接入布线 | 内置正交与 Manhattan 绕节点路由。绕行失败可退回正交，多选拖动时可使用临时低成本路由 | 内置折线可调。官方核心源码的默认折线计算使用起止节点，跨其他节点的回线仍需专项验证 |
| 展开、折叠、移动四岗组 | 有子流程及父子节点。折叠后隐藏子任务和保留汇合边由业务界面决定 | 有嵌套和交互嵌入，官方提供折叠示例 | 有动态分组扩展、泳道和 BPMN 适配。需要检验折叠后的入线、出线及退回线 |
| 撤销拖动、改线和挂表 | 官方提供单独许可的撤销示例。森澈可在草稿状态里统一实现 | History 插件支持图元素、属性变化及批量撤销 | 有画布撤销、重做。挂表、表单版本与业务条件仍应纳入应用草稿的统一撤销 |

证据来自 [React Flow 边标签](https://reactflow.dev/learn/customization/edge-labels)、[子流程](https://reactflow.dev/learn/layouting/sub-flows)、[撤销示例](https://reactflow.dev/examples/interaction/undo-redo)、[X6 路由](https://x6.antv.antgroup.com/en/api/registry/router)、[群组](https://x6.antv.antgroup.com/tutorial/intermediate/group)、[History](https://x6.antv.antgroup.com/tutorial/plugins/history)、[LogicFlow 扩展入口](https://github.com/didi/LogicFlow/blob/master/packages/extension/src/index.ts)、[折线源码](https://github.com/didi/LogicFlow/blob/master/packages/core/src/model/edge/PolylineEdgeModel.ts)及[撤销 API](https://07.logic-flow.cn/guide/basic/redoundo.html)。折线判断基于核心默认实现，插件及实际表现需用锁定版本验证。

按当前示意图，用户最常做的是点节点或连线、改字段和规则，优先 React Flow。若全图常展开且退回线必须随拖动避障，优先 X6。若界面转向传统流程图并明确需要泳道、折叠分组、BPMN 适配，LogicFlow 更值得进入原型对比。三者都可显示四岗分组，实际汇合、权限和样品数据写回由森澈服务端承担。

## 3. 放进现有后台的方式

当前后台由 `cloudfunctions/sencheWarehouse/admin/index.html`、`client.ts` 和 `style.css` 构成。构建脚本用 tsc 编译后台脚本，HTTP handler 从固定资源清单提供文件。`/mini` 后台 POST 使用同源校验及 `senche_admin` Cookie，Cookie 路径为 `/mini`。页面 CSP 只允许同源脚本和样式。这些边界决定嵌入方式。 [后台入口](../../cloudfunctions/sencheWarehouse/admin/index.html) · [HTTP 入口](../../cloudfunctions/sencheWarehouse/admin/http.ts) · [后台打包](../../scripts/build-tracking.mts)

1. 一个同源编辑器入口挂载在现有后台新增的「流程设计 / 表单库」区域。首次进入时按需加载已打包的 JS/CSS。首轮用白名单可服务的明确资产名验证加载。使用 Vite 作为独立构建候选，需核对产物的 ESM 路径、CSS 加载和 CSP 控制台。先验证现有会话与资源加载路径，再决定是否引入多 chunk。
2. 图中卡片显示标题、节点类型、岗位、挂表和错误摘要。复杂字段、条件和写回设置放在属性面板。流程节点列表与画布双向选中，便于键盘定位和编辑长链路。拖动节点只更新坐标。改名、改连线、改绑定分别产生可撤销的编辑操作。
3. 保存分为流程语义与布局。语义包含稳定的节点及出口 ID、分支优先级、默认出口、表单版本、字段映射和汇合规则。布局包含节点坐标、画布分组折叠和偏好的视口。使用应用自己的数据结构保存、发布和回读，前端将其映射为 React Flow 的 nodes/edges。版本比对时把位置变化与业务改动分开。分支排名来自连线配置，画布位置调整不会改变运行去向。
4. 表单设计器与流程画布各有用途，可以共享授权字段目录与版本化定义。表单库先实现字段列表、排序和配置预览，桌面和小程序分别用自己的组件渲染同一份定义。需要 JSON Schema 网页预览时可以试 RJSF，它提供表单渲染，绑定与写回规则仍来自森澈定义。 [RJSF 官方文档](https://github.com/rjsf-team/react-jsonschema-form/blob/main/packages/docs/docs/00-introduction.mdx)
5. 服务端负责发布校验与运行。画布上的连接检查提供即时反馈，保存和发布重验节点结构与字段权限。运营试跑使用与实际运行相同的规则解释器和合成输入。实际提交仍按业务方案将字段写回、任务完成、分支推进与审计一起提交。小程序只消费服务端投影和动态表单。

当前 HTTP 层对 `event.body.length > 65536` 的请求返回 413。试验时测完整模板、字段定义及布局保存载荷的字节数和字符数。超过现有门槛时优先按表单版本独立保存并引用，再决定是否调整已验证的服务端限额。 [HTTP 请求校验](../../cloudfunctions/sencheWarehouse/admin/http.ts)

## 4. 长链路布局与复杂度

第一版使用从左到右的主链、可折叠的四岗任务组和独立的可点击条件边。初始模板用经过检查的布局。保留手工移动、自动定位节点和适配视口。总办退回使用有明确目标的虚线边，在边标签处读出退回去向。

React Flow 提供边的路径和渲染组件，官方布局指南将自动排列和更高级的路由交给外部库。可将「整理布局」作为显式操作。若真实模板证明分组及交叉回线确实需要自动排版，再评估 `elkjs` 的分层、正交与跨组布局。ELK 计算出的折点需要交给对应的边组件绘制，随鼠标移动持续全图重排会改变用户手工布局。若想要拖动时稳定绕路，优先拿同一图测试 X6。 [React Flow 布局指南](https://reactflow.dev/learn/layouting/layouting/) · [ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html) · [ELK JS 许可](https://github.com/kieler/elkjs/blob/master/package.json)

## 5. 选型验收

先用 React Flow 做一个便于删除的本地原型，使用同一份业务样例及合成数据。以「产品会三分支 → 四岗并行 → 总办复核 → 指定任务退回」为交互路径，同时载入完整链路看实际布局。用放大到约 50 个节点的合成模板观察余量，节点数量是试验规模。

| 验证项 | 通过条件 |
| --- | --- |
| 节点与分支编辑 | 新建节点，设置岗位和表单，能连出留样、确定推进、淘汰及默认去向。选中连线可编辑条件和顺序。重新打开草稿后逻辑与布局一致 |
| 并行与返工 | 展开四岗可定位子任务，折叠后仍看得出汇合与退回。移动节点、缩放及复载后连线和中文标签清楚 |
| 键盘与中文输入 | 能从节点列表选择节点并编辑属性。中文输入法组词时，Delete、Space、快捷键及拖拽监听不会误操作画布 |
| 状态同步 | 撤销一个改线或挂表操作后，画布和属性面板一致。保存冲突可读回新版数据并保留待确认的改动 |
| 构建与流畅度 | 记录编辑器冷加载请求和压缩后 JS/CSS、完整模板与压力模板缩放和拖动表现。确认登录入口不预加载编辑器，Chrome 与目标使用浏览器无 CSP 或资源路径错误 |
| 权限与试跑 | 有权限的管理员可打开编辑入口，普通用户不能调用配置写入。试跑准确展示分支选择及预计写回字段，正式记录无变化 |

如果原型最大的差距集中在布线，用同一流程和浏览器再测 X6。若主要差距在团队长期维护 Vue 的成本，优先试 Vue Flow v2。文档调研阶段完成了能力和依赖核对，以上交互、打包及性能结果待实测。

## 6. 已确认的原型范围

用户确认采用 React Flow。验收对象为 `demos/workflow-editor` 下的独立本地原型，业务依据为[自定义表单与流程编辑器技术方案](configurable-workflow-design.md)，交互沿用已评审的桌面三栏示意图。

1. 固定 React Flow 版本，建立独立 Vite + TypeScript 入口及示例流程。使用墨绿 `#13624C`、淡灰绿画布 `#F3F6F4`、PingFang SC 和 Microsoft YaHei。
2. 实现节点选中、拖动、新建和连线，修改分支、挂表、折叠并行组、草稿撤销和本地保存。图坐标和流程规则分别保存。
3. 配置示例表单字段与记录或写回用途，验证留样、确定、淘汰和默认分支。显示预计写回的示例样品及字段，展示总办进入、定向退回的结果。
4. 通过类型检查、构建和真实浏览器交互核验，交付本地预览及验收边界。实际办理、权限、线上样品写回和部署均在后续正式实现阶段验证。

本地原型已交付，启动命令与浏览器验收结果见[原型说明](../../demos/workflow-editor/README.md)。
