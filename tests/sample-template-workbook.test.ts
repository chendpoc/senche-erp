import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  fillOriginal,
  openOriginal,
} from "../packages/database/src/sample-template-workbook.ts";
const require = createRequire(
  new URL("../packages/database/package.json", import.meta.url),
);
const { Workbook } = require("exceljs");

test("single and combined downloads fill the original coordinates, preserve layout and omit restricted data", async () => {
  const source = new Workbook();
  const maps = ["食品", "非食品"].map((name) => {
    const sheet = source.addWorksheet(name);
    sheet.mergeCells("B2:D2");
    sheet.getCell("B2").value = name + "标题";
    sheet.getColumn(3).width = 28;
    sheet.getRow(7).height = 34;
    sheet.getCell("C7").numFmt = "0.00";
    sheet.getCell("D9").value = { formula: "C7*2", result: 999 };
    sheet.getCell("E10").value = "隐藏的旧值";
    return {
      sheetName: name,
      nodeKey: "test",
      formVersionId: name + "/1",
      cells: [
        { address: "C7", fieldKey: "price" },
        { address: "E10", fieldKey: "private" },
      ],
    };
  });
  const bytes = Buffer.from(await source.xlsx.writeBuffer());
  const forms = maps.map((m, i) => ({
    ...m,
    fields: i ? [] : [{ field_key: "price", type: "number", value: 4 }],
  }));
  for (const visible of [forms.slice(0, 1), forms]) {
    const result = await openOriginal(await fillOriginal(bytes, maps, visible));
    assert.deepEqual(
      result.worksheets.map((s) => s.name),
      visible.map((s) => s.sheetName),
    );
    const sheet = result.getWorksheet("食品")!;
    assert.equal(sheet.getCell("C2").master.address, "B2");
    assert.equal(sheet.getCell("C7").value, 4);
    assert.equal(sheet.getCell("C7").numFmt, "0.00");
    assert.equal(sheet.getColumn(3).width, 28);
    assert.equal(sheet.getRow(7).height, 34);
    assert.equal(sheet.getCell("D9").formula, "C7*2");
    assert.equal(sheet.getCell("D9").result, undefined);
    assert.equal(sheet.getCell("E10").value, null);
    if (visible.length === 2)
      assert.equal(result.getWorksheet("非食品")!.getCell("C7").value, null);
  }
  await assert.rejects(fillOriginal(bytes, maps, []), /没有可导出/);
});

test("BOM mappings fill separate buyer and pricing cells from the authorized version and column", async () => {
  const source = new Workbook();
  const sheet = source.addWorksheet("BOM");
  sheet.getCell("G8").value = { formula: "B8*E8", result: 900 };
  const map = {
    sheetName: "BOM",
    nodeKey: "buyer",
    formVersionId: "buyer/1",
    cells: [
      { address: "B8", fieldKey: "lines", columnKey: "qty" },
      {
        address: "E8",
        fieldKey: "lines",
        columnKey: "price",
        nodeKey: "pricing",
        formVersionId: "pricing/1",
      },
    ],
  };
  const views = [
    {
      nodeKey: "buyer",
      formVersionId: "buyer/1",
      fields: [{ field_key: "lines", type: "long_text", value: '{"qty":3}' }],
    },
    {
      nodeKey: "pricing",
      formVersionId: "pricing/1",
      fields: [{ field_key: "lines", type: "long_text", value: '{"price":2}' }],
    },
  ];
  const bytes = Buffer.from(await source.xlsx.writeBuffer());
  for (const visible of [views, views.slice(1)]) {
    const exported = (
      await openOriginal(await fillOriginal(bytes, [map], visible))
    ).getWorksheet("BOM")!;
    assert.equal(exported.getCell("B8").value, visible.length === 2 ? 3 : null);
    assert.equal(exported.getCell("E8").value, 2);
    assert.equal(exported.getCell("G8").formula, "B8*E8");
  }
});

test("single download removes private worksheet media and old mapped notes", async () => {
  const source = new Workbook();
  const allowed = source.addWorksheet("共享");
  allowed.getCell("B2").value = "旧值";
  allowed.getCell("B2").note = "旧人员备注";
  const privateSheet = source.addWorksheet("仅管理员");
  const picture = source.addImage({
    buffer: Buffer.from("private-image-payload"),
    extension: "png",
  });
  privateSheet.addImage(picture, "C3:D4");
  const output = await fillOriginal(
    Buffer.from(await source.xlsx.writeBuffer()),
    [
      {
        sheetName: "共享",
        nodeKey: "n",
        formVersionId: "f",
        cells: [{ address: "B2", fieldKey: "note" }],
      },
    ],
    [{ nodeKey: "n", formVersionId: "f", fields: [] }],
  );
  const reopened = await openOriginal(output);
  assert.equal(reopened.worksheets.length, 1);
  assert.equal(reopened.model.media.length, 0);
  assert.ok(!reopened.getWorksheet("共享")?.getCell("B2").note);
});
