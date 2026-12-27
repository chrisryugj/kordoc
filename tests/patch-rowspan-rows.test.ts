/**
 * 세로로 합친 묶음 안의 행 더하기·빼기 (patch, HWPX·HWP 같은 시험).
 * "총무과" 칸이 세 행을 덮는 표에 총무과 사업을 한 줄 더하려면 행을 넣고 rowspan 을 4 로 고친다. 이런 편집을 표 전체에서 건너뛰었다.
 * 편집본의 rowspan 이 행 수와 맞으면 합친 칸의 행 수와 높이까지 고치고, 맞지 않으면 까닭을 알리고 원본을 둔다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { docOf, edit, FORMATS, markdownOf, type Format } from "./fixtures/patch-doc.js"
import { cellStarts, ROWSPAN_SKIP } from "../src/roundtrip/row-order.js"

const TABLE = `<table>
<tr><th>부서</th><th>사업</th><th>예산</th></tr>
<tr><td rowspan="3">총무과</td><td>청사 관리</td><td>100</td></tr>
<tr><td>직원 교육</td><td>200</td></tr>
<tr><td>기록물 정리</td><td>300</td></tr>
<tr><td rowspan="2">재무과</td><td>계약 관리</td><td>400</td></tr>
<tr><td>결산 준비</td><td>500</td></tr>
<tr><td>합계</td><td>다섯 사업</td><td>1500</td></tr>
</table>`
const NEW = "<tr><td>민원 안내</td><td>150</td></tr>\n"
const span = (dept: string, from: number, to: number) => (md: string) => md.replace(`rowspan="${from}">${dept}`, `${to > 1 ? `rowspan="${to}"` : ""}>${dept}`).replace("<td >", "<td>")
const before = (text: string, row: string) => (md: string) => md.replace(new RegExp(`(<tr>(?:(?!<tr>).)*${text})`), `${row}$1`)
const without = (text: string) => (md: string) => md.replace(new RegExp(`<tr>(?:(?!<tr>).)*${text}.*\n`), "")
const all = (...steps: Array<(md: string) => string>) => (md: string) => steps.reduce((x, f) => f(x), md)

/** 칸마다 [글, 행, 합친 행 수, 높이] */
async function cellsOf(format: Format, data: Uint8Array): Promise<Array<[string, number, number, number]>> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  return [...xml.matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)].map(([tc]) => {
    const n = (name: string) => Number(new RegExp(`\\b${name}="(\\d+)"`).exec(tc.slice(tc.indexOf("<hp:cellAddr")))![1])
    return [[...tc.matchAll(/<hp:t>([^<]*)/g)].map(m => m[1]).join(""), n("rowAddr"), n("rowSpan"), n("height")]
  })
}

for (const format of FORMATS) describe(`patch: 세로로 합친 묶음 안의 행 (${format})`, () => {
  const same = async (change: (md: string) => string, count = 1) => {
    const r = await edit(format, await docOf(format, TABLE), change)
    assert.deepEqual([r.applied, r.notes, r.back], [count, [], r.want])
    return cellsOf(format, r.data)
  }

  it("묶음 가운데와 끝에 행을 넣는다", async () => {
    await same(all(span("총무과", 3, 4), before("직원 교육", NEW)))
    await same(all(span("총무과", 3, 4), before("기록물 정리", NEW)))
    await same(all(span("총무과", 3, 4), before("재무과", NEW)))
    await same(all(span("총무과", 3, 5), before("기록물 정리", NEW + NEW.replace("민원", "전화"))), 2)
    await same(all(span("총무과", 3, 4), span("재무과", 2, 3), before("직원 교육", NEW), before("합계", NEW.replace("민원", "전화"))), 2)
  })
  it("묶음 안의 행을 뺀다", async () => {
    await same(all(span("총무과", 3, 2), without("직원 교육")))
    await same(all(span("총무과", 3, 1), without("직원 교육"), without("기록물 정리")), 2)
    await same(all(without("재무과"), without("결산 준비")), 2)
  })
  it("묶음을 통째로 더하고, 한 행짜리 묶음도 더한다", async () => {
    const group = `<tr><td rowspan="2">감사과</td><td>자체 감사</td><td>10</td></tr>\n<tr><td>청렴 교육</td><td>20</td></tr>\n`
    await same(before("재무과", group), 2)
    await same(before("합계", group), 2)
    await same(before("합계", `<tr><td rowspan="3">감사과</td><td>자체 감사</td><td>10</td></tr>\n<tr><td>청렴 교육</td><td>20</td></tr>\n<tr><td>감사 결과 공개</td><td>30</td></tr>\n`), 3)
    await same(before("재무과", "<tr><td>감사과</td><td>자체 감사</td><td>10</td></tr>\n"))
  })
  it("행을 넣으면서 같은 묶음의 다른 칸도 고친다", async () => {
    await same(all(span("총무과", 3, 4), before("직원 교육", NEW), md => md.replace("청사 관리", "청사 보수").replace(">총무과", ">행정과")), 3)
  })
  it("합친 칸의 높이는 덮는 행 높이의 합이다", async () => {
    const rows = await same(all(span("총무과", 3, 5), span("재무과", 2, 1), before("직원 교육", NEW + NEW), without("결산 준비")), 3)
    const height = (row: number) => Math.max(...rows.filter(c => c[1] === row && c[2] === 1).map(c => c[3]))
    const [dept] = rows.filter(c => c[0] === "총무과"), [one] = rows.filter(c => c[0] === "재무과")
    assert.deepEqual([dept[2], dept[3]], [5, [1, 2, 3, 4, 5].reduce((sum, r) => sum + height(r), 0)])
    assert.deepEqual([one[1], one[2], one[3]], [6, 1, height(6)])
  })
  it("파서가 뺀 오른쪽 끝 빈 열의 합친 칸도 같이 늘리고 줄인다", async () => {
    // 결재란처럼 넷째 열이 빈 칸이고 그 칸도 두 행을 덮는다
    const src = await docOf(format, `<table><tr><td>직위</td><td>성명</td><td>날짜</td><td></td></tr><tr><td rowspan="2">담당 부서</td><td>주무관</td><td>1일</td><td rowspan="2"></td></tr><tr><td>팀장</td><td>2일</td></tr><tr><td>협조</td><td>과장</td><td>3일</td><td></td></tr></table>`)
    assert.doesNotMatch(await markdownOf(src), /<t[dh][^>]*><\/t[dh]>/)
    for (const [change, rows] of [
      [all(span("담당 부서", 2, 3), before("팀장", "<tr><td>계장</td><td>4일</td></tr>\n")), 3],
      [all(span("담당 부서", 2, 3), before("협조", "<tr><td>계장</td><td>4일</td></tr>\n")), 3],
      [all(span("담당 부서", 2, 1), without("팀장")), 1],
    ] as const) {
      const r = await edit(format, src, change)
      assert.deepEqual([r.applied, r.notes, r.back.replace(/ +/g, " ")], [1, [], rows === 1 ? "| 직위 | 성명 | 날짜 |\n| --- | --- | --- |\n| 담당 부서 | 주무관 | 1일 |\n| 협조 | 과장 | 3일 |" : r.want])
      assert.deepEqual((await cellsOf(format, r.data)).filter(c => c[0] === "" && c[1] === 1).map(c => c[2]), [rows])
    }
  })
  it("rowspan 을 행 수에 맞게 고치지 않은 편집은 알리고 원본을 둔다", async () => {
    const src = await docOf(format, TABLE)
    for (const change of [before("직원 교육", NEW), without("직원 교육"), without("총무과"), all(span("총무과", 3, 5), before("직원 교육", NEW)), all(span("총무과", 3, 4), before("합계", NEW))]) {
      const r = await edit(format, src, change)
      assert.deepEqual([r.applied, r.notes, r.back], [0, [ROWSPAN_SKIP], await markdownOf(src)])
    }
  })
})

describe("cellStarts", () => {
  const cell = (colSpan: number, rowSpan = 1) => ({ colSpan, rowSpan })
  it("위에서 내려온 칸을 건너뛰어 놓는다", () => {
    assert.deepEqual(cellStarts([[cell(1, 2), cell(2)], [cell(1), cell(1)]], 3), [[0, 1], [1, 2]])
    assert.deepEqual(cellStarts([[cell(1), cell(1, 3), cell(1)], [cell(1), cell(1, 2)], [cell(1)]], 3), [[0, 1, 2], [0, 2], [0]])
    assert.deepEqual(cellStarts([[cell(2, 2)], []], 2), [[0], []])
  })
  it("빈 자리, 겹침, 표 밖은 null", () => {
    assert.equal(cellStarts([[cell(1)]], 2), null)
    assert.equal(cellStarts([[cell(1), cell(1, 2), cell(1)], [cell(2)]], 3), null)
    assert.equal(cellStarts([[cell(1, 2), cell(1)]], 2), null)
    assert.equal(cellStarts([[cell(3)]], 2), null)
  })
})
