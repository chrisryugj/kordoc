/**
 * 여러 칸을 고르고 건 하이퍼링크는 범위 하나로 저장된다(ECMA-376 §18.3.1.47 hyperlink 의 ref="A2:A4", [MS-XLS] 2.4.140 HLink 의 ref8).
 * 종전엔 왼쪽 위 칸에만 입혀 나머지 칸의 주소가 경고 없이 빠졌다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { linkSheetCells } from "../src/xlsx/sheet-links.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const sheet = (rows: string[][]) => new Map(rows.map((r, i) => [i, [...r]]))

describe("범위에 건 칸 하이퍼링크", () => {
  it("XLSX: 범위 안 글 있는 칸마다 링크, 범위 밖과 빈 칸은 그대로", async () => {
    const rows = ["", "가", "나", "다", "라"].map((t, i) => `<row r="${i + 1}">${inlineCell(`A${i + 1}`, t || "이름")}${i === 2 ? "" : inlineCell(`B${i + 1}`, `b${i}`)}</row>`).join("")
    const buf = await makeXlsx([{ name: "S", rows, tail: `<hyperlinks><hyperlink ref="A2:B4" r:id="rId1"/></hyperlinks>` }], {
      files: { "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>` },
    })
    const r = await parse(Uint8Array.from(buf).buffer)
    if (!r.success) assert.fail(r.error)
    assert.deepEqual([...r.markdown.matchAll(/\[([^\]]+)\]\(https:\/\/example\.com\/\)/g)].map(m => m[1]), ["가", "b1", "나", "다", "b3"])
  })

  it("같은 칸에 걸린 링크가 둘이면 먼저 적힌 것, 뒤집힌 범위는 첫 칸만", () => {
    const rows = sheet([["가", "나"], ["다", "라"]])
    linkSheetCells(rows, [{ row: 0, col: 1, target: "https://one.example/" }, { row: 0, col: 0, endRow: 0, endCol: 1, target: "https://two.example/" }, { row: 1, col: 1, endRow: 0, endCol: 0, target: "https://three.example/" }])
    assert.deepEqual([...rows.values()], [["[가](https://two.example/)", "[나](https://one.example/)"], ["다", "[라](https://three.example/)"]])
  })

  it("시트 전체에 건 링크 수천 개도 상한 안에서 끝나고, 상한 뒤 링크는 왼쪽 위 칸에 남는다", () => {
    const rows = sheet(Array.from({ length: 2_000 }, () => Array(50).fill("")))
    rows.get(1_999)![49] = "끝"
    const whole = { row: 0, col: 0, endRow: 1_048_575, endCol: 16_383, target: "https://example.com/" }
    assert.equal(linkSheetCells(rows, [...Array(20_000).fill({ ...whole, row: 5, endCol: 48 }), { ...whole, row: 1_999, col: 49 }]), 1)
    assert.equal(rows.get(1_999)![49], "[끝](https://example.com/)")
  })

  it("시트 행 수와 같은 높이의 범위 링크가 많아도 상한 뒤에는 행을 훑지 않는다", () => {
    let reads = 0
    class CountedRows extends Map<number, string[]> {
      get(k: number) { reads++; return super.get(k) }
    }
    const rows = new CountedRows(Array.from({ length: 5_000 }, (_, i) => [i, [""]] as [number, string[]]))
    linkSheetCells(rows, Array(5_000).fill({ row: 0, col: 0, endRow: 4_999, endCol: 0, target: "https://example.com/" }))
    assert.ok(reads < 4_100_000, `행 읽기 ${reads}번`) // 상한이 없으면 2,500만 번이 넘는다
  })

  it("긴 주소 하나가 칸마다 되풀이되는 글자 수에 상한이 있다", () => {
    const rows = sheet(Array.from({ length: 20_000 }, () => ["값"]))
    linkSheetCells(rows, [{ row: 0, col: 0, endRow: 1_048_575, endCol: 0, target: `https://example.com/${"a".repeat(10_000)}` }])
    const total = [...rows.values()].reduce((n, r) => n + r[0].length, 0)
    assert.ok(total < 5_000_000, `${total}자`)
    // 주소가 짧아도 칸마다 같은 긴 공유 문자열이면 칸 글의 사본이 쌓인다
    const shared = "긴".repeat(100_000)
    const long = sheet(Array.from({ length: 5_000 }, () => [shared]))
    assert.ok(linkSheetCells(long, [{ row: 0, col: 0, endRow: 4_999, endCol: 0, target: "https://example.com/" }]) < 50)
  })
})
