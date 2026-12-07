import { inflateRawSync } from "node:zlib";
import { fail } from "./flow-fields.mts";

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
    const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (
      end < 0 ||
      end + 22 > data.length ||
      end + 22 + data.readUInt16LE(end + 20) !== data.length ||
      data.readUInt32LE(end + 4) !== 0
    )
      bad();
    const count = data.readUInt16LE(end + 10),
      dir = data.readUInt32LE(end + 16);
    if (
      count < 3 ||
      count > 96 ||
      end !== dir + data.readUInt32LE(end + 12) ||
      count !== data.readUInt16LE(end + 8)
    )
      bad();
    const names = new Set<string>();
    let offset = dir,
      budget = unpackBudget;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) bad();
      const method = data.readUInt16LE(offset + 10),
        packed = data.readUInt32LE(offset + 20),
        size = data.readUInt32LE(offset + 24),
        local = data.readUInt32LE(offset + 42);
      const nameLen = data.readUInt16LE(offset + 28);
      if (
        nameLen > 300 ||
        !nameLen ||
        offset + 46 + nameLen > end ||
        local + 30 > dir
      )
        bad();
      const name = data.toString("utf8", offset + 46, offset + 46 + nameLen);
      if (
        names.has(name) ||
        name.includes("..") ||
        name.startsWith("/") ||
        name.includes("\\") ||
        /[\x00-\x1f]/.test(name) ||
        /vbaProject|externalLinks|embeddings|activeX/i.test(name)
      )
        bad();
      names.add(name);
      if (
        size > maxPart ||
        size > budget ||
        data.readUInt16LE(offset + 8) & 1 ||
        data.readUInt32LE(local) !== 0x04034b50 ||
        data.readUInt16LE(local + 8) !== method ||
        data.toString(
          "utf8",
          local + 30,
          local + 30 + data.readUInt16LE(local + 26),
        ) !== name
      )
        bad();
      const start =
        local +
        30 +
        data.readUInt16LE(local + 26) +
        data.readUInt16LE(local + 28);
      if (start + packed > dir) bad();
      const compressed = data.subarray(start, start + packed);
      const bytes =
        method === 0
          ? compressed
          : method === 8
            ? inflateRawSync(compressed, { maxOutputLength: Math.max(1, size) })
            : bad();
      if (bytes.length !== size) bad();
      budget -= size;
      if (/\.(xml|rels)$/.test(name)) inspectXml(name, bytes);
      offset +=
        46 +
        nameLen +
        data.readUInt16LE(offset + 30) +
        data.readUInt16LE(offset + 32);
    }
    if (
      offset !== end ||
      !names.has("[Content_Types].xml") ||
      !names.has("xl/workbook.xml")
    )
      bad();
  } catch {
    return bad();
  }
}
