/** 서식 채우기: 쌍점 없는 서명란 줄("신청인            (서명 또는 인)")은 이름표와 날인 표시 사이가 값 자리다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { extractFormSchema, fillForm, markdownToHwpx, parse } from "../src/index.js"
import { signSlot } from "../src/form/match.js"
import { processChartRows } from "../src/form/process-chart.js"
import { budget, stopwatch } from "./time-budget.js"

const sp = (n: number): string => " ".repeat(n)

/** 문단 글을 줄마다 (원본 공백 그대로) */
async function lines(buf: ArrayBuffer | Uint8Array): Promise<string[]> {
  const s = await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
  return [...s.matchAll(/<hp:p [^>]*>((?:(?!<hp:p [^>]*>|<\/hp:p>)[\s\S])*)<\/hp:p>/g)].map(p => [...p[1].matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map(m => m[1]).join("")).filter(t => t.trim())
}
/** 문단 글을 원하는 글로 바꾼 HWPX: 마크다운은 넓은 빈칸을 한 칸으로 줄인다 */
async function doc(md: string, swap: Record<string, string>): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx(md))
  let s = await z.file("Contents/section0.xml")!.async("string")
  for (const [a, b] of Object.entries(swap)) { assert.ok(s.includes(a), a); s = s.replaceAll(a, b) }
  z.file("Contents/section0.xml", s)
  return z.generateAsync({ type: "uint8array" })
}
async function both(buf: Uint8Array, values: Record<string, string | string[]>) {
  const hx = await fillForm(Buffer.from(buf), values, "hwpx-preserve"), md = await fillForm(Buffer.from(buf), values, "markdown")
  return { hx: await lines(hx.output as ArrayBuffer), md: (md.output as string), unmatched: [hx.fill.unmatched, md.fill.unmatched], filled: hx.fill.filled }
}

describe("서명란 줄 채우기", () => {
  it("이름표와 날인 표시 사이에 적고 줄 폭을 지킨다", async () => {
    const r = await both(await doc("가가가", { 가가가: `${sp(20)}신청인${sp(20)}(서명 또는 인)` }), { 신청인: "홍길동" })
    assert.deepEqual(r.hx, [`${sp(20)}신청인  홍길동${sp(12)}(서명 또는 인)`])
    assert.match(r.md, /신청인 +홍길동 +\(서명 또는 인\)/)
    assert.deepEqual(r.unmatched, [[], []])
  })

  it("여러 줄이 든 칸에서도 그 줄만 바꾼다", async () => {
    const buf = await doc("| 구분 | 내용 |\n| --- | --- |\n| 위와 같이 신청합니다.<br>나나나<br>산림청장 귀하 | 비고 |", { 나나나: `신 청 인${sp(16)}(서명 또는 인)` })
    const r = await both(buf, { 신청인: "홍길동" })
    assert.ok(r.hx.includes(`신 청 인  홍길동${sp(8)}(서명 또는 인)`), JSON.stringify(r.hx))
    assert.ok(r.hx.includes("산림청장 귀하") && r.hx.includes("위와 같이 신청합니다."))
    assert.match(r.md, /신 청 인 +홍길동 +\(서명 또는 인\)/)
    assert.deepEqual(r.unmatched, [[], []])
  })

  it("좁은 빈칸·괄호 설명·앞의 날짜 자리를 받는다", async () => {
    const one = async (line: string, values: Record<string, string>): Promise<string> => (await both(await doc("가가가", { 가가가: line }), values)).hx[0]
    assert.equal(await one("사업자 (인)", { 사업자: "홍길동" }), "사업자 홍길동 (인)")
    assert.equal(await one(`출원인(대리인)${sp(12)}(서명 또는 인)`, { 출원인: "홍길동" }), `출원인(대리인)  홍길동${sp(4)}(서명 또는 인)`)
    assert.equal(await one(`년   월   일   신청인${sp(12)}(인)`, { 신청인: "홍길동" }), `년   월   일   신청인  홍길동${sp(4)}(인)`)
    assert.equal(await one(`작 성 자    성명${sp(12)}(서명)`, { "작성자 성명": "홍길동" }), `작 성 자    성명  홍길동${sp(4)}(서명)`)
  })

  it("이름이 꼭 같을 때만 적는다", async () => {
    for (const key of ["성명", "신청", "신청인명"]) {
      const r = await both(await doc("가가가", { 가가가: `신청인${sp(12)}(서명)` }), { [key]: "홍길동" })
      assert.deepEqual(r.hx, [`신청인${sp(12)}(서명)`], key)
      assert.deepEqual(r.unmatched, [[key], [key]])
    }
  })

  it("배열 값은 줄 차례로 적는다", async () => {
    const buf = await doc("가가가\n\n나나나", { 가가가: `위원${sp(10)}(인)`, 나나나: `위원${sp(10)}(인)` })
    const r = await both(buf, { 위원: ["홍길동", "김가온"] })
    assert.deepEqual(r.hx, [`위원  홍길동${sp(2)}(인)`, `위원  김가온${sp(2)}(인)`])
  })

  it("이름표 칸이 넓은 끝 칸이면 날인 표시 뒤가 아니라 앞에 적는다", async () => {
    const html = "<table><tr><td>구분</td><td>내용</td><td>비고</td></tr><tr><td>1</td><td colspan=\"2\">가가가</td></tr></table>"
    for (const key of ["관계인", "관계인 (서명)"]) {
      const r = await both(await doc(html, { 가가가: `관계인${sp(12)}(서명)` }), { [key]: "홍길동" })
      assert.ok(r.hx.includes(`관계인  홍길동${sp(4)}(서명)`), JSON.stringify(r.hx))
      assert.match(r.md, /관계인 +홍길동 +\(서명\)/)
      assert.deepEqual(r.unmatched, [[], []])
    }
  })

  it("옆 칸에 값을 적은 이름표 칸에는 또 적지 않는다", async () => {
    const beside = await both(await doc("| 성명 | 비고 |\n| --- | --- |\n| 가가가 |  |", { 가가가: "확인자 (서명)" }), { 확인자: "홍길동" })
    assert.equal(beside.hx.filter(l => l.includes("홍길동")).length, 1, JSON.stringify(beside.hx))
    assert.ok(beside.hx.includes("확인자 (서명)") && beside.hx.includes("홍길동"))
  })

  it("값은 이름표 글자 모양으로 적는다 (빈칸이 날인 표시의 작은 회색 글자일 때)", async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx("**신청인** (서명 또는 인)"))
    let s = await z.file("Contents/section0.xml")!.async("string")
    s = s.replace(" (서명 또는 인)", `${sp(14)}(서명 또는 인)`)
    z.file("Contents/section0.xml", s)
    const r = await fillForm(Buffer.from(await z.generateAsync({ type: "uint8array" })), { 신청인: "홍길동" }, "hwpx-preserve")
    const out = await (await JSZip.loadAsync(r.output as ArrayBuffer)).file("Contents/section0.xml")!.async("string")
    assert.match(out, /<hp:t>신청인 {2}홍길동<\/hp:t>/)
    assert.match(out, /<hp:t> {6}\(서명 또는 인\)<\/hp:t>/)
  })

  it("서명란 이름표를 빈 항목으로 알린다", async () => {
    const p = await parse(Buffer.from(await doc("가가가\n\n| 구분 | 내용 |\n| --- | --- |\n| 위와 같이 신고합니다.<br>나나나 | 비고 |", { 가가가: `신청인${sp(12)}(서명)`, 나나나: `신고인${sp(12)}(인)` })))
    assert.ok(p.success)
    const f = extractFormSchema(p.blocks).fields.filter(x => /신청인|신고인/.test(x.label)).map(x => [x.label, x.empty])
    assert.deepEqual(f, [["신청인", true], ["신고인", true]])
  })
})

describe("signSlot", () => {
  it("쌍점이 있거나 빈칸이 없거나 날인 표시가 끝이 아니면 보지 않는다", () => {
    for (const t of ["신청인: (인)", "기록자(서명 또는 인)", "신청인   (서명 또는 인) 귀하", "(서명 또는 인)", "", `${"가".repeat(30)}   (인)`]) assert.equal(signSlot(t), undefined, t)
    assert.deepEqual(signSlot("신청인   (인) "), { label: "신청인", start: 3, end: 6 })
  })
  it("빈칸이 아주 길어도 빠르다", () => {
    const took = stopwatch()
    signSlot(sp(200_000) + "(인)"); signSlot(`신청인${sp(200_000)}`); signSlot("(".repeat(200_000))
    assert.ok(took() < budget(2000))
  })
})

describe("화살표 없는 처리 절차 그림", () => {
  it("처리기관 칸이 둘 이상인 역할 행과 그 위 상자 행은 적는 칸이 아니다", () => {
    const rows = [["첨부서류", "계약서"], ["신고서 작성", "", "접 수", "", "검 토"], ["신고인", "", "처리기관 (시ㆍ도)", "", "처리기관 (시ㆍ도)"], ["210mm×297mm"]]
    assert.deepEqual([...processChartRows(rows)].sort(), [1, 2])
    assert.deepEqual([...processChartRows([["신청인", ""], ["처리기관", ""]])], [])
  })
})
