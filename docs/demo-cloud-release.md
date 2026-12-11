# 2026-11-23 专用演示构建与部署交接

正式演示 20:00，内部交付目标 18:30（北京时间）。本页用于生成固定候选、核对授权边界及记录证据。云端执行由 CDPF-22 负责。首次接续可用这里的构建做离线预检；完整演示版本及真机验收由 CDPF-17 按门槛确认。

| 项目 | 授权值 |
| --- | --- |
| AppID | `wx0d1335302a36aa18` |
| 环境 | `combined-pony-d8g6eu28363d20b29` |
| 事件云函数 | `sencheWarehouseDemo`（入口 `index.main`） |
| 发布身份中的集合与文档标识 | `senche_demo_warehouse/demo-20261123` |
| 图片对象目录 | `senche-demo/20261123/` |

不改 `sencheWarehouse`、`senche_warehouse/main`、共享权限或计费配置。桶保持 `PRIVATE`。演示业务数据由函数通过服务端凭据读写独立 PostgreSQL 库，库内保存专用工作区绑定。若资源规则无法保留现有隔离，停止写入并在 CDPF-22 记录证据。

## 在唯一仓库根准备固定版本

根目录的设计参考文件 `样品仓储_小程序UI演示_V1.pdf` 可以保留在本机。构建与上传都排除此文件。验收时在同一根项目依次核对七项发布身份、新建一条带图样品、退出重进预览图片、扫描并回读同一样品 ID。

```sh
pnpm install --frozen-lockfile --ignore-scripts
node --experimental-strip-types scripts/root-release.ts prepare demo "$(git rev-parse HEAD)"
node --experimental-strip-types scripts/root-release.ts verify demo
```

使用仓库指定的 Node.js 24.18.0 与 pnpm 9.15.9。准备只接受干净的当前提交和其完整 SHA。客户端使用根目录的应用源码，编译器将 `config/generated/cloud-release.js` 带入客户端包。专用函数在 `build/demo-functions/sencheWarehouseDemo/`，同一命令写入配套清单、编译物流模块并跑离线冒烟。两个目录均由 Git 忽略。重复准备保留上一份生成函数包。准备和核对命令均在本机执行。

连接专用演示云端时，微信开发者工具导入仓库根。「编译」和「预览」使用 `project.config.json` 的预处理命令，检查提交、工作树和两份清单。仅本地模拟器的编译还可载入下面的显式失效标记，显示未准备状态。工具须启用「自定义处理命令」，其 PATH 须可执行上述 Node.js。使用配套演示的自动化入口或首次打开项目时，先在终端执行 `verify demo`。缺失清单时客户端保持离线，SHA 或目标不同的云端在业务调用前拒绝。旧 `scripts/build-demo-release.cjs` 仅供历史固定提交重建及恢复，现有回退包可继续保留。

查看尚未部署的小程序页面时，可运行 `node --experimental-strip-types scripts/prepare-simulator-preview.ts`，在开发者工具中打开输出的本地模拟目录。副本使用独立项目与样品数据，在「审核演示」样品的「流程进度」中试办。该目录仅供本地验收，演示云端配对及真机预览仍使用仓库根。

在已经授权的环境，从根项目的 `cloudfunctionRoot` 选择唯一的 **`sencheWarehouseDemo`**，确认 Node.js 事件运行时、依赖与手机号 OpenAPI 配置。只为该函数设置 `SENCHE_STORAGE_PREFIX`（同一授权环境经控制面核对的实际默认桶 fileID 前缀，形如 `cloud://<envId>.<bucket>/`，不含对象路径）和 `SENCHE_PHONE_BINDING_SECRET`（专用随机密钥，在云端安全保存；更换会影响已有手机号绑定）。为专用演示函数及专用发布函数配置同一演示数据库的 `DATABASE_URL` 或分项 PostgreSQL 凭据。演示构建从已审文件读取工作区身份和图片目录。运维终端选定独立演示库后，以该库为目标执行 `pnpm db:migrate`，然后预置首位管理员。具体变量和预览命令见[演示库初始化](../scripts/demo/README.md)。不要将密钥、OpenID、手机号、登录凭据或临时签名链接写入证据或提交。

客户端入口从同一个根项目预览。核对 AppID，使用已获预览权限的真实微信账号。首个业务调用前客户端做只读 `checkRelease`，要求原生微信身份并返回公共目标及 SHA。函数使用微信上下文和 [腾讯云内置变量 SCF_FUNCTIONNAME](https://cloud.tencent.com/document/product/583/30228) 核对运行态。云函数 V2 未注入该变量时，仅固定 Demo 包回退到包内核准的函数名；正式函数不回退。任一项缺失或不符时返回 `TARGET` 并停止。管理员 `getTarget` 单独核对实际函数目标和 SHA。

正式线上发布使用 `release/X.Y.Z` 分支或 `vX.Y.Z` 标签触发 GitHub CI。核对同一完整 SHA 的 `quality` 和 `business-regression` 通过。再在已有授权下执行 `prepare production <完整 HEAD SHA>` 和 `verify production`，从根项目上传。微信开发者工具的 `beforeUpload` 会调用 `verify production`。正式配置允许微信 `develop`、`trial` 与 `release` 运行态连接同一统一服务，手机号身份桥接固定使用微信绑定的 `senche-erp-env-d2gpc6fa34f0b10e2`；演示配置仍拒绝 `release`。恢复演示时可重新运行 `prepare demo <完整 HEAD SHA>`。 [贡献指南](../CONTRIBUTING.md)

## main 自动同步专用演示函数

`.github/workflows/demo-function-sync.yml` 在每次推送（包括合入）`main` 时串行执行，也可手动触发。任务先运行业务回归、类型检查、提交树质量检查和工作流语法检查，再以 `GITHUB_SHA` 同时准备客户端与函数清单。只有全部通过后，才用固定版本 CloudBase CLI 执行 `fn code update` 更新 `sencheWarehouseDemo`，随后下载 `$LATEST` 代码并逐项比对 AppID、环境、函数、数据目标、图片目录及完整 SHA。旧云端清单不会被报告为成功。

该任务只更新专用函数代码，不执行 `fn deploy`、配置更新、数据库迁移或正式环境发布，不覆盖函数环境变量、权限、存储规则和 VPC 配置。仓库或 GitHub Environment 需配置 `TENCENTCLOUD_SECRETID`、`TENCENTCLOUD_SECRETKEY`；使用临时凭据时再配置 `TENCENTCLOUD_SESSIONTOKEN`。凭据只出现在部署步骤，子账号需有读取及更新该专用函数代码的权限，不要提交或打印密钥。

合入后等待该 workflow 成功，再在同步后的本地 `main` 运行：

```sh
node --experimental-strip-types scripts/root-release.ts prepare demo "$(git rev-parse HEAD)"
node --experimental-strip-types scripts/root-release.ts verify demo
```

已有授权的本机也可用 `node --experimental-strip-types scripts/demo-function-sync.ts "$(git rev-parse HEAD)"` 手动恢复同步；它要求先用当前完整 SHA 完成 `prepare demo`，并从环境读取 CLI 凭据。CI 不能更新已载入旧包的开发者工具或手机，仍需重新 prepare、编译或预览，并在真实微信入口核对 `checkRelease`。

新建规格的候选核对签名需要私密密钥。专用函数优先使用已有专用 `SENCHE_WAREHOUSE_SIGNING_KEY`，没有时从 `SENCHE_PHONE_BINDING_SECRET` 派生用途独立的签名密钥。密钥均缺失时暂停新规格建档。复验应覆盖「新建规格」及「选用已有规格」两条路径；更新部署前先处理未核实的原编号，不从新客户端自动向旧函数重发。

调用失败时，当前进程的开发者工具 console 仅记录第一条 `senche.cloud.firstFailure`。其中有时间、动作、函数、环境、SHA、分类、可识别错误码及可识别请求 ID；错误文本只保留安全分类，不记录 SDK 原文、表单或凭据。重新打开调试入口可单独重试留证。失败后用页面的原编号核实/重试，确认仅落一条寄样并且退出重进可查回。

## 演示照片直传

现有 `PRIVATE` 是仅创建者和管理员可读写的桶级预设。它不能按当前成员限定可新建对象的目录。直传默认关闭，客户端继续走原图片通道。启用需要先在演示存储只读核对实际规则，并确认以下权限边界。 [CloudBase 存储安全规则](https://docs.cloudbase.net/storage/security-rules)

- 仅获准的微信测试账号可写 `senche-demo/20261123/incoming/<该账号 SHA-256>/` 下的暂存对象。以实际 `auth.openid` 和与之匹配的路径约束写入。验证两账号不能互写对方暂存目录，且非成员无法上传。账号与路径映射仅在授权控制台维护。
- 暂存对象不公开读取。归档区以及已有样品图片继续由云函数控制，普通客户端不能创建、覆盖或删除归档对象。旧图继续经已有样品访问校验和临时链接读取。目标桶无法在保留共享目录权限的同时满足这些边界时，使用独立演示存储目标或继续原通道。
- 权限核对通过后，才在**专用演示函数**设置 `SENCHE_DEMO_DIRECT_UPLOAD=1`。同 SHA 客户端从 `checkRelease` 拿到 `directPhotoUpload: true` 才切换。保留签名密钥，部署前先处理旧版待核实的原请求。撤掉开关并重开入口后，已归档的图片与使用同一密钥签发的待核实原号仍可查回。
- 云函数发放有效期 15 分钟的暂存路径。小程序用 `wx.cloud.uploadFile` 上传文件，云函数校验账号、环境、样品（编辑时）和原请求号，按实际字节和图片类型检查后归档。JPG/PNG 原文件上限 5,000,000 字节。样品记录使用服务端归档后的 fileID。暂存路径可单独按存储生命周期清理，保留期限须覆盖在途上传。

同版真机验证选择接近 5 MB 的标签照并保存，放大读清标签，退出重进后由有权账号打开同一条带图记录。模拟上传失败后沿原号重试，再模拟保存回包丢失并核对原号，确认只落一条记录。留存脱敏的 SHA、权限结论、结果和错误码即可。

## 干跑、验收与停止条件

1. 部署前复核授权五项、专用规则、实际桶及函数源码摘要。核对已批准的专用数据库目标、迁移记录及库内工作区绑定，只留脱敏目标和版本证据。部署后，在真实微信入口核对 `checkRelease` 和管理员 `getTarget` 返回完整目标。先留取一条管理员小范围读写和重进读回证据。若实际身份、配置或 SDK 运行信息缺失，停在写前并报错。
2. 在固定源码树运行 `node scripts/demo/cli.cjs plan` 和 `selftest` 校验离线场景夹具，在一次性 PostgreSQL 测试库运行 `pnpm test:postgres` 校验数据库路径。在已授权的专用云端分别用真实管理员和业务成员验证准入、建档及退出重进后的读回。采购 A/B 使用已授权的真实账号，停用场景在隔离验收中停用获准账号并复验。
3. 真机上传实拍，确认 fileID 在专用目录，保存并退出重进，确认记录和图片仍可预览；角色有权时走函数获取临时链接，非成员不得读取仓库，未获授权的客户端不得借目录规则直接访问。记录路径与结果，不保存签名。复核实际工作区绑定与操作审计记录。E2E 门禁以已准备的仓库根为 `SENCHE_E2E_PROJECT`，显式提供同一个 `SENCHE_E2E_SOURCE_SHA` 及已有各项目标白名单配置。
4. 仅当版本、目标、数据及身份齐备时启动 CDPF-20。部署、目录或账号任一步失败时停在专用资源，保留脱敏记录和原始版本；不能用本地结果补写成通过。

## Git 移动 HEAD 时使本机发布清单失效

已观察到根目录已快进、开发者工具加载了新版页面，仍携带旧 SHA 并能通过旧 FaaS 的目标核验。本项以本机当前工作树 HEAD 为依据：切换、快进、提交及改写提交后，只要已准备客户端清单仍指向别的提交，就原子地将其标记为未准备。微信随后重新编译或重启加载该模块时沿用现有禁止业务调用的逻辑。下一次同提交 prepare/verify 成功后再进入业务。云函数产物和仓库业务数据不参与此操作。

在仓库根执行 `npm --prefix tools run hooks:install`。安装会核对当前工作树已有清单并报告旧 SHA。Git 后续通过 post-checkout、post-merge、post-commit、post-rewrite 核对触发动作的工作树。清单缺失、已经失效或 SHA 相同时不写文件也不刷新。清单变化时，hook 请求 `wechatide -c Codex simulator_refresh --project <工作树>`。默认安装的脚本保存在 Git 公共目录，切回尚无脚本的旧提交时也可使清单失效。自定义 hook 接入见 [小程序代码规范与提交检查](code-style.md)。

预览、上传和独立 `verify` 均要求对应的完整有效清单。模拟器的 `verify-simulator demo` 接受明确写出的失效标记，允许编译当前工作树并显示离线页面。模拟器使用有效清单连接演示云端时同样要求干净的提交树。准备与失效操作共享本地短时写锁，以保证并发发布后仍保留新 HEAD 的准备结果。若进程意外退出并留下 `build/.root-client-publish-lock` 或 `build/.root-release-lock`，先确认本工作树的构建和 Git 保护进程已退出，再移除残留空锁目录并重新准备核验。

未安装 hooks、禁用 hooks 或直接重写引用（如 `git reset`）不会触发相应事件。已经载入旧包的模拟器、真机或预览也无法被 Git 远程撤销。独立 CLI 可能未安装、未连接，或正在运行不支持失效编译的早期提交。此时先退出旧会话，按当前 HEAD 重新 prepare / verify 并重开根项目，回读云端目标及 SHA 后再操作。刷新命令收到回执仅表示已收到请求，需在重启后的实际客户端核验版本。
