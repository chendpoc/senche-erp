import { readZipEntries } from "./archive.ts";
import { fail } from "./flow-fields.ts";

const bad = (): never =>
  fail("WORKBOOK_INVALID", "文件结构无效或超出模板处理上限", 400);
export const maxWorkbookBytes = 4 * 1024 * 1024;
const unpackBudget = 40 * 1024 * 1024,
  maxPart = 22 * 1024 * 1024;
function position(address: string) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(address);
  if (!m) return bad();
  const col = [...m[1].toUpperCase()].reduce(
      (n, c) => n * 26 + c.charCodeAt(0) - 64,
      0,
    ),
    row = Number(m[2]);
  if (!row || row > 4096 || col > 384) return bad();
  return [row, col];
}
function area(ref: string) {
  const ranges = ref.trim().split(/\s+/);
  return ranges.reduce((total, range) => {
    const [a, b, ...extra] = range.split(":");
    if (extra.length) return bad();
    const [r1, c1] = position(a),
      [r2, c2] = position(b ?? a);
    return total + (Math.abs(r1 - r2) + 1) * (Math.abs(c1 - c2) + 1);
  }, 0);
}
function inspectXml(name: string, bytes: Buffer) {
  const xml = bytes.toString("utf8");
  if (/<!DOCTYPE|<!ENTITY|(?:^|\s)TargetMode\s*=\s*["']External["']/i.test(xml))
    bad();
  if (name === "xl/workbook.xml") {
    let namedCells = 0;
    for (const match of xml.matchAll(/<(?:\w+:)?definedName(?=\s|>)[^>]*>([^<]*)<\/(?:\w+:)?definedName>/g)) {
      for (const item of match[1].split(",")) {
        const parts = item.split("!");
        if (parts.length !== 2 || (namedCells += area(parts[1])) > 220000) bad();
      }
    }
  }
  if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) return;
  let cells = 0,
    merges = 0,
    expansion = 0;
  for (const item of xml.matchAll(
    /<((?:\w+:)?(?:c|row|dimension|mergeCell|dataValidation|conditionalFormatting|col))(?=[\s/>])([^>]*)>/g,
  )) {
    const tag = item[1].split(":").pop(),
      attrs = item[2];
    if (attrs.length > 8192) bad();
    const val = (key: string) =>
      new RegExp("(?:^|\\s)" + key + "\\s*=\\s*[\"']([^\"']*)[\"']").exec(
        attrs,
      )?.[1];
    if (tag === "c") {
      if (++cells > 250000) return bad();
      if (val("r")) position(val("r")!);
    }
    if (tag === "row" && Number(val("r") ?? 0) > 4096) bad();
    if (tag === "col" && Number(val("max") ?? 0) > 384) bad();
    if (tag === "mergeCell" && ++merges > 800) bad();
    const ref =
      tag === "mergeCell" || tag === "dimension" ? val("ref") : val("sqref");
    if (ref) {
      const count = area(ref);
      if (tag !== "dimension" && (expansion += count) > 350000) bad();
    }
  }
}
// Check actual inflated lengths and potentially expanding worksheet ranges before ExcelJS allocates objects.
export function verifyWorkbookArchive(data: Buffer) {
  try {
    if (data.length < 22 || data.length > maxWorkbookBytes) bad();
    const files = readZipEntries(data);
    const names = Object.keys(files);
    if (names.length < 3 || names.length > 96) bad();
    let budget = unpackBudget;
    for (const name of names) {
      if (
        name.length > 300 ||
        name.includes("..") ||
        name.startsWith("/") ||
        name.includes("\\") ||
        /[\x00-\x1f]/.test(name) ||
        /vbaProject|externalLinks|embeddings|activeX/i.test(name)
      )
        bad();
      const bytes = files[name];
      if (bytes.length > maxPart || bytes.length > budget) bad();
      budget -= bytes.length;
      if (/\.(xml|rels)$/.test(name)) inspectXml(name, Buffer.from(bytes));
    }
    if (!files["[Content_Types].xml"] || !files["xl/workbook.xml"]) bad();
  } catch {
    return bad();
  }
}
