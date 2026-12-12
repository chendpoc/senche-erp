# 1.0.10 验证与发布记录

基线：`c10a2d7816b0617451527de993e5e63ed7897388`（2026-12-12 的 `main`）。目标环境：国内站、上海、`combined-pony-d8g6eu28363d20b29`，仓库绑定 `65bfcd63b4754c74`。CloudBase 环境为 PostgreSQL 模式，现有函数运行时 `Nodejs24.11`，仓库测试运行时 `24.18.0` / pnpm `9.15.9`。

## 部署与依赖图

- 微信小程序 → `wx.cloud.callFunction` → `sencheWarehouse` → 共享 PG / 原生存储。
- Web 浏览器 → NestJS REST（CloudRun `senche-warehouse-preview`）→ 同一 PG / 原生存储。
- 两端源码依赖：`@senche/constants`、`@senche/types`、`@senche/utils`、`@senche/request`、`@senche/database`。Nest 不再依赖云函数入口包。
- `authBridge`、跨服务签名断言、小程序 Access/Refresh、手机号 OpenAPI、HTTP 备用业务通道和旧预览服务已从运行路径删除。现存云端函数是否已删除属于部署清理，必须另行核对，不能以源码删除代替。

### 正式云目标和发布版本

- 正式 AppID、环境 ID 和函数名来自 `productionTarget`。从一个干净提交、使用同一个显式工作区依次运行 `pnpm build:function` 和 `node scripts/root-release.ts prepare production <完整 SHA>`。正式 `verify` 比较本地小程序与函数包清单，并沿用既有同提交 CI 检查。仅本地编译仍可独立验证。
- 正式部署继续由发布脚本核验目标。云函数构建时写入 Git 提交 SHA，启动日志记录 `sourceSha` 便于排障。小程序直接发起业务请求。服务端继续核对微信身份、已知的环境、工作区和业务权限。
- 正式候选 `37bb47b25f3df4377384ee6bc97b629c21aebd2c` 已通过精确提交的发布检查并部署。CloudRun 构建 `2618400771` 的修订 `032` 与 `sencheWarehouse` 发布版本 `4` 各承接 100% 流量。公网 liveness、PG readiness、`/mini/` 和 JS/CSS 资源均返回 200。57 条线上迁移校验和与该候选逐条匹配。 [发布检查](https://github.com/chendpoc/senche-erp/actions/runs/48961003595) · [线上证据](https://github.com/chendpoc/senche-erp/issues/131#issuecomment-7649732247)
- 同提交的微信开发者工具实际调用 `joinStatus`，参数只有 `action` 和 `args`，返回无会话时预期的 `401 INVITE_REQUIRED`。CloudBase 启动日志在该请求 `1797070269000-0.5423798662671367` 记下了正确的 `sourceSha`。SDK 4.2.0 在真实目标调用只读 PG readiness RPC 返回 200。iPhone 已有同提交预览码，仍待真机邀请码核销、文件和同一样品的 Web 回读。 [原生微信请求](https://github.com/chendpoc/senche-erp/issues/124#issuecomment-7649732329) · [PG SDK 证据](https://github.com/chendpoc/senche-erp/issues/124#issuecomment-7649677279)
- 维护者已在微信公众平台配置 `combined-pony` 相关合法域名。真机验收开启合法域名校验，核对照片预览与 Excel 回执实际使用的临时链接域名，并测试 `wx.cloud.uploadFile`。参考 [CloudBase 微信小程序合法域名说明](https://docs.cloudbase.net/api-reference/webv3/quick-start/wechat-miniprogram#合法域名)。
- `6bfc7a4` 已在 `combined-pony` 应用 16 条迁移，回读确认全部 57 条校验和与发布提交一致。停写通过 CloudBase OPA 对微信函数调用和数据库网关实施，真实请求分别被拒绝。迁移后恢复原策略，CloudRun `030` 的 `/mini/`、静态资源和数据库 readiness 均返回 200。云函数同 SHA 已回读并发布 `3`，真机前的微信 SDK 握手因部署目标校验返回 `403`。维护者确认部署版本仅用于排障，改用冷启动日志，并以真实微信业务调用验证新版。 [CloudBase V2 环境变量](https://docs.cloudbase.net/cloud-function/v2/env-vars)
- 微信开发者工具复现首屏空白。`config/cloudbase.js` 加载 JSON 时，微信运行时尝试解析 `config/target-contract.json.js`，中断 `app.js`。目标契约改为由 `productionTarget` 生成的 CommonJS 模块，发布和迁移继续校验同一份生成结果。运行 `npm run build:mini-packages` 后重新编译，模拟器已渲染仓库准入页面，控制台未再出现该模块错误。真实云端业务调用和真机验收待新版发布。

## 能力支持矩阵

| 场景 | 预期 | 实际证据 | 状态 |
| --- | --- | --- | --- |
| 目标环境 | PG 模式、上海、国内站 | `queryEnv(info)`：`RuntimeBackends.postgresql=true`，状态 `NORMAL` | 通过 |
| 云函数运行时 | 事件函数可用 | `queryFunctions(listFunctions)`：`sencheWarehouse`、`authBridge` 均为 `Nodejs24.11` | 通过（现状读取） |
| 可信 APPID/OPENID | 只接受 `cloud.getWXContext()`，拒绝伪造上下文 | 正式 AppID 在开发者工具发出原生调用，线上 `joinStatus` 返回 `INVITE_REQUIRED`；伪造与无上下文用例已回归 | 部分验证（真机身份和绑定待测） |
| 真机调用与伪造上下文 | 真机可信身份，伪造无效 | 需要微信真机/体验版执行 | 未验证 |
| PG schema 与权限 | 单一 `senche` schema、迁移校验和、service_role 限定 RPC | `combined-pony` 已应用升级，回读 57 条校验和与正式提交一致；Web readiness 返回 200 | 通过（真实环境） |
| PG 事务/连接池/原子 RPC | 并发核销仅一方成功，事务失败回滚 | 本地 PostgreSQL 16：`postgres-invitation`、`postgres-cross-client-loop`、Nest HTTP direct/shared RPC | 通过 |
| 官方 PG 普通查询、过滤、分页 | 官方 SDK/网关与复杂 SQL 各就其位 | 目标环境 `public` 无表或视图。Node SDK 4.2.0 通过授权调用只读 readiness RPC 返回 200，无凭据调用返回 401 | 部分验证（普通查询、用户权限过滤和分页待测） |
| 一次性邀请 | 高熵、摘要、限期、单次原子核销、限速、撤销、冲突拒绝 | `031_native_invitations.sql` 与 3 组 PG 用例 | 通过 |
| 停用/解绑/撤权 | 下一次请求失效 | direct/shared RPC、Nest HTTP、mini 请求回归 | 通过 |
| Web Auth | 管理员建号、禁止公开注册、撤权 | Chrome 在正式入口实际渲染账号密码登录和小程序授权码入口。公网未登录调用 `/api/auth/me` 和 `/api/samples` 均返回 `401 SESSION_REVOKED`，不含业务数据。[线上 Web 核验](https://github.com/chendpoc/senche-erp/issues/127#issuecomment-7650011316) | 部分验证（已登录后的业务权限与撤权待测） |
| Web logout 边界 | 过期 access 可退出，refresh/logout 不可恢复 | direct/shared 均按用户会话代次撤销；refresh-only 与竞态 PG 用例验证替换 token 也不能存活 | 通过 |
| 原生文件资产 | 双端同一 `cloud://` 资产、pending/ready/failed、归属与对象范围校验 | `032_native_storage.sql` 记录样品关联，attachment trigger 禁止跨样品重挂；Nest SDK 替身与 PG 越权/撤权用例 | 通过（实现与离线回归） |
| 真机原生存储 | 原生上传下载、直接 SDK 不可绕过、临时 URL 撤权窗口 | 目标 `storage.objects` 开启 RLS，已部署照片和 Excel 的两条 `authenticated INSERT` 策略。以 `anon` 与 `authenticated` 分别执行只读 `EXPLAIN SELECT 1`，均返回 `One-Time Filter: false` | 部分验证（真机上传、跨端读取与撤权待测） |
| Excel | 双端同列序、服务端生成、原生回执文件 | 共享 `excel-ledger.ts`、Excel/PG 回归 | 通过 |
| 稳定 operationId | 连点一次、未知结果同键、参数变化新键 | `client-request.test.ts` 与服务端唯一约束/幂等回归 | 通过 |
| 日常/集成/Release 门禁 | 受影响检查、main 依赖检查、release 全量 | `test-affected.ts`、`test-release.ts`、`release.yml` | 通过（配置与本地复现） |
| 发布分支保护 | 失败不可合入 | `release/**` 规则已拦截失败的 #150。#160 通过必需的 `release-gate` 后合入，发布提交的 push CI 通过 | 通过 |
| 真实生产验收 | 部署 SHA、迁移、Readiness、真机与 Web 全流程、回滚证据 | `37bb47b` 的 CloudRun `032` 与云函数 `4` 已部署，57 条迁移一致，公网 readiness 正常 | 部分验证（真机、登录后 Web 业务和回滚待验收） |

## 可复现命令

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test:business
SENCHE_WORKSPACE_ID=65bfcd63b4754c74 PG_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/postgres pnpm --filter @senche/server test
SENCHE_WORKSPACE_ID=65bfcd63b4754c74 \
PG_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/postgres \
PG_SHARED_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/senche_shared_test \
pnpm test:postgres
pnpm build:web
pnpm build:server
pnpm build:function
pnpm test:quality
```

完整发布门禁需要两个开发测试数据库：

```bash
SENCHE_WORKSPACE_ID=65bfcd63b4754c74 \
PG_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/postgres \
PG_SHARED_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/senche_shared_test \
node scripts/test-release.ts
```

## 安全与回滚

- 代码回滚后数据库仍处于新版本。共享迁移 `119_upload_attempts.sql`（直连 PG 对应 `035_upload_attempts.sql`）要求附件分配请求携带内容摘要。当前分支基线的 Nest 发送的旧格式在升级后会返回 `INVALID_ARGUMENT`，单独回退旧镜像会使新附件上传失败。隔离直连 PostgreSQL 回归已复现拒绝，并确认未创建资产记录。需要保留上传能力时，使用保留新附件契约的修复镜像。发布前仍须在隔离环境演练运行时回退并验证已绑定身份、撤销邀请及现有附件。数据库修订由维护者评审。
- Web 单独回退候选是 CloudRun `030`（`6bfc7a4`）。它在 57 条迁移应用后通过公网 PG readiness。与 `032`（`37bb47b`）相比，Web、Nest、共享包、Dockerfile、锁文件和迁移均无差异。演练前先在云托管确认 `030` 仍可选择并记录当前流量；在获准的演练窗口，只切 Web 流量至 `030`，验证 readiness、登录、样品和已有附件读取，再恢复 `032` 并重验。当前仅核对了源码和历史记录，尚未执行切流。[发布 Issue](https://github.com/chendpoc/senche-erp/issues/131#issuecomment-7655726990)
- 小程序侧当前可用的已验证云函数版本为 `4`。版本 `3` 曾对真实微信调用返回 `403 TARGET`，不得作为已验证的回退目标。如只是把流量从故障候选恢复到 `4`，先确认 `4` 仍存在，再恢复其流量并核对原生请求和对应启动日志。如果 `4` 本身有故障，从 `37bb47b` 修复后走同提交发布检查、上传和发布新的不可变版本。这两条运行时恢复路径都沿用已迁移的 PostgreSQL。
- `sys_user_invite` 只保存邀请摘要。若创建邀请的请求结果未知，管理员应先检查记录并撤销未使用邀请，再创建新邀请；通用幂等结果不保存邀请明文。
- `biz_material_upload` 的 pending/failed 记录不可被业务引用。Nest 收到 pending → failed 回执后才清理孤立云对象；待清理对象按 `staging_key` 对账。已有样品上传必须具有该样品的更新权限，完成、重放和读取均复查对象范围；关联后的资产不能重挂到其他样品。
- 邀请核销生成的身份行在 legacy snapshot 写入时保留原主键，避免同一 APPID+OPENID 被重复投影；该路径由 direct-PG 原生建档回归覆盖。
- 部署必须依次记录：提交 SHA、迁移校验和、函数包 SHA、CloudRun 修订、真机体验版、Web 验收和回滚修订。生产验收前不得标记版本发布完成。

## 中期 Review 整改计划

以 `feat/1.0.11/kimi-change-01` 的 `a329b7d` 为审查起点。GitHub #132、#134–#142 及本目录八阶段 PRD 为验收来源。保留现有双运行时、共享 PostgreSQL 与 CloudBase 原生能力。

| 顺序 | 内容 | 首要验收证据 |
| --- | --- | --- |
| #134 | 恢复已发布 SQL 字节，将文件状态校验移至增量迁移 | 主线数据库升级、历史校验和不变、空库、重复执行、RPC 与 readiness |
| #135 | 核验身份绑定并发风险，约束绑定和撤销顺序 | direct PG 和 shared RPC 的并发回归 |
| #140 | 整理 Docker COPY 和部署入口 | 实际镜像构建、容器静态资源、存活和隔离库 readiness |
| #137 → #138 → #136 → #139 | 处理上传未知结果、内容幂等、二进制上传、客户端键生命周期 | 故障注入、并发、边界、权限和身份切换 |
| #141 → #142 | Release 合入门禁、增量 CI 去重 | 保护策略、候选 SHA、变更矩阵和实际运行记录 |
| #124–#131 | 追踪八阶段剩余需求 | 隔离 CloudBase、双运行时独立验证、Web 与微信真机、部署 SHA 及回滚 |

优先在可丢弃的数据库和本地镜像验证。正式数据库的迁移记录保持由原发布流程管理。各 Issue 保持开放直至对应验收有实证。

### #134 · 已确认缺陷，隔离数据库回归通过

- 用 `main@c10a2d7` 的已发布 SQL 初始化 PostgreSQL 16，保留迁移记录。修改前 direct PG 与 shared wrapper 均报 `Applied migration changed: 020_master.sql`。
- 恢复 020、021、022、024、026、028 六份 SQL 的原始字节。新增 `033_ready_upload_references.sql`，在 032 建立状态列后替换五个实际生效的函数。早期 022 的入库函数已由 028 替代。shared 发布迁移先应用 base SQL，readiness 自动校验 033 的校验和。
- 验证：设置隔离 PostgreSQL 16 的 `PG_TEST_URL`、`PG_SHARED_TEST_URL` 和 `SENCHE_WORKSPACE_ID` 后运行 `node --test tests/postgres-review-upgrade.test.ts`，3 项通过。覆盖 main、目标环境记录对应的迁移基线、旧记录 checksum 及 applied_at 保持、重复执行、direct 空库和 shared readiness RPC。
- 整改时从目标 CloudBase 只读查到 41 个已应用迁移，包括六个历史文件，校验和全部匹配。按此基线在隔离 PG 16 重放升级和 readiness 已通过。随后目标环境已升级，正式候选 `37bb47b` 回读的 57 条校验和均一致。

### #135 · 已确认所有权约束依赖现有限流锁，未观察到并发覆盖

- 031／116 在身份不存在时无法提前锁住身份行，同身份请求目前受限流行锁串行化。全局 `(provider,openid)` 唯一约束和活跃用户单一微信身份索引继续生效。
- 034／118 将业务锁顺序改为 ERP 用户 → 邀请 → 身份，通过条件写入和数据库触发器保护已绑定身份。解除绑定或停用时撤销未使用邀请；停用保留已绑定身份，恢复后旧邀请仍无效。
- `node --test tests/postgres-invitation.test.ts` 在隔离库通过五项，覆盖同码核销、同身份两用户、同用户两身份、解绑竞态、停用后旧邀请失效，以及 direct PG 和 shared RPC 路径。shared HTTP 网关在此处由本地 PG RPC 模拟。

### #140 · 已确认构建缺陷，本地容器验收通过

- 修复前根 Dockerfile 报缺失 `authBridge/package.json`，应用 Dockerfile 报缺失 `tools/COPY`。修复后两份 Dockerfile 内容一致，以仓库根目录为 build context。
- 两份 Dockerfile 均构建成功。容器连接隔离 PG 时，`/api/health/live`、`/api/health/ready`、`/mini/index.html` 和管理 JS 资源均返回 200。
- Release CI 增加 Dockerfile 一致性检查和实际构建。CloudBase CLI 重新授权后读取到线上修订 `senche-warehouse-preview-005`，状态 normal，构建配置为根 `Dockerfile` 和 `BuildDir=.`。现网修订的 `/api/health/live` 和 `/api/health/ready` 复测均返回 HTTP 200 与 JSON `status=ok`。

### #137 · 已确认异常处理缺陷，隔离故障注入通过

- 原实现会在任何 complete 异常后先删云对象。现以同一资产尝试 ID 重放 complete，结果仍未知时保留对象。只有收到 pending → failed 的 abort 回执后才清理，ready 资产不能被 abort。
- Nest HTTP 的 direct PG 和 shared RPC 用例均通过。覆盖提交后响应丢失一次、提交后重试回执仍不可用、明确失败后的安全清理和同一请求恢复。待对账对象保留 staging_key。

### #138 · 已确认幂等缺陷，隔离并发回归通过

- 035／119 与上传入口在分配前校验字节，服务端 SHA-256 纳入幂等指纹，分配重放读取真实资产状态。同键只有一个活跃尝试拿到上传路径，ready 返回同一 fileID。两分钟未完成的尝试重新分配独立路径，旧路径保持可对账。
- Nest HTTP 双路径及 `postgres-native-storage.test.ts` 覆盖同等体积不同内容冲突、同键并发、已完成重放、失败／超时恢复及过期路径禁止完成。云存储使用测试替身。

### #136 · 传输优化，隔离 HTTP 验收通过

- CloudBase Web SDK／Storage API 的按对象上传能力依赖 CloudBase 身份或受控授权。当前 Web 的 ERP Cookie 身份与 Bucket 授权映射仍待真实验证。本轮通过 Nest raw body 传输字节，继续使用官方 Node SDK 和 ERP 权限检查。
- Nest HTTP 双路径覆盖 10 MiB 边界、文件类型和内容不符、未授权、未知提交和失败恢复。Web 附件已去掉 Base64，Excel 预览仍沿用既有契约。
- 参考 [CloudBase SDK 管理文件](https://docs.cloudbase.net/storage/sdk) 和 [Nest raw body](https://docs.nestjs.com/faq/raw-body)。

### #139 · 已确认缓存生命周期缺口，客户端回归通过

- Web 以摘要作为键，认证路径直发。小程序的认证和含密码的用户创建不进入重试缓存。只保留未知结果的隐式请求键，最多 100 条、30 分钟，明确失败、成功和主动取消不保留。退出或切换会话清理及隔离挂起请求。
- `node --test tests/client-request.test.ts tests/web-request.test.ts` 覆盖连点合并、未知结果同键、明确失败新键、取消及会话变更。仍需浏览器和真机端到端验收。

### #141 · 发布门禁通过

- release PR、分支推送及版本 tag 均触发 Release gate。PG runner 初始化测试库和角色，并执行镜像构建、全量回归和迁移检查。
- 全量回归发现旧快照夹具仍用自定义 schema，现改为在可丢弃库内运行真实迁移。修复构建前 TypeScript 入口与仓库质量检查发现的存量问题。
- GitHub 已启用只匹配 `release/**` 的规则集，合并需通过 `release-gate`。临时发布分支的探针 PR 因两个 Dockerfile 不一致被拦截。[规则集](https://github.com/chendpoc/senche-erp/rules/29354471) · [失败拦截证据](https://github.com/chendpoc/senche-erp/pull/150#issuecomment-7648354754)
- `29e2ea5` 的 Docker 构建通过。全量回归先运行 Nest HTTP 测试，随后才构建 Web，导致干净 runner 的 `/mini/` 在两种 PostgreSQL 接入方式下均返回 404。#151 将 `build:release` 提前到 `test:server` 前。[首次发布检查](https://github.com/chendpoc/senche-erp/actions/runs/48952742161) · [修复 PR](https://github.com/chendpoc/senche-erp/pull/151)
- `node scripts/test-release.ts` 在隔离 PostgreSQL 上通过。本地运行通过 434 项业务、24 项 Nest、49 项 PostgreSQL、22 项质量测试，跳过 1 项未配置 Redis 的可选测试。受保护的 #152 检查成功后合入。正式分支 `push` 的 `release-gate` 对提交 `e281e9c6ffa7a2c676e42b0f3f713a66609c8b02` 独立通过。[受保护 PR](https://github.com/chendpoc/senche-erp/pull/152) · [正式发布检查](https://github.com/chendpoc/senche-erp/actions/runs/48954114964)
- 正式提交已通过 `root-release.ts verify production`，微信开发者工具已生成同一提交的预览码。CloudRun `028` 从该提交的完整仓库构建，实例就绪，流量为 0%。数据库当时确认有 41 条历史迁移且校验和一致，候选还需应用 16 条。云端切换和 Web／iPhone 业务验收继续在 #131 记录。[CloudBase 证据](https://github.com/chendpoc/senche-erp/issues/131#issuecomment-7648661764)

### #142 · 已确认重复执行，命令计划回归通过

- Business 负责业务及 Nest 测试，Quality 负责类型、构建和工具检查。Nest 测试自带编译。两者不重复执行同一套件。分支完整 checkout，缺失或不可达基线时按全量文件计划。
- `node --test tests/affected-ci.test.ts tests/repository-ci.test.ts` 覆盖文档、单端、共享包、测试、根依赖、无效 SHA 与首次推送的计划。
- PR #143 首次 GitHub Business 检查发现目标契约测试依赖被 Git 忽略的 `apps/miniprogram/config.json`，干净的 CI 检出没有这个文件。测试改用受版本控制的生成契约、根项目配置和 CloudBase 配置。PostgreSQL 集成用例由 Release 全量门禁运行。

## 八阶段后续验收

| 阶段 | 当前证据 | 剩余验收 |
| --- | --- | --- |
| 00 #124 | 目标 CloudBase 已通过真实微信开发者工具原生调用及授权 SDK 只读 RPC，并核对 PG 角色与存储 RLS | 普通查询、过滤和分页，iPhone 准入、用户级数据范围及 Bucket 撤权 |
| 01 #125 | 目标 CloudBase 已完成升级，回读核对全部 57 条迁移，正式 CloudRun 的 PG readiness 返回 200 | 真机与 Web 同记录回读 |
| 02 #126 | 邀请并发和撤权回归通过 | 小程序真机邀请准入、双端角色一致性及撤权 |
| 03 #127 | 过期凭据退出及并发 refresh/logout 的隔离测试通过，旧 `authBridge` 仍有系统请求记录 | 查明旧入口调用来源及确认下线窗口，完成真机验证 |
| 04 #128 | 本地 Nest 与隔离 PG 可独立启动，共享 RPC 在本地验证 | 隔离环境分开停止一个运行时，验证另一个运行时业务与审计 |
| 05 #129 | 正式函数走共享 PG 照片归档；目标 PG 已核对两条暂存写入策略和客户端读权限 | 真机验证上传、越权、撤权窗口、临时 URL 和双端同资产 |
| 06 #130 | 双端请求生命周期、跨端入库同键确认及结果查询回归 | 隔离 CloudBase 上的客户端端到端提交、失败恢复与结果查询 |
| 07 #131 | 已验证受保护发布分支的失败拦截和同 SHA 全量门禁，同提交的 CloudRun `032` 和云函数 `4` 已生效 | Web/微信真机业务闭环和回滚演练 |

### 继续真实验收所需条件

- `tcb env list` 在当前账号的上海地域返回两个环境。`combined-pony-d8g6eu28363d20b29` 是唯一发布目标。历史桥接环境 `senche-erp-env-d2gpc6fa34f0b10e2` 的环境明细未列出 PostgreSQL，函数列表只有 Nodejs18.15 的旧 `authBridge`。已运行销毁预览，用户选择暂时保留旧环境。此次未销毁任何资源。见 [历史架构记录](../../specs/cloudbase-run-unified-backend-plan.md)。
- 用户确认新 Web 入口直接使用 `combined-pony` 的 CloudRun 地址。候选修改共享管理链接及其小程序副本，保留历史 Worker 的配置供现有线上入口使用。页面、静态资源和 Nest API 在 CloudRun 同源。发布时验证 `SENCHE_PUBLIC_ORIGIN` 与 CloudRun origin 一致，并在真机从新的管理链接验证登录码流程。此前只读检查确认 `senche.space/mini*` 的已部署 Worker 仍引用历史 `cloud1-d1gwqdgc1e2160a77`，CloudRun 的 `/mini` 已返回当前 Web 管理页。此次未修改 Cloudflare。
- 维护者已确认使用 `combined-pony` 的现有工作区 `65bfcd63b4754c74` 和自己的 iPhone。2026-12-13 已检测到配对的 iPhone 15 Plus。仍需维护者在 iPhone 微信扫描同提交预览码，并用已有 Web 管理员会话为测试成员签发一次性邀请。扫码、邀请核销、撤权、样品、入库、Excel、审计、文件和回退的实际结果仍待记录。
- 代码整改通过目标为 `main` 的 PR 交付。`release/1.0.10` 的有效规则已阻止失败 PR，正式门禁通过后的完整提交 SHA 已用于生成小程序和云端候选。

### Stage 00/05 目标环境只读复核

- `git ls-remote --heads origin refs/heads/main` 返回基线 `c10a2d7`。CloudBase CLI 只读核对 CloudRun、迁移及存储元数据。
- `tcb db execute` 使用管理入口默认角色查询 `information_schema.tables`、`has_schema_privilege` 和 `has_function_privilege`。目标环境 `public` 有 0 张表或视图，`senche` 有 49 张表。数据库角色 `anon`、`authenticated` 均无业务 schema 的 `USAGE` 和 readiness RPC 的 `EXECUTE`，`service_role` 有该 RPC 的 `EXECUTE`。显式指定 `--role postgres` 时，管理入口映射出的角色不存在。改用默认角色后查询成功。
- 未配置应用凭据时，用 Node SDK 4.2.0 执行 `app.rdb().rpc('senche_stage_one_ready_v1', { workspace, required: [] }, { get: true })`，目标网关返回 HTTP 401 和 `INVALID_CREDENTIALS`，无数据。正常查询、排序分页及角色可见范围仍须使用隔离环境和测试身份。现网业务表保留在私有 schema。参考 [CloudBase PostgreSQL 连接方式](https://docs.cloudbase.net/database/postgresql/connecting-to-postgresql)、[公开 schema 约束](https://docs.cloudbase.net/http-api/pgdb/postgresql-restful-api) 和 [RPC 调用](https://docs.cloudbase.net/en/api-reference/webv3-pg/postgresql/rpc)。
- 目标 PG 启用了 `storage.objects` 的 RLS，并在迁移后新增照片和 Excel 的两条 `authenticated INSERT` 策略。分别以 `anon` 和 `authenticated` 在只读事务中执行 `EXPLAIN (COSTS OFF) SELECT 1 FROM storage.objects`，均返回 `One-Time Filter: false`。此检查只执行了计划。微信 SDK 上传下载、停用账号和临时 URL 仍须通过测试对象验收。

### Stage 04 跨端契约核对

| 流程 | 小程序生产入口 | Web 生产入口 | 共享证据及待验收项 |
| --- | --- | --- | --- |
| 样品提报与更新 | `samples.create`、`samples.update`，另有原生建档动作 | `POST /api/samples`、`PATCH /api/samples/:id` | `stage_material_v1`、样品范围与审计；`postgres-cross-client-loop` 验证小程序写入后 Web 可见及撤权 |
| 收样与入库 | `inbound.receipts`、`inbound.confirm`、`inbound.claim` | `/api/inbound/receipts`、`/confirm`、`/claim` | `stage_inbound_v1`、入库 HTTP 回归及同一批次跨端确认的隔离 PostgreSQL 回归；真实环境验收待完成 |
| 分类、货位、供应商 | 分类及货位查询和维护，供应商查找 | `/api/master/{categories,shelves,suppliers}` | `stage_master_v1` 按客户端角色和数据范围校验；管理权限与供应商跨端读取待实测 |
| 扫码与审计 | `qrcode.resolve` | `/api/qrcode/resolve`、`/api/audit` | 隔离 PostgreSQL 上同一样品二维码返回相同数据。Web 可见唯一入库确认审计，`audit:log:view` 按现有契约仅授予 Web，Mini 的审计请求返回 `FORBIDDEN`。退出 Web 或解绑微信后扫码被拒绝。真机扫码待验收 |
| Excel 台账 | `excel.ledgerWorkbook` | `GET /api/excel/ledger` | 共用 `excel.ledger` 查询和 `buildLedgerWorkbook`，固定列序由本地回归验证 |
| Excel 导入预览与提交 | 已从 #143 拆出，待微信原生文件链路验证 | `POST /api/excel/preview`、`POST /api/excel/commit` | Web 使用现有签名模板与 PG 提交逻辑，模板上下文通过只读调用获取 |

真实隔离环境还需分别停止其中一个运行时，验证另一个可独立执行上述核心链路，并用同一测试身份对照权限、状态和审计。

`tests/postgres-cross-client-loop.test.ts` 在隔离 PostgreSQL 验证同一批次小程序登记、Web 共享 RPC 确认、小程序读取已确认批次。同一 ERP 账号可在小程序查询 Web 确认的操作结果；买手确认被拒绝，Web 同键重试返回原结果，新键提交旧版本返回 409。两件库存与一条确认审计记录验证了提交只生效一次。定向回归和工作树质量检查通过；RPC 的传输使用本地夹具。

通过 `tcb fn list` 确认 `sencheWarehouse` 与旧 `authBridge` 仍处于 Active，运行时均为 Nodejs24.11。通过 `tcb env login get` 确认用户名登录启用，匿名、邮件和手机号登录关闭。现网用户创建、公开注册、停用、凭据撤销与真机身份仍需单独行为验收。本轮目标环境仅作只读检查。

### Stage 03/04 旧入口复核

- 发布清单 `scripts/root-release.ts` 仅写 AppID、EnvId、函数名、工作区和提交 SHA。小程序业务请求通过 `services/server-api.ts` 和 `request/cloud.ts` 调用 `wx.cloud.callFunction`。8 项定向测试通过，覆盖无 HTTP 回退、401 撤权和可信身份契约。
- 仓库已无 `cloudfunctions/authBridge` 源码。移除 `apps/server/Dockerfile.dockerignore` 三条旧目录放行规则。以仓库根目录作为上下文重建应用镜像，产物包含 Nest 入口与 Web 管理端，镜像中的旧目录为空。
- 只读复查目标 CloudBase，`tcb fn list` 仍列出已部署的 `authBridge`。`tcb routes list` 返回空列表，证据仅覆盖该环境的 HTTP 网关路由，旧客户端的原生调用仍须在下线前核对。此次未修改云端配置。参考 [CloudBase 路由列表](https://docs.cloudbase.net/cli-v1/routes)。
- 聚合 `tcb logs search` 中 `function_name:"authBridge" AND src:system` 的记录。最近一次函数更新后的 2026-12-11 15:17:03 至 2026-12-12 14:22:32（CLI 本地时间），按 `request_id` 去重得到 2 个请求，平台状态均为 200。调用来源和业务结果待核实。本次只读取聚合计数，云端下线前需核对这两次调用。参考 [CloudBase 日志检索](https://docs.cloudbase.net/en/cli-v1/logs/search)。

### 本地候选门禁结果

最新工作树使用隔离 PostgreSQL 16 和 Redis 7 完整运行 `node scripts/test-release.ts`，退出码为 0。417 项业务、25 项 Nest、48 项 PostgreSQL、22 项质量测试全部通过，同时通过类型、lint、格式、Web/Nest/云函数构建检查。另通过 Actionlint、工作树质量及两份 Dockerfile 一致性检查。本地验证覆盖当前工作树。GitHub release 分支的提交级门禁和真实部署回滚仍待验证。

在隔离 PostgreSQL 16 上运行 `node scripts/test-release.ts` 成功退出。412 项业务测试、22 项 Nest 测试、48 项 PostgreSQL 测试和 22 项质量测试通过，Web、Nest 与云函数构建通过。该运行中跳过的 1 项可选 Redis 测试随后在隔离 Redis 7 上单独通过。工作树质量检查、Actionlint 和 `git diff --check` 通过。最终本地根镜像启动后，两个健康端点及管理页面与 JS 资源均返回 200。候选改动按要求保留在本地，GitHub 目标分支失败阻断与同 SHA 记录仍待候选 PR。

### Stage 06 真机入口候选

- 样品库首页的 `realScan` 在相机回调之前没有入口锁。将 `wx.scanCode` 替换为测试夹具后，两次连续点击触发了两次原生调用。现使用当前扫码查找标识锁住入口，覆盖相机打开、等待回到前台及结果查询，取消或查找完成后恢复。29 项定向回归、417 项业务回归及工作树质量检查通过。首页搜索只筛选已加载列表，保留即时反馈。原生相机切换仍待真机验收。
- Web 收样登记的请求锁在写入返回时释放，列表刷新期间再次提交会发出新的请求。回归通过控制本地 HTTP 响应复现了第三次 POST。收样与确认入库现在各自锁定至写入和列表刷新结束。网络结果未知时，现有请求适配器沿用原幂等键。见 `tests/web-inbound-page.test.ts`。
- 小程序归档照片的回包可能晚于成员切换。邀请码兑换或刷新发现成员变化时清除旧的请求状态，归档返回后复查会话版本，避免把旧成员的文件 ID 交给当前会话。`tests/mini-cloud-call.test.ts` 覆盖两种成员切换及归档响应丢失后的同键重试。
- 本轮集成检查通过，涵盖 420 项业务测试、15 项配置及发布路由定向测试、隔离 PostgreSQL 跨端测试、类型检查、Web 构建和工作树质量检查。

### 小程序 Excel 导入单独跟踪

小程序 Excel 导入已拆出 #143，由 [#144](https://github.com/chendpoc/senche-erp/issues/144) 跟踪。原候选保留在本地分支 `codex/senche-mini-excel-import`，待用微信原生文件上传验证目标 Bucket 权限、身份绑定、服务端原文件读取及真机行为。#143 保留 Web Excel 和小程序台账导出，未包含小程序导入入口、Base64 预览链路或仅用于该链路的 `120_excel_preview_actor.sql`。只读核对目标 CloudBase，该迁移尚未应用。

Nest 原生附件独立修复已随 #143 合入。在 Node SDK 4.2.0 上，解构 `init` 后会抛出 `dealNodeAdapterConfig` TypeError。修复通过 `cloudbase.init(...)` 保留接收者，已有本地回归。

### 2026-12-12 · 目标环境原生文件复查（升级前）

- 只读检查 `combined-pony` 的 `sencheWarehouse`。当前部署已配置 `SENCHE_STORAGE_PREFIX`，`SENCHE_DIRECT_UPLOAD` 未启用。#143 合入的小程序照片流程依次申请上传路径、调用 `wx.cloud.uploadFile` 并归档。候选函数在开关关闭时会对申请和归档返回 `SETUP`。发布前需核验候选函数配置，并以测试身份在真机验证这条路径。证据见 [`server-api.ts`](../../apps/miniprogram/services/server-api.ts) 与 [`uploads.ts`](../../cloudfunctions/sencheWarehouse/actions/uploads.ts)。本次没有向线上提交照片或修改环境配置。
- 微信云开发 PG 模式提供原生文件上传。照片归档校验 JPG 或 PNG，Excel 导入需验证独立的业务路径。用同一测试身份在真机选择普通 `.xlsx`、原生上传并传 `fileID` 给服务端，验证服务端读取原文件、预览和提交，并验证另一成员无法预览该文件。目标环境查询到一个私有 Bucket。Bucket 列表和 PG 读取计划只能佐证配置，原生上传、身份映射与跨成员拒绝仍待真机验收。参考 [CloudBase 小程序 PG 模式](https://docs.cloudbase.net/quick-start/pg-in-miniprogram) 和 [OPA 鉴权](https://docs.cloudbase.net/envconfig/authz-opa/intro)。

### #144 小程序原生 Excel 导入候选

- 小程序用 `wx.cloud.uploadFile` 上传原始 `.xlsx`，云函数只接收平台文件 ID 和当前成员的上传凭据。函数以 `wx-server-sdk` 读取原始字节，与 Web 复用签名模板解析、字段差异和提交规则。模板由同一 ERP 账号从 Web 下载，小程序继续使用自身导入权限；已有 Web API 格式保持兼容。
- `120_native_excel_import.sql` 将暂存上传限定到现有私有 Bucket 中当前上传者自己的 Excel 路径。预览持久化前再次核对微信绑定的 ERP 成员。隔离回归覆盖跨成员或换绑访问拒绝、随意文件路径拒绝、损坏工作簿、有效预览和同键提交。
- 正式提交 `37bb47b` 包含 #146 的小程序 Excel 导入和 #147 的共享 PG 照片链路。正式云函数入口直接把 `reserveSamplePhoto` 和 `finalizeSamplePhoto` 分派给 `sharedNativePhoto`，升级前旧处理器使用的 `SENCHE_DIRECT_UPLOAD` 开关已不影响这两个动作。`120_native_excel_import.sql` 和 `121_native_sample_photos.sql` 均包含在已回读确认的 57 条正式迁移中。正式提交上的照片、Excel 和旧开关定向回归共 8 项通过。 [迁移核验](https://github.com/chendpoc/senche-erp/issues/125#issuecomment-7649638049) · [目标存储权限核验](https://github.com/chendpoc/senche-erp/issues/129#issuecomment-7649805820)
- 真实验收使用现有工作区 `65bfcd63b4754c74`，在 iPhone 上核对上传文件 ID 格式、存储身份、回执打开和已提交数据的回读。已在目标环境回读 Excel 暂存对象的 `authenticated INSERT` 策略，真机传输待测。参考 [CloudBase 存储 SDK](https://docs.cloudbase.net/storage/sdk) 和 [PG 存储权限](https://docs.cloudbase.net/storage/pg/data-permission)。

### #129 小程序照片资产候选

- 编辑照片曾绕回目标云函数没有配置的直连 PG。旧归档也没有登记新版样品写入所需的 `ready` 资产。小程序在编辑时曾把 `cloud://` 文件 ID 当成待上传的本机文件。候选为目标环境接通共享 PG 附件分配及完成事务，后台校验 JPG/PNG 原文件，新增和编辑沿用已有附件关联规则。列表签发首图预览链接，详情签发可见图片链接，样品继续保存文件 ID。
- `121_native_sample_photos.sql` 将私有 Bucket 的照片暂存写入绑定到微信身份、有效 ERP 准入、工作区、提报或样品更新权限。Excel 暂存也复核 ERP 准入与导入权限。隔离 PostgreSQL 验证未绑定、换绑或解除绑定、越权样品和错误 Bucket 拒绝，验证新增 PNG、编辑加入 JPG、重复归档、已存在照片保留和授权详情临时链接。归档前仍须验证签发凭据，暂存对象不会自动成为业务资产。
- 已在目标 CloudBase 回读照片暂存对象的 `authenticated INSERT` 策略。真机需要复核 `auth.uid()` 与原生上传身份对应、SDK 返回的文件 ID、跨端同资产、撤权后无法再次申请 URL，以及此前签发链接的有效时间。临时链接配置为五分钟，真实失效时间待测。
- 暂存原件在重试窗口内可复用。验收结束后，管理员可用 `tcb storage objects list -b senche-demo --prefix photos/65bfcd63b4754c74/incoming/` 列出照片暂存对象，确认测试对象与重试窗口已过后，用 `tcb storage objects rm -b senche-demo <object-key>` 清理对应键。Excel 暂存对应 `excel/65bfcd63b4754c74/incoming/`，正式 `material/` 对象和回执目录不在清理范围。自动清理和目标环境的清理演练仍待完成。参考 [PG 云存储管理](https://docs.cloudbase.net/storage/pg/introduce) 和 [CloudBase SDK 文件管理](https://docs.cloudbase.net/storage/sdk)。

### #130 小程序台账导出候选

- 用真实页面和请求适配器配合微信 SDK 替身复现：已授权成员因快照缺少导出选项无法进入，单样品 ID 被丢弃，多样品 ID 被转成错误的逗号字符串，预览计数受列表缓存限制。候选由共享 PG 返回授权选项、筛选结果和计数，预览与工作簿使用同一服务端查询；生成时数据变化会要求重新预览。
- 保留现有列序、工作簿上限和 Web 接口。导出条件包含单样品、分类及子分类、状态、负责人、在库货架、北京时间日期与搜索。模式匹配使用 PostgreSQL 正则，简单表达式及非法输入已回归。盲审隐藏负责人、厂家和品牌筛选并保留现有工作簿投影。26 项小程序、路由和文件回归，以及隔离 PG 筛选、撤权与迁移回归通过。目标 CloudBase 与 iPhone 验收待执行。

### 现行部署的数据库目标核对

- 只读复核 `combined-pony` 中 `sencheWarehouse` 和 CloudRun `senche-warehouse-preview-005`。两者都有共享 PG 网关配置，均使用工作区 `65bfcd63b4754c74`，均未配置直连备选库；CloudRun 就绪返回 PostgreSQL 正常，数据库登记的唯一工作区相符。
- 小程序已校验正式 AppID、环境和函数名；现行云函数无法回读正式包的提交 SHA。同库配置已验证，同一提交及同一条样品的 Web 与 iPhone 对读仍待验证。验收要求和后续配置统一记在 [#124](https://github.com/chendpoc/senche-erp/issues/124#issuecomment-7647733288)。
