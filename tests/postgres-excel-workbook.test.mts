import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  buildWorkbook,
  inspectWorkbook,
  parseImport,
  createReceipt,
} from "../cloudfunctions/sencheWarehouse/postgres/excel-workbook.mts";
import type {
  WorkbookSpec,
  WorkbookRow,
} from "../cloudfunctions/sencheWarehouse/postgres/excel-workbook.mts";
const Excel = createRequire(import.meta.url)("../tools/node_modules/exceljs"),
  secret = "test-fixture-secret".repeat(3);
const list: WorkbookSpec = {
  template_id: "test",
  template_version: 1,
  workflow_version_id: "v1",
  target_node_key: "receive",
  mode: "batch_update",
  layout_type: "list_table",
  audience: "user",
  columns: [
    {
      column_key: "id",
      field_key: "code",
      header_label: "编码",
      is_key_column: true,
      is_editable: false,
    },
    {
      column_key: "state",
      field_key: "state",
      header_label: "状态",
      is_editable: true,
      type: "select",
      options: ["A", "B"],
    },
    {
      column_key: "name",
      field_key: "buyer",
      header_label: "买手",
      is_editable: false,
    },
  ],
};
const rows: WorkbookRow[] = [1, 2].map((i) => ({
  sampleId: "s" + i,
  sampleCode: "X" + i,
  expectedVersion: 1,
  visibleKeys: ["code", "state"],
  editableKeys: i === 1 ? ["state"] : [],
  values: { state: "A", buyer: "Private Name" },
}));
test("real XLSX round trip enforces row locks, visibility, dropdowns, signed metadata and current permissions", async () => {
  const bytes = await buildWorkbook(list, rows, secret),
    ins = await inspectWorkbook(bytes, secret);
  const ws = ins.sheet;
  assert.equal(ws.getCell("B2").protection.locked, false);
  assert.notEqual(ws.getCell("B3").protection?.locked, false);
  assert.equal(ws.getCell("B2").dataValidation.type, "list");
  assert.equal(ws.getCell("C2").value, null);
  assert.ok(!JSON.stringify(ins.meta).includes("Private Name"));
  ws.unprotect();
  ws.getCell("B2").value = "B";
  ws.getCell("B3").value = "B";
  let parsed = parseImport(ins, list, rows);
  assert.deepEqual(parsed[0].payload, { state: "B" });
  assert.deepEqual(parsed[0].errors, []);
  assert.ok(parsed[1].errors.includes("READONLY_COLUMN_TAMPERED"));
  assert.deepEqual(parsed[1].payload, {});
  assert.ok(
    parseImport(ins, list, [
      { ...rows[0], editableKeys: [] },
      rows[1],
    ])[0].errors.includes("READONLY_COLUMN_TAMPERED"),
  );
  ws.getCell("A2").value = "X2";
  assert.ok(
    parseImport(ins, list, rows)[0].errors.includes(
      "READONLY_COLUMN_TAMPERED:id",
    ),
  );
  const report = new Excel.Workbook();
  await report.xlsx.load(await createReceipt(parsed));
  assert.equal(
    report.worksheets[0].getRow(1).values.includes("错误原因"),
    true,
  );
  ws.getCell("A1").value = "x";
  assert.throws(() => parseImport(ins, list, rows), {
    code: "SHEET_HEADER_CHANGED",
  });
  ws.workbook.getWorksheet("_meta")!.getCell("B1").value = "swapped";
  await assert.rejects(
    inspectWorkbook(Buffer.from(await ws.workbook.xlsx.writeBuffer()), secret),
    { code: "SIGNATURE_INVALID" },
  );
});
test("structured workbook preserves fixed formulas, validates layout and excludes formula cache from inputs", async () => {
  const spec: WorkbookSpec = {
    ...list,
    layout_type: "structured_form",
    columns: [
      {
        column_key: "price",
        field_key: "bom_B2",
        header_label: "报价",
        is_editable: true,
        type: "decimal",
      },
    ],
    layout: {
      merges: ["A1:C1"],
      cells: [
        { address: "A1", label: "物料" },
        { address: "B2", field_key: "bom_B2" },
        { address: "C2", formula: "B2*2", result: 4 },
      ],
    },
  };
  const row = {
    ...rows[0],
    values: { bom_B2: 2 },
    editableKeys: ["bom_B2"],
    visibleKeys: ["bom_B2"],
  };
  const ins = await inspectWorkbook(
    await buildWorkbook(spec, [row], secret),
    secret,
  );
  ins.sheet.getCell("B2").value = 3;
  ins.sheet.getCell("C2").value = { formula: "B2*2", result: 999 };
  let [r] = parseImport(ins, spec, [row]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.payload, { bom_B2: 3 });
  assert.deepEqual(r.cachedResults, { C2: 999 });
  ins.sheet.getCell("C2").value = { formula: "B2*3", result: 9 };
  assert.ok(
    parseImport(ins, spec, [row])[0].errors.includes("READONLY_CELL_TAMPERED"),
  );
  ins.sheet.getCell("C2").value = { formula: "B2*2", result: 6 };
  ins.sheet.getCell("K7").value = "cross-zone edit";
  assert.ok(
    parseImport(ins, spec, [row])[0].errors.includes("READONLY_CELL_TAMPERED"),
  );
});
test("1000 filled create rows parse within ten seconds and oversized files fail before loading ExcelJS", async () => {
  const spec: WorkbookSpec = {
    ...list,
    mode: "batch_create",
    columns: [list.columns[1]],
  };
  const empty = {
    sampleId: null,
    sampleCode: null,
    expectedVersion: null,
    editableKeys: ["state"],
    values: {},
  };
  const ins = await inspectWorkbook(
    await buildWorkbook(spec, [empty], secret),
    secret,
  );
  for (let n = 2; n <= 1001; n++) ins.sheet.getCell(n, 1).value = "B";
  const bytes = Buffer.from(await ins.sheet.workbook.xlsx.writeBuffer()),
    start = performance.now();
  const parsed = parseImport(await inspectWorkbook(bytes, secret), spec, [
    empty,
  ]);
  assert.equal(parsed.length, 1000);
  assert.equal(parsed.filter((r) => r.errors.length).length, 0);
  assert.ok(performance.now() - start < 10000);
  await assert.rejects(
    inspectWorkbook(Buffer.alloc(4 * 1024 * 1024 + 1), secret),
    { code: "WORKBOOK_INVALID" },
  );
});
test("food and nonfood BOM templates keep native formulas and unlock the projected zone for each role", async () => {
  const { structuredBomLayout } =
    await import("../cloudfunctions/sencheWarehouse/postgres/excel-layout.mts");
  for (const kind of ["food", "nonfood"] as const) {
    const zones: Set<string>[] = [];
    for (const side of ["buyer", "pricing"] as const) {
      const layout = structuredBomLayout(kind, side);
      const inputs = layout.cells.filter((c) => c.field_key);
      const spec: WorkbookSpec = {
        ...list,
        layout_type: "structured_form",
        layout,
        columns: inputs.map((c) => ({
          column_key: c.field_key!,
          field_key: c.field_key!,
          header_label: c.address,
          is_editable: c.editable,
          type:
            c.input === "number"
              ? "decimal"
              : c.input === "date"
                ? "date"
                : "short_text",
        })),
      };
      const row: WorkbookRow = {
        ...rows[0],
        values: {},
        visibleKeys: inputs.map((c) => c.field_key!),
        editableKeys: inputs.filter((c) => c.editable).map((c) => c.field_key!),
      };
      const ins = await inspectWorkbook(
        await buildWorkbook(spec, [row], secret),
        secret,
      );
      const formulas = layout.cells.filter((c) => c.formula);
      assert.ok(formulas.length >= 80);
      for (const c of formulas)
        assert.equal(
          ins.sheet.getCell(c.address).formula,
          c.formula!.replace(/^=/, ""),
        );
      const unlocked = new Set(
        inputs
          .filter(
            (c) => ins.sheet.getCell(c.address).protection?.locked === false,
          )
          .map((c) => c.address),
      );
      zones.push(unlocked);
      assert.ok(unlocked.size > 10);
      assert.deepEqual(parseImport(ins, spec, [row])[0].errors, []);
    }
    assert.equal(
      [...zones[0]].some((a) => zones[1].has(a)),
      false,
    );
  }
});
test("WPS shared-formula storage must expand to the frozen formula at each cell", async () => {
  const cells = [
    { address: "B2", field_key: "value" },
    { address: "C2", formula: "B2*2" },
    { address: "C3", formula: "B3*2" },
  ];
  const spec: WorkbookSpec = {
    ...list,
    layout_type: "structured_form",
    layout: { cells },
    columns: [
      {
        column_key: "value",
        field_key: "value",
        header_label: "Input",
        is_editable: true,
        type: "decimal",
      },
    ],
  };
  const row = {
    ...rows[0],
    visibleKeys: ["value"],
    editableKeys: ["value"],
    values: { value: 2 },
  };
  const ins = await inspectWorkbook(
    await buildWorkbook(spec, [row], secret),
    secret,
  );
  const ws = ins.sheet;
  ws.fillFormula("C2:C3", "B2*2", [4, 0]);
  const saved = await inspectWorkbook(
    Buffer.from(await ws.workbook.xlsx.writeBuffer()),
    secret,
  );
  assert.equal(saved.sheet.getCell("C3").formula, "B3*2");
  assert.deepEqual(parseImport(saved, spec, [row])[0].errors, []);
  saved.sheet.getCell("C2").value = { formula: "B2*3", result: 6 };
  assert.ok(
    parseImport(saved, spec, [row])[0].errors.includes(
      "READONLY_CELL_TAMPERED",
    ),
  );
  saved.sheet.getCell("C3").value = { sharedFormula: "C3", result: 4 };
  assert.ok(
    parseImport(saved, spec, [row])[0].errors.includes(
      "READONLY_CELL_TAMPERED",
    ),
  );
});
