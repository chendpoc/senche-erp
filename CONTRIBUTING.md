# 贡献指南

## 提交与评审

- 从 `main` 开小分支，一个 PR 聚焦一个议题或可独立验证的改动。PR 关联议题，写清问题、范围、验证命令和结果。业务改动与大规模格式清理分开。
- 按需说明数据及接口兼容性、云环境或权限影响、回滚方式、真机或专用测试环境证据。每次修改后在最新 SHA 重跑检查，至少一名非作者完成复审，关闭所有评审阻断。检查器或工作流变更也需要独立复审。
- 本地质量检查、业务回归和独立复审通过后，建议由维护者 squash merge。保留 PR 号和议题号，便于从 `main` 定位改动和回滚。回滚通过新的 PR 完成。

## 工作区入口

使用 Node 24.18.0 和 pnpm 9.15.9。在根目录冻结安装后，运行 `pnpm dev:web` 启动本机隔离仓，使用终端显示的一次性登录码进入网页后台。`pnpm build:web` 单独构建浏览器资源，`pnpm build:function` 生成包含这些资源的函数包。微信开发者工具继续打开仓库根目录，根项目配置指向小程序 workspace。

| 工作区 | 职责 |
|---|---|
| `apps/miniprogram` | 原生微信页面和组件 |
| `apps/web` | 管理后台、节点及表单配置 |
| `cloudfunctions/sencheWarehouse` | Server、仓库权限、业务动作与流程执行 |
| `tools` | 类型检查、质量门禁和构建工具 |
| `demos/sample-flow-x6`、`demos/workflow-editor` | 可独立构建的设计原型 |

## 本地与 CI

使用 `.nvmrc` 中的 Node 版本。安装 nvm 后可运行 `nvm install && nvm use`。普通开发分支和 PR 记录最终提交的本地检查结果，包括业务回归和[小程序代码规范](docs/code-style.md)的质量检查。

```sh
pnpm install --frozen-lockfile --ignore-scripts
sh scripts/test-business.sh
pnpm typecheck
target_sha=$(git rev-parse origin/main)
pnpm --dir tools run check --tree HEAD --base "$target_sha"
pnpm test:quality
```

`business-regression` 使用相同的离线回归命令，覆盖云函数、页面、兼容性和 E2E 测试工具。`quality` 额外构建云函数检查包体接线，并运行固定版本 actionlint 校验工作流。两项检查都会在目标为 `main` 的 PR 上运行，使用 PR 基线核对提交树，并在新推送后取消过时的运行。CI 使用只读仓库权限。真实微信登录、专用云环境和真机 E2E 另行验证并记录目标和证据。

推送到 `main` 还会触发 `Demo function sync`：先运行上述离线检查，再以同一完整提交准备客户端和专用演示函数清单，仅更新 `sencheWarehouseDemo` 代码并下载回读清单。该任务不修改正式函数、数据库、权限或函数环境变量；所需腾讯云凭据只从 GitHub Actions secrets 注入。详见[专用演示构建与部署](docs/demo-cloud-release.md)。

## 发布前 CI

推送 `release/1.0.0` 一类的发布分支或 `v1.0.0` 一类的版本标签会触发 `quality` 和 `business-regression`。目标为 `main` 的 PR 也运行这两项检查。本地切换分支或打标签后，将该 ref 推送到 GitHub 才会触发；`main` 推送另由演示同步 workflow 重跑检查并部署专用函数。

1. 从已同步的 `main` 选定要发布的完整提交 SHA。推送对应的发布分支或版本标签触发检查。
2. 在 GitHub Actions 核对候选提交的 `quality` 和 `business-regression` 均通过，确认两个检查对应本次发布所用的同一完整 SHA。也可用 `gh run list --commit "$release_sha"` 查询，其中 `release_sha` 为已选定的完整提交 SHA。
3. 两项检查通过后，使用该 SHA 准备发布包，再按现有流程上传或部署。候选提交变化时，推送新候选并重新核对 CI。

微信正式上传的 `beforeUpload` 会用远端发布引用以及同一提交的两项 GitHub Actions 检查核对发布资格。本地演示预览沿用演示清单校验。

质量检查对比提交树。发布分支快进更新使用推送前的版本作为基线。首次推送发布分支或标签时优先使用可达的较早发布标签，回退到 `main` 的合并基点或候选提交的父提交。

## main 合入保护

建议禁止直推，要求至少一名非作者审批，推送新提交后重新审批，并把 `quality` 和 `business-regression` 设为 `main` 的必需状态检查。按 PR 合入清单核对本地验证；发布流程同样要求这两项检查通过。 [GitHub 分支保护说明](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
