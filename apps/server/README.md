# 森澈 V1 统一服务 · Stage 1

生产目标为上海 CloudBase 环境 `combined-pony-d8g6eu28363d20b29`，仓库绑定为 `65bfcd63b4754c74`。容器通过限定用途的 PostgreSQL RPC 访问共享实例；服务密钥只在服务端注入。开发环境可使用独立 PostgreSQL 实例运行事务与兼容性测试。

## 本地验收

从仓库根目录运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build:server`、`pnpm build:auth-bridge`。通过 `PG_TEST_URL` 和 `PG_SHARED_TEST_URL` 指定可创建数据库的隔离测试库，再运行 `pnpm test:postgres` 和 `pnpm test:server`。可用 `REDIS_TEST_URL` 指定一次性 Redis 运行可选缓存测试。独立的 Nest HTTP 用例覆盖直接连接和网关服务角色两条路径，共享实例请求使用固定域名。

## 运行配置

| 变量 | 用途 |
| --- | --- |
| NODE_ENV | 生产容器固定为 production |
| CLOUDBASE_ENV_ID | 上述上海环境 ID |
| CLOUDBASE_API_KEY | 该环境的服务端网关密钥 |
| SENCHE_WORKSPACE_ID | 上述绑定仓库 |
| SENCHE_PUBLIC_ORIGIN | Web 后台的完整 HTTPS origin |
| WX_APP_ID | 微信 AppID；本环境绑定 wx0d1335302a36aa18 |
| WX_BRIDGE_SIGNING_KEY | 云函数与容器共享的高熵签名密钥，至少 32 字节 |
| SENCHE_PHONE_BINDING_SECRET | 沿用现有白名单手机号 HMAC 密钥 |
| DATABASE_URL | 本地直连测试实例 |
| REDIS_URL | 可选的验证码与限流缓存；共享网关仍由 PostgreSQL 原子核销验证码 |
| PORT | HTTP 监听端口，默认 9000 |

使用 `docker build -f apps/server/Dockerfile -t senche-erp:v1 .` 构建服务镜像。`/api/health/live` 验证 HTTP 进程；`/api/health/ready` 核对绑定仓库、迁移校验和和网关执行权限。`/api-docs/` 提供 Swagger 文档。网页状态写入使用同源 Cookie 和精确 Origin 校验。RBAC 和白名单写入带 `X-Idempotency-Key`，更新已有记录同时传入当前 version。

生产迁移通过仓库的 `scripts/migrate-shared-demo.ts` 从已评审的固定提交读取。完成迁移、部署 `build/authBridge`（在微信云环境安装其声明的依赖）和隔离云托管修订后，再用浏览器与微信真机复验密码登录、微信换码、白名单撤权和旧令牌返回 401。部署前检查目标环境的迁移历史。CloudBase 当前已部署的 101/102 接口无法单独支撑此修订的业务就绪检查。

## Stage 2 物料流程

生产沿用上述共享 PostgreSQL 网关。所有写操作使用 X-Idempotency-Key。采购人员先提交样品，仓储人员登记收样批次，再单独确认入库。收样成功只产生批次。所有品类共用同一入库契约，日期仅为可选批次扩展字段。产品库归档和批量转派保留原提报人。Excel 回执以禁止覆盖方式写入，存储桶不得启用版本控制。

附件使用 POST /api/attachments/sign，提交 mime 和 bytes（单文件最多 10 MiB）。服务生成专属 object_key 和 120 秒的 COS PUT 地址，客户端按响应中的 headers 上传后，将 object_key 填入提报的 productImages 或 qualifications。浏览器发送 Blob 时自动设置 Content-Length。配置 SENCHE_ATTACHMENT_BUCKET、SENCHE_ATTACHMENT_REGION 和运行角色临时凭据 TENCENTCLOUD_SECRETID、TENCENTCLOUD_SECRETKEY、TENCENTCLOUD_SESSIONTOKEN，授权目标桶 material 前缀写入。浏览器直传需要该桶允许后台 origin 的 PUT 与签名请求头。
