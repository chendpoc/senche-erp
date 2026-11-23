# 演示数据包（scripts/demo）

离线生成、校验和守护「当天演示数据」。全部命令默认不联网、不读写云端、不带凭据。
设计与取舍见 `docs/demo-data-package-design.md`。

## 命令

```bash
node scripts/demo/cli.cjs plan                  # 生成 + 97 项契约校验 + 容量核算，失败退出码 1
node scripts/demo/cli.cjs build --out scripts/demo/.out/seed.json
node scripts/demo/cli.cjs verify --payload scripts/demo/.out/seed.json \
  --ledger scripts/demo/.out/seed.json.ledger.json
node scripts/demo/cli.cjs reset-preview --current live.json --seed scripts/demo/.out/seed.json
node scripts/demo/cli.cjs apply --seed scripts/demo/.out/seed.json --current live.json \
  --identities ids.json --target envId=<环境ID> [--approvals approval.json] [--confirm-write]
node scripts/demo/cli.cjs selftest              # 8 项离线自证：确定性、幂等、重置守卫
```

`apply` 的 `--current` 必须是当前目标文档快照（`{_id, revision, payload}` 的 JSON），
`--identities` 是本地不入库的真实账号映射：

```json
{ "admin": "<已绑定管理员的 OpenID>", "buyerA": "<采购A>", "buyerB": "<采购B>", "disabled": "<停用测试账号>" }
```

`.out/` 已 gitignore，生成的种子与生成记录都不入库。

## 数据契约（8 场景 + 待认领包裹 + 人员交接）

| 场景 | 负责人 | 申报 | 实收 | 单件 | 关键预期 |
| --- | --- | --- | --- | --- | --- |
| 待寄出 | 林悦 | 3 | 0 | — | 未补足 3 |
| 在途待收 | 陈嘉 | 4 | 0 | — | 未补足 4 |
| 分次到货 | 林悦 | 5 | 2 | 在库 2 | 未补足 3，1 条开放短少数异常 |
| 全收在库 | 周宁 | 4 | 2+2 | 在库 4（A-01/C-01） | 结清，数量异常已解决，含敏感成本字段 |
| 已领用 | 林悦 | 3 | 3 | 在库 2 / 已领用 1 | 1 条开放异常（含跟进） |
| 短少结清 | 陈嘉 | 5 | 4 | 在库 4 | 短少 1，短收结案，未补足 0 |
| 退样与报废 | 林悦 | 3 | 3 | 在库 1 / 退样 1 / 报废 1 | 处置原因与去向 |
| 已归档 | 陈嘉 | 2 | 2 | 在库 2 | 异常登记→跟进→结案后归档 |
| 待认领包裹 | 周宁 | — | — | — | `YT-DEMO-9001` 无档案异常 |
| 人员交接 | 周宁→林悦 | — | — | — | 苏晴停用，不持有样品 |

合计：4 人（3 启用：1 管理员 + 2 采购）、3 库位、8 规格、9 包裹、8 寄样（7 在册 + 1 归档）、
18 单件（在库 15 / 领用 1 / 退样 1 / 报废 1）、6 异常（3 开放 / 3 已结）、41 条日志、
7 条收货回执。UTF-8 payload 42,211 B，为 384 KiB 上限的 10.7%、75% 准入线的 14.3%。

## 未覆盖（不伪造）

结案后补到 / 有效到货六数（缺 arrivals schema）、借出归还、图片 fileID（需授权上传）、
运行时新建库位、移位。全部列在 `manifest.cjs` 的 `UNSUPPORTED` 与设计文档第 6 节。

## 边界

- 只改 `scripts/demo/` 与数据文档；不改云函数、共享业务服务、业务页面。
- 不写真实手机号、邮箱、OpenID；离线身份只用于本地重放。
- `apply --confirm-write` 在无授权文件、无云端写入器时明确返回 `authorization-required`/
  `blocked-no-writer`，不谎报成功。
