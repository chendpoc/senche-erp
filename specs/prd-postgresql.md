# 01 PostgreSQL 统一数据源实施计划

依据 docs/prd/01 配套 prompt 与 PRD，按用户确认的新系统从空库建设。02、03、04 分别在上批验收后启动。

1. 空库在 senche schema 内运行编号迁移和幂等 seed。建立根部门、五个预置角色、菜单及初始管理员。测试使用一次性本地 PostgreSQL；实际管理员身份在环境初始化时指定。
2. 事务上下文组合各域仓储。可排序、可过滤字段由服务端声明，聚合写入校验读取时的 version。异常回滚。流程及表单发布版本不可变。
3. 第 01 项的快照命令以合成 main / trackingQuota 夹具验证幂等导入、条数及业务字段。生产初始化走空库路径。
4. 微信和 Web 通过共用网关读写，审批事务核对当前用户权限、样品及实例版本；对象存储继续保存文件。
5. 运行真实 PostgreSQL 集成测试、类型检查、业务回归和函数构建，记录各项结果。云端目标和首次管理员由实际环境提供。

## 本地初始化与验收入口

- 服务端通过 DATABASE_URL 或 PG_HOST、PG_PORT、PG_DATABASE、PG_USER、PG_PASSWORD 建立连接。PG_SSL 控制 TLS，PG_POOL_MAX 限制连接池大小。环境之间使用独立数据库。
- 在新库执行 `pnpm db:migrate`。随后由部署人员设置 SENCHE_INITIAL_ADMIN_OPENID、SENCHE_INITIAL_ADMIN_PHONE 及服务端使用的同一 SENCHE_PHONE_BINDING_SECRET，执行 `pnpm db:bootstrap`。凭据通过环境注入。
- 在单独的一次性测试库设置 PG_TEST_URL 后运行 `pnpm test:postgres`。集成测试在库中创建表与合成业务记录。
