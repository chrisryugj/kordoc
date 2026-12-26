/**
 * 합친 칸이 있는 표의 행 더하기·빼기 (patch, HWPX·HWP 같은 시험).
 * 새 행이 본뜰 행을 바로 위 행으로만 정해, 그 행의 칸 구조가 다르면 표 전체를 건너뛰었다. HWP 는 가로로 합친 칸이 있는 행과 안쪽 표가 든
 * 표를 모두 건너뛰었고, 머리 행 바로 뒤의 새 행은 머리 행 서식을 받았다. 칸 영역(여러 칸에 걸친 테두리)의 행 번호는 HWPX 에서 그대로 남았다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { docOf, edit, FORMATS, markdownOf, type Format } from "./fixtures/patch-doc.js"

const tr = (...cells: string[]) => `<tr>${cells.map(c => { const [text, span] = c.split("|"); return `<td${span ? ` colspan="${span}"` : ""}>${text}</td>` }).join("")}</tr>`
const tbl = (...rows: string[]) => `<table>${rows.join("")}</table>`
const HEAD = tr("사업 실적 표|3"), NAMES = tr("구분", "내용|2"), ROW = tr("협약", "업무협약 체결", "완료")
/** 글이 needle 인 칸의 행 뒤에 행을 넣는다 */
const after = (needle: string, row: string) => (md: string) => md.replace(new RegExp(`(.*${needle}.*\n)`), `$1${row}\n`)

/** 표 영역 목록 [시작 행, 끝 행] */
async function zonesOf(format: Format, data: Uint8Array): Promise<number[][]> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  return [...xml.matchAll(/<hp:cellzone\b[^>]*startRowAddr="(\d+)"[^>]*endRowAddr="(\d+)"/g)].map(m => [+m[1], +m[2]])
}
const withZones = (...zones: Array<[number, number]>) => (xml: string) => xml.replace(/(<hp:tbl\b(?:(?!<hp:tr>)[\s\S])*)(<hp:tr>)/, (_, head: string, row: string) =>
  `${head}<hp:cellzoneList>${zones.map(([a, b]) => `<hp:cellzone startRowAddr="${a}" startColAddr="0" endRowAddr="${b}" endColAddr="1" borderFillIDRef="1"/>`).join("")}</hp:cellzoneList>${row}`)

for (const format of FORMATS) describe(`patch: 합친 칸이 있는 표의 행 (${format})`, () => {
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
    return r
  }

  it("가로로 합친 칸이 있는 행을 본뜬다", async () => {
    const src = await docOf(format, tbl(HEAD, NAMES, ROW))
    await same(src, after("구분", tr("다른 구분", "다른 내용|2")))
    await same(src, after("업무협약", tr("회의", "정기 회의 개최", "진행")))
  })
  it("바로 위 행과 칸 구조가 다르면 구조가 같은 가까운 행을 본뜬다", async () => {
    const src = await docOf(format, tbl(HEAD, NAMES, ROW, tr("비고 줄의 글|3")))
    await same(src, after("비고", tr("회의", "정기 회의 개최", "진행")))
    await same(src, after("업무협약", tr("다른 구분", "다른 내용|2")))
  })
  it("구조가 같은 행이 없으면 넣지 않고 알린다", async () => {
    const src = await docOf(format, tbl(HEAD, NAMES, ROW))
    const r = await edit(format, src, after("업무협약", tr("앞 두 칸|2", "뒤 칸")))
    assert.deepEqual([r.applied, r.notes.length, r.back], [0, 1, await markdownOf(src)])
  })
  it("파서가 뺀 오른쪽 끝 빈 열의 칸은 빈칸으로 둔다", async () => {
    const src = await docOf(format, tbl(tr("사업 실적 표|3"), tr("협약", "업무협약 체결", ""), tr("회의", "정기 회의 개최", "")))
    assert.doesNotMatch(await markdownOf(src), /<td><\/td>/)
    await same(src, after("정기 회의", tr("점검", "현장 점검 실시")))
  })
  it("다른 행에 안쪽 표가 있어도 행을 더하고 뺀다", async () => {
    const src = await docOf(format, tbl(HEAD, ROW, tr("회의", "정기 회의 개최", "진행"), tr(`안쪽 표 ${tbl(tr("가나", "다라"), tr("마바", "사아"))}|3`)))
    assert.match(await markdownOf(src), /<table>[\s\S]*<table>/)
    await same(src, after("정기 회의", tr("점검", "현장 점검 실시", "예정")))
    await same(src, md => md.replace(/.*정기 회의.*\n/, ""))
  })
  it("머리 행 바로 뒤의 새 행은 머리 행이 아니라 자료 행을 본뜬다", async () => {
    const src = await docOf(format, "| 구분 | 내용 |\n| --- | --- |\n| 협약 | 업무협약 체결 |", xml => {
      const bold = /<hp:run charPrIDRef="(\d+)"[^>]*>(?:(?!<\/hp:run>)[\s\S])*?구분/.exec(xml)![1]
      return xml.replace(/<hp:run charPrIDRef="\d+"([^>]*>(?:(?!<\/hp:run>)[\s\S])*?내용)/, `<hp:run charPrIDRef="${bold}"$1`)
    })
    const r = await same(src, md => md.replace("| 협약 |", "| 회의 | 정기 회의 개최 |\n| 협약 |"))
    const look = (text: string) => r.runs.find(t => t.startsWith(text))!.slice(text.length)
    assert.equal(look("정기 회의 개최"), look("업무협약 체결"))
  })
  it("칸 영역의 행 번호를 새 행 순서에 맞춘다", async () => {
    const src = await docOf(format, tbl(HEAD, NAMES, ROW, tr("회의", "정기 회의 개최", "진행"), tr("비고 줄의 글|3")), withZones([0, 0], [2, 3], [4, 4]))
    assert.deepEqual(await zonesOf(format, src), [[0, 0], [2, 3], [4, 4]])
    const zones = async (change: (md: string) => string) => zonesOf(format, (await edit(format, src, change)).data)
    assert.deepEqual(await zones(after("구분", tr("다른 구분", "다른 내용|2"))), [[0, 0], [3, 4], [5, 5]])
    assert.deepEqual(await zones(after("업무협약", tr("점검", "현장 점검 실시", "예정"))), [[0, 0], [2, 4], [5, 5]])
    assert.deepEqual(await zones(after("정기 회의", tr("점검", "현장 점검 실시", "예정"))), [[0, 0], [2, 4], [5, 5]])
    assert.deepEqual(await zones(md => md.replace(/.*업무협약.*\n/, "")), [[0, 0], [2, 2], [3, 3]])
    assert.deepEqual(await zones(md => md.replace(/.*비고 줄.*\n/, "")), [[0, 0], [2, 3]])
  })
})
