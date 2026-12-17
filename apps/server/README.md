# 森澈 ERP · NestJS Web 服务

Web 管理端通过 NestJS REST 访问共享 PostgreSQL 与 CloudBase 原生存储。小程序独立通过 `wx.cloud.callFunction` 调用 `sencheWarehouse`；两条链路不互调，也不共享入口 Package，只共享 `@senche/database`、常量、类型与纯函数。

Web 管理入口使用 `packages/constants/src/target.ts` 中的 CloudRun `adminUrl`。发布配置的 `SENCHE_PUBLIC_ORIGIN` 使用同一目标的 `apiOrigin`。小程序分享该管理链接，网页从同一域名读取静态文件并访问 `/api`。

## 本地验证

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm build:web
pnpm build:server
pnpm build:function
pnpm test:business
pnpm test:quality
SENCHE_WORKSPACE_ID=65bfcd63b4754c74 PG_TEST_URL=postgresql://postgres:postgres@127.0.0.1:55433/postgres pnpm --filter @senche/server test
```

`PG_TEST_URL` 与 `PG_SHARED_TEST_URL` 仅指向开发测试实例。完整发布门禁使用 `node scripts/test-release.ts`，需要两个测试库；PR 与 `main` 的受影响检查使用 `node scripts/test-affected.ts`。

## 运行配置

| 变量 | 用途 |
| --- | --- |
| NODE_ENV | 生产容器固定为 production |
| CLOUDBASE_ENV_ID | 上海 CloudBase 环境 ID |
| CLOUDBASE_API_KEY | 限定该环境的服务端 API Key，只注入服务端 |
| SENCHE_WORKSPACE_ID | 绑定仓库 ID |
| SENCHE_PUBLIC_ORIGIN | Web 后台的完整 HTTPS origin，用于 Cookie 与 Origin 校验 |
| SENCHE_PHONE_BINDING_SECRET | 既有账号标识与业务指纹 HMAC 密钥，不再用于微信手机号准入 |
| SENCHE_WAREHOUSE_SIGNING_KEY | 工作簿签名密钥，建议独立设置 |
| DATABASE_URL | 本地/开发 PostgreSQL 直连；生产优先使用共享 RPC |
| REDIS_URL | 可选的登录验证码与限流缓存 |
| PORT | HTTP 监听端口，默认 9000 |

生产 readiness 核对工作区、迁移校验和和 RPC 执行权限。`/api/health/live` 只表示进程存活，`/api/health/ready` 才表示依赖就绪。`/api-docs/` 提供 Swagger 文档。写操作需要 `X-Idempotency-Key`，更新已有记录同时传入当前 `version`。

## 用户准入与认证

- 管理员通过 `rbac/users` 创建用户、分配部门角色、启停账号；通过 `rbac/users/:id/invitations` 生成和查询邀请，通过 `rbac/invitations/:id/revoke` 撤销，通过 `rbac/users/:id/unbind-wechat` 解绑。
- 邀请码使用 256 位随机值，数据库只存 SHA-256 摘要，具有有效期、撤销/核销状态、创建人和限速。核销原子完成且只能成功一次。
- 小程序从 `cloud.getWXContext()` 获取 APPID+OPENID，不接受客户端身份声明。停用、解绑和角色变更在下一次请求生效。
- Web 使用 HttpOnly/Secure/SameSite=Strict Cookie Session 与精确 Origin 校验。logout 允许过期 Access，撤销用户级 token_version，重复 logout 和 refresh/logout 并发均不能恢复旧会话。

## 业务接口

- `samples`、`inbound`、`master`、`qrcode`、`audit`、`operations` 保留既有事务、盲审、数据范围、Version、幂等和审计语义。
- `excel/ledger`、`excel/template`、`excel/preview`、`excel/commit` 保留固定 XLSX 列序、两阶段导入和只读列校验。
- `POST /api/attachments` 接收原始二进制正文，使用 Content-Type 标记文件类型，样品关联使用可选的 sampleId 查询参数，Nest 使用官方 CloudBase Node SDK 上传。资产经历 pending → ready/failed，失败记录不可见。
- `GET /api/attachments/url?key=...` 仅向文件所有者或具有对应样品可见范围的用户签发 300 秒临时 URL；临时 URL 不持久化。

## 构建与发布

```bash
docker build -t senche-erp:v1 .
```

CloudRun 镜像使用仓库根目录作为 build context。根 Dockerfile 是发布入口，
`apps/server/Dockerfile` 提供相同的显式入口，Release 检查两者一致性。

生产迁移从已评审提交读取。小程序发布清单只包含 AppID、EnvId、函数名、Workspace 和提交 SHA，不包含 API Origin、Access Token 或手机号配置。正式环境只部署 `sencheWarehouse`；`authBridge` 与旧预览服务已从源码和发布链路移除。

发布前必须完成 `release-gate`、真实迁移与 Readiness、Web 全流程、微信真机邀请与撤权、原生存储权限、部署 SHA 和回滚证据。离线构建与测试不能替代这些验收。

### Server 发布流程

1. 在目标 `release/X.Y.Z` 分支运行 `pnpm deploy:server --dry-run`。核对本地 HEAD、GitHub 同名分支和该分支的 release-gate，再检查输出的部署请求。分支应保持冻结直到构建结束，云端按分支拉取，备注中的 SHA 仅作核对。
2. 首次使用需在 CloudBase 云托管控制台授权 GitHub 读取 `chendpoc/senche-erp`。运行 `pnpm deploy:server` 向现有服务提交全量发布。云端从仓库根目录读取 Dockerfile，端口 9000，最小实例 1，保留最大实例和环境变量。无需上传本地压缩包，授权或构建失败时停止，不回退到本地上传。
3. 提交请求后在云托管部署记录核对实际拉取的提交、构建日志、新修订流量和最小实例数，再检查 live、ready。若提交不符或就绪检查失败，回滚至发布前记录的正常修订。请求受理不代表上线成功。

### 样品图片存储（1.0.17）

Web 和小程序新增附件使用私有桶 `senche-erp`。云函数的 `SENCHE_ATTACHMENT_BUCKET` 保留 SDK 返回的物理桶名。小程序凭签名上传本人暂存文件，RLS 仅允许有对应业务权限的上传者写入和回读，正式 `material/` 目录由服务端归档并鉴权签发临时链接。旧文件按原 fileID 读取。

`material.photoKinds` 与 `productImages` 按位置对应，空字符串代表未分类。编辑请求同时传两项，旧客户端缺少分类时按文件及出现顺序保留原分类。

### 办公附件（1.0.18）

样品的 `material.documents` 是有序的 `{name,fileId}` 列表。每个样品最多 10 个，每个不超过 10 MiB，支持 DOC/DOCX、XLS/XLSX、PPT/PPTX 和 PDF。原件沿用暂存、格式检查和私有归档，独立于图片、资质和 Excel 导入。移除只解除关联，不删除云存储原件。
