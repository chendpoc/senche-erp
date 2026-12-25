# 贡献指南

## 提交与评审

- 从 `main` 开小分支，一个 PR 聚焦一个议题或可独立验证的改动。PR 关联议题，写清问题、范围、验证命令和结果。业务改动与大规模格式清理分开。
- 按需说明数据及接口兼容性、云环境或权限影响、回滚方式、真机或专用测试环境证据。每次修改后在最新 SHA 重跑检查，至少一名非作者完成复审，关闭所有评审阻断。检查器或工作流变更也需要独立复审。
- 本地质量检查、业务回归和独立复审通过后，建议由维护者 squash merge。保留 PR 号和议题号，便于从 `main` 定位改动和回滚。回滚通过新的 PR 完成。

## 工作区入口

使用 Node 24.18.0 和 pnpm 9.15.9。在根目录冻结安装后，运行 `pnpm dev:web` 启动 Vite 管理后台，通过现有账号密码或小程序授权码登录。`pnpm build:web` 单独构建浏览器资源，`pnpm build:function` 生成云函数包。微信开发者工具继续打开仓库根目录，根项目配置指向小程序 workspace。

首次在微信开发者工具编译、真机调试或预览前，在仓库根目录运行 `npm run build:mini-packages` 生成小程序共享包。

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

PR 与 `main` 使用 `test-affected.ts` 按变更范围运行 lint、类型、业务、服务端、构建和质量检查；共享 Package 变更会触发双端必要回归。提交树检查仍核对实际 diff。发布分支使用独立的 `release-gate`，执行完整 lint、format、类型、业务、服务端、PG、迁移、双构建和质量门禁。发布构建与质量检查、Server 集成测试和四组 PostgreSQL 测试在独立任务中并行运行。每个数据库任务使用独立数据库服务，分片内仍串行；所有任务成功时，汇总 `release-gate` 才通过。本地仍可使用 `node scripts/test-release.ts` 运行完整门禁。CI 使用只读仓库权限。真实微信登录、专用云环境和真机 E2E 另行验证并记录目标和证据。

`main` 不再自动部署专用演示函数。正式环境只在发布评审确认后部署 `sencheWarehouse`；数据库迁移、CloudRun 和小程序上传必须分别核对目标与回读证据。历史演示流程仅保留在归档文档中。

准备并核验正式提交后，在仓库根目录运行 `npm run upload:function` 上传 `sencheWarehouse`。命令使用 CloudBase CLI 3.10.0，包含本地运行依赖，并关闭在线安装依赖。线上需先路由到已发布的数字版本；这条命令只更新 `$LATEST`，发布新版本和切流单独执行。使用 `npm run upload:function -- --check` 可核对包大小和依赖，无需上传。

## 发布前 CI

推送 `release/1.0.0` 一类的发布分支或 `v1.0.0` 一类的版本标签会触发 `release-gate`。目标为 `main` 的 PR 运行受影响检查，`main` 推送运行依赖感知集成检查。本地切换分支或打标签后，将该 ref 推送到 GitHub 才会触发。

1. 从已同步的 `main` 选定要发布的完整提交 SHA。推送对应的发布分支或版本标签触发检查。
2. 在 GitHub Actions 核对候选提交的 `release-gate` 通过，确认检查对应本次发布所用的同一完整 SHA。也可用 `gh run list --commit "$release_sha"` 查询，其中 `release_sha` 为已选定的完整提交 SHA。
3. `release-gate` 通过后，使用该 SHA 准备发布包，再按现有流程上传或部署。候选提交变化时，推送新候选并重新核对 CI。

微信正式上传的 `beforeUpload` 会用远端发布引用以及同一提交的 `release-gate` 检查核对发布资格。本地演示预览沿用演示清单校验。

发布质量检查对比提交树。发布 PR 使用目标分支的提交，发布分支快进推送使用推送前的提交。基线不可达或并非候选提交的祖先时，使用候选的父提交。根提交使用空树。

## main 合入保护

建议禁止直推，要求至少一名非作者审批，推送新提交后重新审批，并把 `quality` 和 `business-regression` 设为 `main` 的必需状态检查。按 PR 合入清单核对本地验证；发布分支和标签则必须要求 `release-gate` 通过。 [GitHub 分支保护说明](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)


### Release 分支合入

`release/**` 的 PR、分支 push 和版本 tag push 触发 `Release gate / release-gate`。
仓库管理员为 `refs/heads/release/**` 安装 active Ruleset，要求通过 PR 合入、要求
GitHub Actions 的 `release-gate` 检查、要求分支基于最新目标提交，并禁用直接推送和绕过。
先用非正式的 release 候选 PR 验证失败时合入被阻止、通过时允许合入。合入后用
release push 或 tag 检查记录核对发布提交 SHA。规则生效与失败拦截证据记入 VERIFICATION。
