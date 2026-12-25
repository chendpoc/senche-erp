const warehouse = require('./warehouse-api');
const config = require('../config/cloudbase');

const blankQuery = () => ({
  scope: "filtered",
  sampleId: "",
  categoryId: "",
  statuses: [] as string[],
  ownerIds: [] as string[],
  shelfIds: [] as string[],
  from: "",
  until: "",
  mode: "text",
  field: "name",
  search: "",
});
function scopeKey(scope) {
  const parts = [scope?.id, scope?.memberId, scope?.accountId];
  if (
    !parts.every(
      (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(v),
    )
  )
    throw new Error("无法确认当前仓库和账号");
  return parts.join(".");
}
function privateDir(key: string) {
  const dir = wx.env.USER_DATA_PATH + "/senche-sample-exports/" + key;
  const fs = wx.getFileSystemManager();
  try {
    fs.accessSync(dir);
  } catch {
    fs.mkdirSync(dir, true);
  }
  for (const name of fs.readdirSync(dir)) {
    if (!/^样品台账_\d{14}_export-[a-z0-9-]+\.xlsx$/.test(name)) continue;
    const path = dir + "/" + name;
    try {
      const modified = fs.statSync(path).lastModifiedTime;
      const ms = modified < 1e12 ? modified * 1000 : modified;
      if (ms < Date.now() - 86400000) fs.unlinkSync(path);
    } catch {
      /* The file may already have been removed by WeChat. */
    }
  }
  return dir;
}
function openDocument(path: string) {
  return new Promise<void>((resolve, reject) =>
    wx.openDocument({
      filePath: path,
      fileType: "xlsx",
      showMenu: true,
      success: () => resolve(),
      fail: () => reject(new Error("工作簿已生成，微信未能打开，请重试")),
    }),
  );
}

async function saveWorkbook(file, preview, account, requestId) {
  if (
    !/^样品台账_\d{14}\.xlsx$/.test(file.fileName) ||
    !Number.isInteger(file.bytes) ||
    file.bytes <= 0 ||
    file.bytes > 524288 ||
    typeof file.base64 !== "string" ||
    file.base64.length !== Math.ceil(file.bytes / 3) * 4 ||
    file.count !== preview.total ||
    file.revision !== preview.revision
  )
    throw new Error("工作簿回包不完整，请重试");
  const path =
    privateDir(account) +
    "/" +
    file.fileName.slice(0, -5) +
    "_" +
    requestId +
    ".xlsx";
  const fs = wx.getFileSystemManager();
  fs.writeFileSync(path, file.base64, "base64");
  if (fs.statSync(path).size !== file.bytes)
    throw new Error("本机工作簿写入不完整，请重试");
  await openDocument(path);
  return { fileName: file.fileName, bytes: file.bytes, path };
}

async function exportSample(sampleId, memberId, current) {
  const account = scopeKey({ id: config.workspaceId, memberId, accountId: memberId });
  const allowed = () => current() && warehouse.currentUser()?.id === memberId &&
    warehouse.hasPerm('sample:export:xlsx');
  if (!allowed()) throw new Error('请重新打开样品后导出');
  const query = { ...blankQuery(), scope: 'single', sampleId };
  const preview = await warehouse.previewSampleExport(query);
  if (!allowed()) return;
  if (preview.total !== 1) throw new Error('未找到可导出的样品');
  const requestId = 'export-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  const file = await warehouse.exportSamplesXlsx(query, preview.previewToken, requestId);
  if (allowed()) await saveWorkbook(file, preview, account, requestId);
}

module.exports = { blankQuery, scopeKey, privateDir, openDocument, saveWorkbook, exportSample };
