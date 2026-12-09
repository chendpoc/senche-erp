# 森澈统一后台上线计划

目标是让管理员在 senche.space/mini 管理准入，买手用自己的微信身份访问授权范围内的样品，两个入口读写 combined-pony 的同一业务仓。依据现有 PostgreSQL、RBAC、流程、Excel 四份 PRD 和当前发布配置。

## 现场基线

公网入口返回森澈演示仓登录页。CloudBase 环境 combined-pony-d8g6eu28363d20b29 在上海使用共享 PostgreSQL，查询 pg_proc 发现 public.senche_mp_auth_v1 和 public.senche_mp_read_v1。正式包仍配置另一个环境。首页可访问不能证明管理员登录、变更白名单或样品写入已可用。

## 实施顺序与验收

1. 确定现有演示数据、身份和路由是否直接承载真实业务，或在同一实例隔离正式仓。记录切换前的版本、数据范围、备份和回滚目标。
2. 复用现有管理员认证、RBAC 与白名单业务规则，为共享实例接通网站身份、会话、名单写入及撤销。事务内校验操作者和权限，保留修订号与审计记录。验证撤权后旧会话和小程序请求均失效。
3. 对照两个客户端的实际动作逐项接通共享实例。验证买手提交、管理员查看、流程办理、库存变化、导入导出和并发重试。附件通过受控存储访问，业务归属记录在 PostgreSQL。
4. 匹配真实业务事件和订阅模板后验证微信服务通知。由有权体验成员真机完成订阅、触发、接收和回跳。
5. 按 CONTRIBUTING.md 完成检查和评审，以同一提交部署云函数和小程序。用实际账号验证管理员登录、网页授权买手、手机登录提交、网页回读、撤权拦截，记录版本和结果后再切换正式入口。

## Problem Statement

The full warehouse administration website and the WeChat client need one authority for membership, sample ownership, workflow and inventory. Today a CloudBase function serves the web assets and routes requests between several implementations. Shared PostgreSQL has verified RPCs for mini-program authentication and reads. Existing pool-based business code and a reachable login page do not establish that web sessions and writes work on this instance.

## Solution

Deploy one Node.js HTTP service to Tencent CloudBase Run in Shanghai. Initially ship the existing web assets with the service. Keep the existing public address and WeChat-facing entry point stable. Move one complete business operation at a time, starting with administrator admission and one buyer submitting a sample. The alternative of extending the existing function remains the rollback path for operations it already supports.

## Commits

Each numbered item is an independently testable change. Deploy new handlers behind a server-controlled route selection. Enable a write operation for one warehouse only after its full transaction passes acceptance.

1. Record the current route, session protocol, warehouse identifier, response and failure of each real client action. Mark whether its existing implementation supports the target instance. Capture sanitized fixtures.
2. Add contract tests for web login, session expiry, logout and rejection of disabled accounts using the existing HTTP entry point. Check the cookie path, origin checks and cache policy at the public route.
3. Extract business request dispatch from the cloud runtime. Keep the existing function as its first caller and run the same contract tests.
4. Add a CloudBase Run HTTP entry point that serves the existing assets and invokes that dispatcher. Add a revision endpoint with no credentials or business data. Verify parity locally.
5. Package and deploy a preview revision with server-held credentials. Verify authenticated service-to-gateway connectivity and read the intended warehouse identifier before enabling any writes.
6. Keep WeChat identity and phone-code exchange at the trusted WeChat entry point. Authenticate its calls to the Server and bind the verified identity, warehouse and action. Test refusal of expired or replayed assertions and client-supplied identities.
7. Connect the existing administrator login protocol to shared PostgreSQL. Make credential redemption and session creation atomic. Verify one winner for concurrent redemption and invalidation on logout.
8. Add a permission-checked transaction for creating or updating a phone reservation and its audit record. Connect the existing web form. Verify role assignment and concurrent edit conflicts.
9. Add transactional revocation. Verify an existing buyer session loses access and a disabled administrator cannot continue using an existing web session.
10. Route the buyer's sample creation through the service. Write the sample, ownership and audit data together. Verify duplicate submission returns the same result after a lost response.
11. Route the administrator's sample read through the service. Demonstrate that the website reads the buyer's saved sample and that an external buyer cannot read another buyer's sample.
12. Port remaining action families in separate follow-up changes using the inventory from step 1. Cover workflow and versioned forms, receipt, inventory posting, attachment ownership and Excel import/export. For each family compare permissions, state transitions and retry behavior before enabling its route.
13. Record an end-to-end run on a real device and in a browser against a named preview revision. Include the warehouse, revisions, role, resulting sample identifier and post-revocation result, with personal data redacted.
14. Rehearse rollback against the same data. Identify which older readers and writers understand newly written records. If the old writer is incompatible, pause writes and restore a compatible revision before resuming. Never replay writes to both backends.
15. After the owner selects the production dataset, back it up, rehearse the selected migration, verify counts and ownership, then switch the existing web route and the corresponding mini-program release. Verify both entry points again before retiring the old handlers.

## Decision Document

Cloudflare owns the public route. CloudBase Run owns web sessions, authorization and business dispatch. The WeChat adapter obtains platform identity. PostgreSQL owns business facts, revision numbers and audit history. Both client interfaces render server results. Use supported gateway RPCs for transactional work on the shared instance. Derive the workspace from trusted server configuration. Keep media in object storage and record ownership in PostgreSQL.

The production dataset is an open owner decision. Use an isolated warehouse for acceptance. Before production cutover, confirm whether existing demo records, memberships and allowlist entries should be carried over. Validate isolation for every table and RPC before placing two warehouses in the same schema.

## Testing Decisions

Extend existing web admin, PostgreSQL gateway, RBAC, shared RPC, workflow concurrency and Excel suites. Assert observable results and stored outcomes through normal entry points. Run migration and transaction tests against disposable PostgreSQL and gateway tests against an isolated CloudBase warehouse. Local SQL success cannot establish shared-gateway compatibility. Include stale sessions, retries after timeout, competing writes, transaction rollback and cross-warehouse access. Record local, cloud and real-device results separately.

## Out of Scope

This refactor preserves the existing business rules and web UI. New notification templates and event delivery are a separate product increment in the overall rollout. No production DNS switch, database mutation or WeChat release is part of filing this plan. Track existing product acceptance in #70 through #78 and workspace work in #86.

## 2026-12-09 隔离预览验收

CloudBase Run 上海服务 senche-warehouse-preview 的 001 修订已进入 normal，构建号 2617824873。该修订为 WP-0 探针镜像。启动时经共享 PG 网关验证回滚、10 个并发提交只创建一条回执、重试返回同一回执、清理后读取为空，成功后才开始监听。实测该修订的 /api/health/ready 返回 HTTP 200 和 {"ok":true}。云端探针迁移版本 20261209084047，匿名角色无执行写探针权限。预览运行密钥有效期一天，过期后就绪检查会返回 503，下一次预览需先轮换。此次部署未切换 senche.space/mini。

业务版需单独发布并回读：本地网页会话、白名单和台账测试不能作为容器业务验收。微信领码分流仅在小程序对应云函数显式启用 SENCHE_CLOUDRUN_WEB_LOGIN 后生效。云托管运行时的手机号摘要密钥需与对应小程序服务一致。

## WP-1 业务修订的隔离发布配置

业务容器的浏览器入口选用 `https://admin-next.senche.space/mini`，保留现有相对请求路径和 `Path=/mini` 的会话 Cookie。预览 Worker 的 `WAREHOUSE_PREVIEW_ORIGIN` 指向待验收云托管服务的 HTTPS origin。缺少这个绑定时，预览入口返回 503。相同 Worker 在主域名上的旧路由仍使用原云函数网关。

在云托管和小程序云函数上分别注入同一个 `WX_BRIDGE_SIGNING_KEY`。在云托管上配置与准入名单一致的 `SENCHE_PHONE_BINDING_SECRET` 和有权执行共享 RPC 的 `CLOUDBASE_API_KEY`。在隔离小程序云函数中设置 `SENCHE_CLOUDRUN_ORIGIN` 为该业务修订的 HTTPS origin，并启用 `SENCHE_CLOUDRUN_AUTH_BRIDGE=1` 与 `SENCHE_CLOUDRUN_WEB_LOGIN=1`。凭据由部署环境注入。用户输入不能指定目标仓。当前实现绑定 combined-pony 演示仓。

用同一提交部署数据库迁移、业务容器和演示云函数。业务容器的 `/api/health/ready` 检查网页会话、白名单、台账和微信桥接 RPC；WP-0 的探针修订保留自己的就绪检查。隔离域名、微信换号与照片上传需要在已部署的同一修订上验收。复核步骤为网页新增买手、微信体验版绑定并提报、网页查询同一样品、网页撤权、原登录态再次提报得到 401，并回读确认没有额外写入。

本地跨端用例 `tests/postgres-cross-client-loop.test.mts` 已在一次性 PostgreSQL 实例中执行成功。每次公共 RPC 使用 `service_role`。同一仓中验证网页登录、增加白名单、买手签名换号、创建样品、网页回读同一 ID、撤权以及旧令牌重试后零新增写入。本地 Chrome 另已打开打包后的管理员登录页。高并发下的建档吞吐尚待压测；当前提交事务采用表锁保护共享快照，锁等待上限为两秒。
