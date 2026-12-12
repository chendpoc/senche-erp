# 1.0.10 验证与发布记录

基线：`c10a2d7816b0617451527de993e5e63ed7897388`（2026-12-12 的 `main`）。目标环境：国内站、上海、`combined-pony-d8g6eu28363d20b29`，仓库绑定 `65bfcd63b4754c74`。CloudBase 环境为 PostgreSQL 模式，现有函数运行时 `Nodejs24.11`，仓库测试运行时 `24.18.0` / pnpm `9.15.9`。

## 部署与依赖图

- 微信小程序 → `wx.cloud.callFunction` → `sencheWarehouse` → 共享 PG / 原生存储。
- Web 浏览器 → NestJS REST（CloudRun `senche-warehouse-preview`）→ 同一 PG / 原生存储。
- 两端源码依赖：`@senche/constants`、`@senche/types`、`@senche/utils`、`@senche/request`、`@senche/database`。Nest 不再依赖云函数入口包。
- `authBridge`、跨服务签名断言、小程序 Access/Refresh、手机号 OpenAPI、HTTP 备用业务通道和旧预览服务已从运行路径删除。现存云端函数是否已删除属于部署清理，必须另行核对，不能以源码删除代替。

## 能力支持矩阵

| 场景 | 预期 | 实际证据 | 状态 |
| --- | --- | --- | --- |
| 目标环境 | PG 模式、上海、国内站 | `queryEnv(info)`：`RuntimeBackends.postgresql=true`，状态 `NORMAL` | 通过 |
| 云函数运行时 | 事件函数可用 | `queryFunctions(listFunctions)`：`sencheWarehouse`、`authBridge` 均为 `Nodejs24.11` | 通过（现状读取） |
| 可信 APPID/OPENID | 只接受 `cloud.getWXContext()`，拒绝伪造上下文 | `index.js` 校验 APPID，身份只来自可信上下文；伪造/无上下文回归 | 通过（源码与离线回归） |
| 真机调用与伪造上下文 | 真机可信身份，伪造无效 | 需要微信真机/体验版执行 | 未验证 |
| PG schema 与权限 | 单一 `senche` schema、迁移校验和、service_role 限定 RPC | `queryPgDatabase(objects)` 读取既有 schema；新 migration 仅在开发测试库执行 | 通过（只读与隔离测试） |
| PG 事务/连接池/原子 RPC | 并发核销仅一方成功，事务失败回滚 | 本地 PostgreSQL 16：`postgres-invitation`、`postgres-cross-client-loop`、Nest HTTP direct/shared RPC | 通过 |
| 官方 PG 普通查询、过滤、分页 | 官方 SDK/网关与复杂 SQL 各就其位 | 现有 RPC 与 stage 查询保持；普通列表使用既有分页契约 | 通过（现有实现与回归） |
| 一次性邀请 | 高熵、摘要、限期、单次原子核销、限速、撤销、冲突拒绝 | `031_native_invitations.sql` 与 3 组 PG 用例 | 通过 |
| 停用/解绑/撤权 | 下一次请求失效 | direct/shared RPC、Nest HTTP、mini 请求回归 | 通过 |
| Web Auth | 管理员建号、禁止公开注册、撤权 | 用户名密码 provider 已开；Publishable Key 未配置，按 PRD 保留安全 Cookie Session | 通过（替代路径） |
| Web logout 边界 | 过期 access 可退出，refresh/logout 不可恢复 | direct/shared 均按用户会话代次撤销；refresh-only 与竞态 PG 用例验证替换 token 也不能存活 | 通过 |
| 原生文件资产 | 双端同一 `cloud://` 资产、pending/ready/failed、归属与对象范围校验 | `032_native_storage.sql` 记录样品关联，attachment trigger 禁止跨样品重挂；Nest SDK 替身与 PG 越权/撤权用例 | 通过（实现与离线回归） |
| 真机原生存储 | 原生上传下载、直接 SDK 不可绕过、临时 URL 撤权窗口 | 需要真机与隔离对象测试；不得使用正式业务文件 | 未验证 |
| Excel | 双端同列序、服务端生成、原生回执文件 | 共享 `excel-ledger.ts`、Excel/PG 回归 | 通过 |
| 稳定 operationId | 连点一次、未知结果同键、参数变化新键 | `client-request.test.ts` 与服务端唯一约束/幂等回归 | 通过 |
| 日常/集成/Release 门禁 | 受影响检查、main 依赖检查、release 全量 | `test-affected.ts`、`test-release.ts`、`release.yml` | 通过（配置与本地复现） |
| 分支保护 | 失败不可合入 | 当前 `main` 返回 Branch not protected；新工作流推送后需设置必需检查 | 未验证 |
| 真实生产验收 | 部署 SHA、迁移、Readiness、真机与 Web 全流程、回滚证据 | 未部署、未修改正式业务数据 | 未验证 |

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

- migration 只新增字段、表、索引和函数。回滚代码至上一提交即可恢复旧运行路径；新函数/表不删除历史数据。数据库回滚不得直接 `DROP` 生产表，需由维护者评审兼容性。
- `sys_user_invite` 只保存邀请摘要。若创建邀请的请求结果未知，管理员应先检查记录并撤销未使用邀请，再创建新邀请；通用幂等结果不保存邀请明文。
- `biz_material_upload` 的 pending/failed 记录不可被业务引用。确认失败时 Nest 删除孤立云对象并登记失败；待清理对象按 `staging_key` 对账。已有样品上传必须具有该样品的更新权限，完成、重放和读取均复查对象范围；关联后的资产不能重挂到其他样品。
- 邀请核销生成的身份行在 legacy snapshot 写入时保留原主键，避免同一 APPID+OPENID 被重复投影；该路径由 direct-PG 原生建档回归覆盖。
- 部署必须依次记录：提交 SHA、迁移校验和、函数包 SHA、CloudRun 修订、真机体验版、Web 验收和回滚修订。生产验收前不得标记版本发布完成。
