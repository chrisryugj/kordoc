/** XLSX HYPERLINK("주소", 글) 수식 칸: 주소는 시트 <hyperlinks> 가 아니라 수식에만 있다 → 칸 하이퍼링크와 같은 "[글](주소)" */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { hyperlinkFormula } from "../src/xlsx/sheet-links.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { budget } from "./time-budget.js"

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
/** 수식 칸: value 가 undefined 면 계산한 적 없는 칸(<v> 없음) */
const formulaCell = (ref: string, formula: string, value?: string) =>
  `<c r="${ref}"${value === undefined ? "" : ' t="str"'}><f>${esc(formula)}</f>${value === undefined ? "" : `<v>${esc(value)}</v>`}</c>`

/** A열 글, B열 수식 칸 → B열 칸 글 */
async function column(cells: string[], tail?: string, files?: Record<string, string>): Promise<string[]> {
  const rows = `<row r="1">${inlineCell("A1", "구분")}${inlineCell("B1", "링크")}</row>`
    + cells.map((c, i) => `<row r="${i + 2}">${inlineCell(`A${i + 2}`, "가")}${c}</row>`).join("")
  const r = await parse(await makeXlsx([{ name: "S", rows, tail }], { files }))
  assert.ok(r.success, r.success ? "" : r.error)
  const table = r.success ? r.blocks.find(b => b.type === "table")?.table : undefined
  assert.ok(table)
  return table.cells.slice(1).map(row => row[1].text)
}

describe("XLSX HYPERLINK 수식", () => {
  it("저장된 결과 글에 수식의 주소를 입힌다", async () => {
    assert.deepEqual(await column([
      formulaCell("B2", 'HYPERLINK("https://example.com/a?x=1&y=2","누리집")', "누리집"),
      formulaCell("B3", 'HYPERLINK("https://example.com/b")', "https://example.com/b"),
      formulaCell("B4", 'hyperlink( "mailto:kim@example.com" , A4&"님(담당)" )', "가님(담당)"),
      formulaCell("B5", 'HYPERLINK("https://example.com/c","[1] $5")', "[1] $5"),
    ]), [
      "[누리집](https://example.com/a?x=1&y=2)",
      "[https://example.com/b](https://example.com/b)",
      "[가님(담당)](mailto:kim@example.com)",
      "[&#91;1&#93; \\$5](https://example.com/c)",
    ])
  })

  it("계산한 적 없는 칸도 보이는 글이 상수면 링크로, 셈해야 하면 종전처럼 수식 글", async () => {
    assert.deepEqual(await column([
      formulaCell("B2", 'HYPERLINK("https://example.com/a","자료 ""1""")'),
      formulaCell("B3", 'HYPERLINK("https://example.com/b")'),
    ]), ['[자료 "1"](https://example.com/a)', "[https://example.com/b](https://example.com/b)"])
    assert.deepEqual(await column([formulaCell("B2", 'HYPERLINK("https://example.com/a",A2)')]), ['=HYPERLINK("https://example.com/a",A2)'])
  })

  it("주소를 모르거나 허용하지 않는 주소·이 문서 안 위치면 글만", async () => {
    assert.deepEqual(await column([
      formulaCell("B2", 'HYPERLINK(A2,"셀 참조")', "셀 참조"),
      formulaCell("B3", 'HYPERLINK("https://example.com/"&A3,"이어 붙인 주소")', "이어 붙인 주소"),
      formulaCell("B4", 'HYPERLINK("javascript:alert(1)","나쁜 주소")', "나쁜 주소"),
      formulaCell("B5", `HYPERLINK("#'둘째 시트'!A1","안쪽")`, "안쪽"),
      formulaCell("B6", 'HYPERLINK("https://example.com/a","가")&"나"', "가나"),
      formulaCell("B7", 'IF(A7="","",HYPERLINK("https://example.com/a","가"))', "가"),
      formulaCell("B8", 'HYPERLINK("https://example.com/a","")', ""),
    ]), ["셀 참조", "이어 붙인 주소", "나쁜 주소", "안쪽", "가나", "가", ""])
  })

  it("칸에 건 하이퍼링크가 있으면 그것을 쓰고, 다른 칸의 수식 링크와 함께 낸다", async () => {
    const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
    assert.deepEqual(await column([
      formulaCell("B2", 'HYPERLINK("https://example.com/formula","가")', "가"),
      formulaCell("B3", 'HYPERLINK("https://example.com/formula","나")', "나"),
    ], `<hyperlinks><hyperlink ref="B2" r:id="h1"/></hyperlinks>`, {
      "xl/worksheets/_rels/sheet1.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h1" Type="${rel}" Target="https://example.com/cell" TargetMode="External"/></Relationships>`,
    }), ["[가](https://example.com/cell)", "[나](https://example.com/formula)"])
  })

  it("닫히지 않은 따옴표·괄호가 길게 이어져도 바로 끝난다", () => {
    const t = performance.now()
    for (const tail of ['"'.repeat(200_001), "(".repeat(200_000), ")".repeat(200_000), " ".repeat(200_000)]) {
      hyperlinkFormula(`HYPERLINK("${tail}`)
      hyperlinkFormula(`HYPERLINK("https://example.com/",${tail})`)
      hyperlinkFormula(" ".repeat(200_000) + tail)
    }
    const ms = performance.now() - t
    assert.ok(ms < budget(1000), `${ms.toFixed(0)}ms`)
  })
})
