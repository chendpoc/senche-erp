"""Read the XLSX independently of the JavaScript writer using only the standard library."""
import io
import sys
import zipfile
from xml.etree import ElementTree as ET

ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    def part(path):
        return ET.fromstring(archive.read("xl/" + path))
    sheets = part("workbook.xml").findall("x:sheets/x:sheet", ns)
    assert [s.get("name") for s in sheets] == ["样品明细", "导出条件"]
    strings = ["".join(s.itertext()) for s in part("sharedStrings.xml").findall("x:si", ns)]
    assert all("PRIVATE-TRACKING" not in s and "999999" not in s for s in strings)
    def cell(row, address):
        element = row.find(f"x:c[@r='{address}']", ns)
        if element is None:
            return None
        assert element.find("x:f", ns) is None
        a = element.findtext("x:v", None, ns)
        if a is None:
            return None
        if element.get("t") == "s":
            return strings[int(a)]
        return float(a)
    details = part("worksheets/sheet1.xml")
    rows = details.findall("x:sheetData/x:row", ns)
    assert len(rows) == 14
    assert [cell(row, f"A{i}") for i,row in enumerate(rows[1:],2)] == [str(i).zfill(16) for i in range(1,14)]
    first, second = rows[1:3]
    assert cell(first,"B2") == '=HYPERLINK("synthetic")'
    assert cell(second,"B3") == "壶+\né"
    assert cell(first,"D2") == "用品 / 杯"
    assert cell(first,"I2") == "东架、北架"
    assert [cell(first, c+"2") for c in "JKLMNO"] == [5,4,None,None,0,2]
    assert [cell(second, c+"3") for c in "JKLMNO"] == [5,4,1,0,0,2]
    assert cell(first,"H2") == cell(second,"H3") and cell(first,"H2") > 46000
    style = int(first.find("x:c[@r='H2']",ns).get("s"))
    styles = part("styles.xml")
    fmt = styles.find("x:cellXfs",ns)[style].get("numFmtId")
    assert "yyyy" in styles.find(f"x:numFmts/x:numFmt[@numFmtId='{fmt}']",ns).get("formatCode")
    assert details.find("x:sheetViews/x:sheetView/x:pane",ns).get("topLeftCell") == "A2"
    assert details.find("x:autoFilter",ns).get("ref") == "A1:O14"
    params = part("worksheets/sheet2.xml").findall("x:sheetData/x:row",ns)
    conditions = {cell(row,f"A{i}"):cell(row,f"B{i}") for i,row in enumerate(params,1)}
    assert conditions["数据版本"] == 7 and conditions["明细行数"] == 13
    assert conditions["分类"] == "家居" and conditions["在库货架"] == "东架"
