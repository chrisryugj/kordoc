/**
 * 48차 리뷰 HWPX 표 조립 결함 재현: 칸 예산을 칸 하나의 colAddr 로 넘김, 1만 행 넘는 cellAddr 표의 뒤 행 합쳐짐,
 * 음수 cellAddr 칸 글 버림, 같은 주소를 주장한 뒤 칸 글이 중첩표 칸 출력에 가려짐. 입력은 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { buildTable, MAX_TABLE_CELLS } from "../src/table/builder.js"
import type { CellContext } from "../src/types.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const sec = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`
const p = (inner: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const cellXml = (inner: string, col: number, row: number) => `<hp:tc borderFillIDRef="1"><hp:subList>${inner}</hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`
const tbl = (rows: string[]) => `<hp:tbl id="1" rowCnt="${rows.length}" colCnt="2"><hp:pos treatAsChar="0"/>${rows.map(r => `<hp:tr>${r}</hp:tr>`).join("")}</hp:tbl>`

async function makeHwpx(sectionXml: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", sectionXml)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

const cell = (text: string, colAddr: number, rowAddr: number, rowSpan = 1): CellContext => ({ text, colSpan: 1, rowSpan, colAddr, rowAddr })

describe("cellAddr 표 칸 예산", () => {
  it("칸 하나의 colAddr 199 가 2만 행 1열 표를 칸 예산(200만)보다 큰 격자로 만들지 않는다", () => {
    const N = 20_000
    const rows: CellContext[][] = []
    for (let r = 0; r < N; r++) rows.push([cell(r === N - 1 ? "끝" : `${r}`, r === N - 1 ? 199 : 0, r)])
    const tb = buildTable(rows)
    assert.ok(tb.rows * tb.cols <= MAX_TABLE_CELLS, `격자 ${tb.rows}×${tb.cols} = ${tb.rows * tb.cols} 칸 (예산 ${MAX_TABLE_CELLS})`)
    // 행을 잘라 맞추지 않는다: 모든 행과 끝 칸 글이 남는다(넘는 열은 마지막 열로)
    assert.equal(tb.rows, N)
    assert.equal(tb.cells[N - 2][0].text, `${N - 2}`)
    assert.equal(tb.cells[N - 1][tb.cols - 1].text, "끝")
  })

  it("1만 행 넘는 표에서 빈 tr 하나가 빠져도 뒤 행이 마지막 칸 글로 합쳐지지 않는다", () => {
    // 12,000행 2열. 4999행 칸이 rowSpan 2 라 5000행은 통째로 덮였고 그 빈 tr 이 빠진 입력 (builder 주석 ① 이 다루는 꼴)
    const N = 12_000
    const rows: CellContext[][] = []
    for (let r = 0; r < N; r++) {
      if (r === 5000) continue
      const rs = r === 4999 ? 2 : 1
      rows.push([cell(`r${r}c0`, 0, r, rs), cell(`r${r}c1`, 1, r, rs)])
    }
    const tb = buildTable(rows)
    assert.equal(tb.rows, N)
    assert.equal(tb.cells[N - 1][0].text, `r${N - 1}c0`)
    assert.equal(tb.cells[9999][0].text, "r9999c0")
  })

  it("1만 행 넘는 표의 칸 하나가 큰 rowAddr 를 가져도 나머지 행 구조를 지킨다", () => {
    const N = 12_000
    const rows: CellContext[][] = []
    for (let r = 0; r < N; r++) rows.push([cell(`r${r}`, 0, r === 3 ? 65_535 : r)])
    const tb = buildTable(rows)
    assert.ok(tb.rows >= N - 1, `행 수 ${tb.rows}`)
    assert.equal(tb.cells[N - 1][0].text, `r${N - 1}`)
    assert.ok(tb.cells.some(row => row[0].text === "r3"), "큰 rowAddr 칸 글도 남는다")
  })
})

describe("cellAddr 표 칸 글 보존", () => {
  it("음수 cellAddr 칸 글을 버리지 않고 자기 행 빈 칸에 둔다", async () => {
    const rows = [cellXml(p(t("머리")), 0, 0) + cellXml(p(t("값")), 1, 0), cellXml(p(t("음수 주소 칸 글")), -1, 1) + cellXml(p(t("오른쪽")), 1, 1)]
    const r = await parseHwpxDocument(await makeHwpx(sec(p(tbl(rows)))), { layoutTables: "keep" })
    const tb = r.blocks.find(b => b.type === "table")!.table!
    assert.equal(tb.cells[1][0].text, "음수 주소 칸 글")
    assert.equal(tb.cells[1][1].text, "오른쪽")
  })

  it("같은 주소를 주장한 뒤 칸 글이 중첩표를 품은 주인 칸 출력에서 사라지지 않는다", async () => {
    const nested = `<hp:tbl id="2" rowCnt="1" colCnt="2"><hp:pos treatAsChar="0"/><hp:tr>${cellXml(p(t("주인표A")), 0, 0)}${cellXml(p(t("주인표B")), 1, 0)}</hp:tr></hp:tbl>`
    const rows = [cellXml(p(nested), 0, 0) + cellXml(p(t("B")), 1, 0), cellXml(p(t("겹친 칸 글")), 0, 0) + cellXml(p(t("D")), 1, 1)]
    for (const tableFormat of [undefined, "html"] as const) {
      const r = await parseHwpxDocument(await makeHwpx(sec(p(tbl(rows)))), { layoutTables: "keep", tableFormat })
      assert.ok(r.markdown.includes("겹친 칸 글") && r.markdown.includes("주인표A"), `마크다운:\n${r.markdown}`)
      const owner = r.blocks.find(b => b.type === "table")!.table!.cells[0][0]
      assert.deepEqual(owner.blocks?.map(b => b.type === "table" ? "table" : b.text), ["table", "겹친 칸 글"])
    }
  })
})
