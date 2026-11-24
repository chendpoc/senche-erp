# 贡献指南

## 提交与评审

- 从 `main` 开小分支，一个 PR 聚焦一个议题或可独立验证的改动。PR 关联议题，写清问题、范围、验证命令和结果。业务改动与大规模格式清理分开。
- 按需说明数据及接口兼容性、云环境或权限影响、回滚方式、真机或专用测试环境证据。每次修改后在最新 SHA 重跑检查，至少一名非作者完成复审，关闭所有评审阻断。检查器或工作流变更也需要独立复审。
- 最新 `quality` 和 `business-regression` 均通过后，建议由维护者 squash merge。保留 PR 号和议题号，便于从 `main` 定位改动和回滚。回滚通过新的 PR 完成。

## 本地与 CI

使用 `.nvmrc` 中的 Node 版本。安装 nvm 后可运行 `nvm install && nvm use`。业务回归只用 Node 内置测试运行器。

```sh
sh scripts/test-business.sh
```

`business-regression` 使用相同命令，覆盖云函数、页面、兼容性和 E2E 测试工具的离线回归。真实微信登录、专用云环境和真机 E2E 单独验证并记录目标和证据。上线审批与部署另行执行。

质量检查见 [小程序代码规范](docs/code-style.md)。用提交树复核时，`--base` 使用 PR 目标提交的 SHA，CI 的合并树由 Actions checkout 提供。

```sh
npm --prefix tools ci --ignore-scripts
target_sha=$(git rev-parse origin/main)
npm --prefix tools run check -- --tree HEAD --base "$target_sha"
npm --prefix tools run test:quality
```

`quality` 另外运行固定版本 actionlint 校验 workflow。CI 使用只读仓库权限。若任一检查缺失或失败，先补齐运行结果再合入。

## main 合入保护

建议禁止直推，要求至少一名非作者审批，推送新提交后重新审批，并要求最新的 `quality` 和 `business-regression` 检查通过。当前私有仓库的分支保护和分支规则查询均返回 HTTP 403，接口提示当前私有仓库未启用相应功能。现阶段逐项执行 PR 人工合入清单。 [GitHub 分支保护说明](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
