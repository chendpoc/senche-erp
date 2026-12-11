# 森澈 V1 统一服务 · NestJS + CloudBase Run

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

生产沿用上述共享 PostgreSQL 网关。所有写操作使用 X-Idempotency-Key。采购人员先提交样品，仓储人员登记收样批次，再单独确认入库。收样成功只产生批次。所有品类共用同一样品入库契约；生产日期和到期日期仅是可选的批次扩展字段，提供时必须成对且顺序有效。产品库归档和批量转派保留原提报人。

附件使用 POST /api/attachments/sign，提交 mime 和 bytes（单文件最多 10 MiB）。服务生成专属 object_key 和 120 秒的 COS PUT 地址，客户端按响应中的 headers 上传后，将 object_key 填入提报的 productImages 或 qualifications。浏览器发送 Blob 时自动设置 Content-Length。配置 SENCHE_ATTACHMENT_BUCKET、SENCHE_ATTACHMENT_REGION 和运行角色临时凭据 TENCENTCLOUD_SECRETID、TENCENTCLOUD_SECRETKEY、TENCENTCLOUD_SESSIONTOKEN，授权目标桶 material 前缀写入。浏览器直传需要该桶允许后台 origin 的 PUT 与签名请求头。

## Stage 3 样品台账

本阶段只提供样品资料、货位、状态、标签、人工核实、扫码、受保护台账和审计查询。借还、处置、冲销、自动对账和食品临期预警均不在当前范围内。

- `PATCH /api/samples/:id`：统一更新资料、货位、封存状态、标签和核实信息，必须携带当前 version 与 `X-Idempotency-Key`。
- `GET /api/qrcode/resolve`：按角色与数据范围解析样品编码，并按权限返回编辑、收样、确认和核实动作。
- `GET /api/operations/:key`：按当前操作人与原幂等键读取真实写入结果，供断网恢复核查。
- `GET /api/excel/ledger`、`GET /api/excel/template`：下载台账和固定模板；`POST /api/excel/preview`、`POST /api/excel/commit` 完成两阶段导入。
- `GET /api/audit`、`GET /api/audit/export`：查询和导出操作日志。

Excel 文件使用服务端配置的 COS 桶保存。`SENCHE_WAREHOUSE_SIGNING_KEY` 用于工作簿 HMAC 签名；未单独配置时可复用手机号 HMAC 密钥，生产环境建议独立设置。

## Stage 4 双端与发布

Web 管理壳位于 `apps/web/src/admin/`，使用 Vue 3、Vue Router 和 Ant Design Vue。入口为 `/mini/#/samples`，不再提供旧版管理壳入口。小程序 `services/server-api.js` 统一访问 `/api/*`，`services/warehouse-api.js` 只负责页面契约映射；旧仓库云函数不再作为运行依赖。`authBridge` 仅负责微信可信身份断言。

从仓库根目录执行：

```bash
pnpm install --frozen-lockfile
pnpm build:release
docker build -f apps/server/Dockerfile -t senche-erp:v1 .
```

`build:release` 同时生成 Web 静态资源、Nest 服务和 authBridge。容器监听 `0.0.0.0:9000`，同源挂载 `apps/web/dist`，健康检查使用 `/api/health/live` 与 `/api/health/ready`。生产配置模板为 `apps/server/config/production.example`，复制到部署环境后替换所有占位值，不提交真实凭据。`SENCHE_PUBLIC_ORIGIN` 必须与 CloudBase Run 的公网 HTTPS origin 一致，小程序发布配置 `apiOrigin` 使用相同地址，`workspaceId` 使用绑定仓库 ID；配置示例见 `apps/miniprogram/config/generated/cloud-release.example.ts`，正式发布时生成同目录 `cloud-release.js` 并写入当前提交 SHA。小程序原生 `authBridge` 独立部署到微信绑定的 `senche-erp-env-d2gpc6fa34f0b10e2`，与统一 Server 所在的 `combined-pony-d8g6eu28363d20b29` 分离；开发版、体验版和正式版共用这套配置。

生产采用 PostgreSQL 网关路径，不需要 `DATABASE_URL` 或 VPC 直连。`CLOUDBASE_API_KEY` 必须是目标环境独立签发的服务端 API Key，通过部署环境变量注入并按服务轮换。COS 临时凭据同样只在服务端使用；不要在 Web、小程序或镜像中写入密钥。

### 端到端手测清单

1. **Web 登录与权限**：账号密码 + 图形验证码登录，检查动态菜单；退出后受保护路由回到登录页。使用无权限账号验证菜单和按钮均不出现。
2. **小程序准入**：通过 authGate 授权手机号登录，新建或编辑样品；Web 刷新后能看到同一条记录。后台撤权后，旧小程序会话下一次请求必须返回 `401 SESSION_REVOKED` 并回到 authGate。
3. **样品编辑**：修改名称、货位、标签和备注，随后封存；详情、扫码和 XLSX 均显示新状态。重复提交同一幂等键不得产生重复变更，旧 version 必须返回冲突。
4. **人工核实**：有确认入库批次后点击“已核实”，检查 `verifiedBy`、`verifiedAt` 和“已核实”标签；无入库批次时按钮不可用。
5. **两步入库**：第一步只创建收样批次，第二步确认入库；普通品类和食品品类均走同一流程。可选日期成对填写时校验顺序，不设置临期预警。Web 与小程序操作后显示同一货位和状态。
6. **扫码隔离**：管理员扫码可查看并编辑；外部买手扫描他人样品必须返回无权限提示。
7. **受保护台账**：导出 XLSX 并核对三经办人和盲审列；下载模板后修改只读列，预检必须返回 `READONLY_COLUMN_TAMPERED`。修正后先预检，再分别验证整批提交和跳过错误行提交。
8. **审计**：按人员、动作、对象和时间查询样品更新与核实记录，导出 XLSX，确认变更字段与实际操作一致。
9. **发布就绪**：容器内 `/api/health/ready` 返回 200，`/api-docs/` 可访问，Web 根路由和任一 Hash 子路由刷新均可打开。生产迁移、CloudBase Run、authBridge 和真实 COS 上传必须分别在目标环境核验，不以本地构建代替。
