# CDPF-17 Windows 同步记录（2026-11-23）

本文件记录 PR #6 草稿分支把 `main` 合入演示候选时的基线、冲突处理和实际验证结果。
全部操作为离线，不部署、不发布、不改云端权限、不操作旧预览。

## 基线

| 对象 | SHA |
| --- | --- |
| PR #6 草稿分支同步前远端 head（`agent/mika/cdpf-17-demo-review`） | `569930633e7ca995ae9b64b169eb2b22bea53372` |
| 远端 `main` | `c9a0a588be6cd9671fd6fed82b3d0090cfb63567` |
| 共同祖先 | `9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49` |

从 GitHub 远端重新 clone 取得基线，未复用任何前人本地工作树。

## 冲突与处理

`git merge origin/main` 只产生一处冲突：`pages/samples/index.wxml`。

- `main` 侧（`8220416`）对该文件只有排版改动：把 `9e07c1b` 的紧凑写法展开为
  `docs/code-style.md` 要求的多属性换行与两空格缩进，标签、属性、文本逐项相同。
- 演示侧（`5699306`）在该文件改了三处行为：未登录面板改为 `accessDenied` 时显示
  「申请加入 / 查看状态」，样品库搜索行加入「样品快查」入口，工作台把
  「复制微信登记标识」改为「成员身份与手机号」。
- 处理方式：以 `main` 的排版版本为准，在同一位置重新写入演示侧的三处行为，
  绑定和文案与演示分支完全一致。合并后该文件的规范化 token 流与演示分支
  逐字节等价（结构、属性、非空文本全部相同），只差排版空白。

其余文件自动合并：`main` 的质量工具（`tools/`、`.githooks/`、`.github/workflows/quality.yml`、
`docs/code-style.md`）原样进入，演示分支的样品、照片、快查与数据脚本保持不变。

## 质量检查（`main` 的规则）

```
npm --prefix tools ci --ignore-scripts --no-audit --no-fund
npm --prefix tools run check -- --tree HEAD --base origin/main
```

结论：`Quality OK · 7 WXML · 50 JS/TS · 4 存量条目`（退出码 0）。

为使合并后的树真正过检，附带的源码整理都是行为等价的：

- `pages/membership`、`pages/sample-query`、`pages/sample-form`、`pages/sample-detail`
  按 `docs/code-style.md` 重排 WXML（原文件早于该规则）。重排前后用
  `angular-html-parser` 比对结构、属性、非空文本，完全一致。
- 演示测试里的裸 `wx.` 改为 `global.wx.`；`__dirname` 改为等价的
  `path.dirname(module.filename)`（质量检查的 CommonJS 全局清单里没有 `__dirname`，
  本分支不改动 `main` 的规则文件）；删除一个未使用的测试辅助函数。
- 已过检文件从 `tools/quality/baseline.json` 删除条目（`pages/sample-detail`、
  `pages/sample-form`、`tests/pages.test.js`、`tests/legacy-interop.test.js`、
  `tests/e2e/cloud-ui.e2e.js`），未新增条目。

## 业务回归

```
node --test tests/*.test.js tests/e2e/*.test.js
```

Windows（`core.autocrlf=false`，工作树为 LF）结果：**193/194 通过，1 失败**。

唯一失败是 `tests/e2e/cloud-ui.test.js` 的「script rejects a different running page
target…」：该用例把 `#!/usr/bin/env node` 的假 `pgrep`/`swift`/`wechatide` 写进临时
目录并挂到 `PATH`，Windows 无法按 POSIX 脚本方式执行，`calls.jsonl` 因此不存在。
在同一个 Windows 环境用 `main@c9a0a58` 跑同一用例，失败方式与报错完全相同，
属于平台限制而非本候选引入。

补充：`core.autocrlf=true` 的默认 Windows 检出会让
`tests/legacy-interop.test.js` 读到 CRLF 而误报 fixture 哈希不符（提交内 blob 仍是
期望的 LF 摘要 `0f575cfe…`）。用 LF 检出后该项通过，故记录为检出设置差异。

```
npm --prefix tools run test:quality
```

Windows 结果 **2/4 通过**；失败的 2 项都是用例里 `spawnSync('npm', …)` 在 Windows
上找不到可执行文件（`spawnSync npm ENOENT`）。同一环境对 `main@c9a0a58` 重跑得到
相同 2 项失败，属工具用例的平台限制；WXML 解析与归因两项通过。

## 预览构建（离线打包）

```
node scripts/build-demo-release.cjs <候选 SHA> <新目录>
```

构建成功，产物指向已授权的演示目标：`appId wxdbd4937796c689f8`、
`envId cloud1-d1gwqdgc1e2160a77`、云函数 `sencheWarehouseDemo`、
文档 `senche_demo_warehouse/demo-20261123`、图片目录 `senche-demo/20261123/`，
并在 `cloudfunctions/sencheWarehouseDemo/demo-release.json` 与 `config/cloudbase.js`
写入 `sourceSha`。客户端含 `pages/sample-query`，`project.config.json` 名称为
`senche-erp demo 20261123`。

`node scripts/demo/rehearse.cjs` 返回 `ok: true`：固定数据包 `a0e5c70` 的文件集与
逐 blob 摘要核对一致，目标指纹 `a5aa78e2…`，仍为离线模拟写入。

## 仍待补齐

- GitHub Actions 质量工作流需要对本次候选实际跑绿（Linux 才能覆盖上面两项平台限制）。
- 同版云证据：候选 SHA 的客户端与云函数同时上传到专用演示云、项目成员扫码预览、
  真机验收，均未在本轮执行。
- 独立评审留给 CDPF-30（win-kimi），本记录只提供可复现的本地证据。

## 边界

未强推、未合入 `main`、未夹带 #14/#15/#16，未部署、未发布、未修改云端权限，
未操作旧预览 `a0e5c70`。
