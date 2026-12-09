# 小程序代码规范与提交检查

需要 Git、npm 和 Node.js 24（与 CI 一致）。质量工具本身支持 Node.js 22.13 以上的 22.x；
业务回归里的 `.ts` 用例需要类型剥离能力，要 Node 24 或 22.18 以上。在仓库根目录执行：

```sh
npm --prefix tools ci --ignore-scripts
npm --prefix tools run hooks:install
npm --prefix tools run check
```

`hooks:install` 把本机保护安装到此仓库 Git 公共目录下的 `hooks/`，供各工作树使用。发现自定义 `core.hooksPath`（含旧安装的 `.githooks`）或同名 hook 时会保留原配置并提示维护者串接。使用自定义 hooks 的维护者可将 `node --experimental-strip-types scripts/root-release-hooks.mts invalidate` 串接到既有 post-checkout、post-merge、post-commit 和 post-rewrite；需要兼容回退到早期提交时，存放一份该脚本到本机稳定路径再调用。如果仍使用以前的 `hooks:install`，也可以先核对各工作树及全局 hooks 均没有自定义内容，再自行运行 `git config --local --unset core.hooksPath` 并重新安装。安装到默认目录后，pre-commit 和 pre-push 分别调用工作树已追踪的 `.githooks/pre-commit`、`.githooks/pre-push`。pre-commit 用暂存树的工具、锁文件、配置和源码执行 ESLint 等质量检查，依赖安装在临时目录，复用 npm 缓存；部分暂存时，用 `git diff --cached` 核对本次提交的内容。pre-push 归档精确 HEAD，在隔离目录初始化独立 Git 元数据、安装锁定依赖并运行类型检查和完整业务回归，不把未提交文件带入结果，也不创建 worktree。普通 `check` 读取本地工作树。Actions 在目标为 `main` 的 PR、发布分支或版本标签上检查对应的提交树。基线选择与发布验收见[贡献指南](../CONTRIBUTING.md)。

```sh
npm --prefix tools run typecheck
npm --prefix tools run test:quality
node --test "tests/**/*.test.{js,ts}"
```

业务回归用 `node --test "tests/**/*.test.{js,ts}"`（`sh scripts/test-business.sh` 与 `business-regression` 同一条命令），同时收 `.js` 和 `.ts`。部分 TS 用例（二维码解码）通过 `tools/` 的依赖加载源码，所以同一 job 先 `npm --prefix tools ci --ignore-scripts` 再跑用例；缺依赖时那几条会带原因跳过，不计入执行。
自有新增用例写 `.test.ts`；换测试入口时保留 `.ts`，否则新增用例会被静默漏跑。

`test:quality` 在临时仓库里实际提交并验证正反例。修改检查器、规则、依赖或工作流时也跑它，并用 actionlint 1.7.11 检查工作流。CI 用锁文件干净安装，再运行 `typecheck`、提交树检查和质量回归。`main` 推送的 `Demo function sync` 也执行这些检查，全部通过后才更新专用演示函数。

## WXML

- 标签在独立行时，按嵌套层级使用两空格。多属性起始标签逐属性换行，每个属性比所属标签多缩进两空格。行内混合内容保留产生显示文字的空白。需要查具体写法时参照 `pages/samples/index.wxml` 和 `components/sample-card/index.wxml`。
- 新增事件优先使用 `bind:tap`、`catch:tap` 等显式写法。处理函数用动词开头的 lowerCamelCase，如 `openSample`。绑定数据用 lowerCamelCase，布尔值优先用 `is`、`has`、`can` 等表明含义。已有事件命名随功能变更评估。
- 属性读取、取反、简单比较可留在模板。嵌套三元、复用判断、跨字段计算和权限决策在页面或组件中计算，再绑定派生状态。两处以上反复出现且共同演进的大块界面提取组件，纯展示片段可用 `template`。
- 门禁用 WXML 解析器验证模板及插值，检查标签缩进和属性换行。名称、动态事件、表达式复杂度、重复结构、WXS 和混合文本空白由评审确认。布局修改后用微信开发者工具编译和走查，保留原绑定及文案。

## 所有权与存量

PR #5 合并提交 `9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49` 有 490 个跟踪的 WXML。`app.json` 注册了样品库、样品档案、样品登记和签收入库，样品库引用样品卡，共 5 个自有模板。`tools/quality/wxml-scope.json` 记录剩余 TDesign 镜像和示例目录，包括 `pages/home/`、`pages/action-sheet/`、`components/demo-block/`、`demos/`。其中 394 个是示例或镜像模板，91 个在跟踪的 `miniprogram_npm/`。工具也排除 `vendor/`、第三方依赖和构建产物目录。

检查从 `app.json` 主包及分包入口开始，跟随本地 `usingComponents`、组件默认实现及 WXML 的 `import` / `include`。新增独立自有模板需登记到 `ownUnregisteredTemplates`。入口可达的自有模板和同名脚本优先纳入，即使引用位于示例目录。

hook 和 CI 都按对照提交的入口及范围配置计算原检查清单。仍存在的受检文件必须继续受检，移出入口的自有模板若保留，需登记到 `ownUnregisteredTemplates`。目标提交尚无质量配置时，从上述固定主分支提交推导旧镜像目录，再按目标提交自己的入口算出原检查清单。实际删除的文件可退出范围，同时清理其存量基线条目。

改名后的自有源码须继续受检。Git 可能把改名并重写识别成删除加新增，或把覆盖已有文件识别成修改。删除受检路径时，先将目的地纳入检查范围，或将无关的镜像、第三方源码更新放到独立 PR。这样能区分仅删除受检文件的变更，并保留独立更新镜像和依赖的入口。

JS/TS 使用 ESLint 检查未定义 JS 变量、不可达代码、重复键、未使用变量等语义规则。TS 使用专用解析器及规则。`tools/quality` 由 Node 去除类型后直接运行，并用 `tsc --noEmit` 严格检查。云函数的类型检查与编译按模块接入：`tools/tsconfig.tracking.json` 做 `noEmit` 类型检查，`scripts/build-tracking.mts` 用 `tools/` 里锁定的 tsc 编译成 CommonJS 临时包（生成物在 `build/`，不入库，见 `docs/logistics-tracking-adapter.md`）。WXML 布局和 JS/TS 语义分别检查。

新增自有源码路径使用 TypeScript。检查以目标树为准，拒绝新增的 `.js`、`.cjs`、`.mjs`、`.jsx`，也涵盖改名后产生的新路径。目标树已有的 JS 继续接受现有检查；若在存量清单中登记，还需遵守下一段的锚定要求。依赖、生成目录及目标树已登记的镜像可排除，同名自有组件脚本仍纳入检查。`cloudfunctions/` 不做目录级例外。目标树已有且未登记的 CommonJS 部署入口（`main: index.js`）和现有模块仍由 lint 检查；新增模块按 TypeScript 接入类型检查与部署包编译（首个模块见 `docs/logistics-tracking-adapter.md`）。

写在本规则启用前的分支，`tools/quality/legacy-javascript.json` 记录一条锚定提交（`anchor`）及其上原样存在的路径和内容 SHA-256，用来抵消「相对 PR 目标提交全部算新增」的判定。条目只在路径与内容都与锚定提交完全一致时生效，因此新建路径、改写内容和改名移动依然被拦，被改过的文件必须转为 TypeScript 或删掉条目。锚定提交只能引用规则启用前的固定提交，不得更换；条目只能随文件转换、移动或删除而减少，不能新增或更新；目标树里不存在的条目属于仍在各自分支上的文件，不在这里报错。新增条目时会从仓库读取锚定提交核对内容，所以那个提交必须可读（`quality` 用 `fetch-depth: 0`）。

`tools/quality/baseline.json` 为已有违规文件记录路径及内容 SHA-256。仅对应内容原样存在时可沿用。修改或改名的文件须通过检查，修复或删除后移除旧条目。初次基线锚定上述主分支提交，之后只能删除条目。可用 `npm --prefix tools run --silent check -- --report` 盘点当前违规，更新基线时只删除已解决的条目。

## 维护入口

样品库事件和筛选在 `pages/samples/index.js`，样品卡 `open` 事件在 `components/sample-card/index.js`。云操作名由 `services/warehouse-api.js` 发给云函数，动作分发和提交在 `cloudfunctions/sencheWarehouse/handler.js`，权限及业务状态规则在 `warehouse.js`，数据库接入在 `index.js`。页面回归在 `tests/pages.test.js`，云路由和写入语义在 `tests/cloud-warehouse.test.js` 与 `tests/cloud-create-request.test.js`。
