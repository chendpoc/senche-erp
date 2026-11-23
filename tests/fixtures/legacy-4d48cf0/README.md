# 原样 `main@4d48cf0` 云函数快照

`handler.js.txt` 与 `warehouse.js.txt` 是 `main@4d48cf0` 中
`cloudfunctions/sencheWarehouse/handler.js`、`cloudfunctions/sencheWarehouse/warehouse.js`
的逐字节副本，导出命令：

```bash
git show 4d48cf0:cloudfunctions/sencheWarehouse/handler.js > tests/fixtures/legacy-4d48cf0/handler.js.txt
git show 4d48cf0:cloudfunctions/sencheWarehouse/warehouse.js > tests/fixtures/legacy-4d48cf0/warehouse.js.txt
```

用 `.txt` 后缀存放，避免格式化工具改写快照；`tests/legacy-interop.test.js` 会先把两份文件
写入临时目录再 `require`，跑的是原始实现而不是简化替身，并核对下面的 sha256：

- `handler.js.txt`：`0f575cfe4739bf902cb7be9bcfc5b5d519b46718dca26e0ccc153d92e195c147`
- `warehouse.js.txt`：`abe1a7751ab18fbb2ddbb39fca54b2f45bdabd1136fc6b10bdfe29031491f439`

不要编辑这两个文件。需要更换基线时按上面的命令重新导出，并同步更新测试里的期望哈希。
