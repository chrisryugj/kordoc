/**
 * 큰 표·긴 문단의 채우기와 칸 찾기: 넣는 값 수와 상관없이 칸마다 표 전체를 다시 훑어(오른쪽 끝 칸 판정이 부를 때마다 열 수를 다시 셈,
 * 행 머리 찾기도 같은 꼴) 칸 수의 제곱이었다. 3만 칸 명부 표 하나에 2초, 12만 칸에 70초. 한 문단의 run 마다 문단 처음부터 run 을 다시
 * 세던 것, 긴 병합 칸 옆에서 행마다 위로 거슬러 오르던 것, require_unique 가 겹친 키마다 입력 전체를 다시 정규화하던 것도 같다.
 * 결과는 종전과 같다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillHwpx } from "../src/form/filler-hwpx.js"
import { extractFormFields } from "../src/form/recognize.js"
import { fillWithUniqueGuard } from "../src/form/match.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { previewTextFromBlocks } from "../src/roundtrip/preview-text.js"
import { markdownToHwpx } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const P = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
const HEADER = `<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:charProperties itemCnt="2"><hh:charPr id="0" height="1000"/>`
  + `<hh:charPr id="1" height="1000"><hh:supscript/></hh:charPr></hh:charProperties></hh:head>`

function tc(row: number, col: number, text: string, rowSpan = 1, colSpan = 1): string {
  const run = text ? `<hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run>` : `<hp:run charPrIDRef="0"/>`
  return `<hp:tc name="" borderFillIDRef="0"><hp:subList id="">${P}${run}</hp:p></hp:subList>`
    + `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/><hp:cellSz width="2000" height="500"/></hp:tc>`
}

async function sectionHwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/header.xml", HEADER)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}
const makeHwpx = (rows: string[][]): Promise<ArrayBuffer> =>
  sectionHwpx(`${P}<hp:run charPrIDRef="0"><hp:tbl>${rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")}</hp:tbl></hp:run></hp:p>`)

const textsOf = async (b: ArrayBuffer): Promise<string[]> =>
  [...(await (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("text")).matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(m => m[1])

/** 6열 명부: 머리 행 아래 n 행 */
const roster = (n: number): string[][] => [
  ["번호", "이름", "부서", "전화", "주소", "비고"].map((t, c) => tc(0, c, t)),
  ...Array.from({ length: n }, (_, i) => [String(i + 1), `홍길${i}`, i % 2 ? "예산과" : "집행과", `010-1000-${1000 + i}`, `가온시 한빛로 ${i}`, ""].map((t, c) => tc(i + 1, c, t))),
]
/** 「인적사항」(2행) 옆 「성명」·「주소」 묶음 n 번 */
const rowHeads = (n: number): string[][] => Array.from({ length: n }, (_, g) => [
  [tc(g * 2, 0, "인적사항", 2), tc(g * 2, 1, "성명")], [tc(g * 2 + 1, 1, "주소")],
]).flat()

/** 8배 크기에 시간 32배 미만(제곱이면 64배). 작은 쪽이 잡음에 묻히게 빠르면 0.2초를 바닥으로 */
async function assertNotQuadratic<T>(small: T, big: T, run: (x: T) => unknown): Promise<void> {
  const time = async (x: T): Promise<number> => {
    let best = Infinity
    for (let k = 0; k < 3; k++) { const t0 = performance.now(); await run(x); best = Math.min(best, performance.now() - t0) }
    return best
  }
  await time(small)
  const a = await time(small), b = await time(big)
  assert.ok(b < Math.max(200, a * 32), `작은 것 ${a.toFixed(1)}ms, 8배 ${b.toFixed(1)}ms`)
}

describe("fillHwpx: 큰 표", () => {
  it("칸마다 표 전체를 다시 훑지 않는다", async () => {
    await assertNotQuadratic(await makeHwpx(roster(500)), await makeHwpx(roster(4000)), b => fillHwpx(b, { "없는 칸 이름": "값" }))
  })

  it("행 머리 묶음이 많은 표에서 묶음마다 다른 묶음을 다 훑지 않는다", async () => {
    await assertNotQuadratic(await makeHwpx(rowHeads(500)), await makeHwpx(rowHeads(4000)), b => fillHwpx(b, { 성명: "김가온" }))
  })

  it("한 문단에 run 이 많아도 run 마다 문단 처음부터 다시 세지 않는다", async () => {
    // 글자마다 글자 모양이 갈린 문단. 표 뒤에 글이 딸린 문단(표 XML 까지 다시 셈)도 같은 길이다
    const para = (n: number): Promise<ArrayBuffer> => sectionHwpx(P + `<hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>1)</hp:t></hp:run>`.repeat(n) + `</hp:p>`)
    await assertNotQuadratic(await para(500), await para(4000), b => fillHwpx(b, { "없는 칸 이름": "값" }))
  })

  it("큰 명부 표도 머리 아래 첫 행(한 값)·행마다(여러 값) 채운다", async () => {
    const src = await makeHwpx(roster(300))
    const one = await fillHwpx(src, { 비고: "확인" })
    assert.deepEqual(one.filled.map(f => [f.label, f.value, f.target?.row, f.target?.col]), [["비고", "확인", 1, 5]])
    const many = await fillHwpx(src, { 비고: Array.from({ length: 300 }, (_, i) => `메모${i}`) })
    assert.equal(many.filled.length, 300)
    assert.deepEqual(many.unmatched, [])
    assert.deepEqual(many.filled[299].target, { table: 0, row: 300, col: 5 })
    const texts = await textsOf(many.buffer)
    assert.equal(texts.filter(t => t.startsWith("메모")).length, 300)
  })

  it("행 머리(여러 행) 옆 오른쪽 끝 이름 칸이 되풀이되는 표: 묶음마다 이름 뒤에 값을 적는다", async () => {
    const r = await fillHwpx(await makeHwpx(rowHeads(200)), { 성명: Array.from({ length: 200 }, (_, i) => `이름${i}`), 주소: ["가온시"] })
    assert.equal(r.filled.filter(f => f.key === "성명").length, 200)
    assert.deepEqual(r.filled.filter(f => f.key === "주소").map(f => f.target), [{ table: 0, row: 1, col: 1 }])
    const texts = await textsOf(r.buffer)
    assert.equal(texts[1], "성명 이름0")
    assert.equal(texts[2], "주소 가온시")
    assert.equal(texts[texts.length - 2], "성명 이름199")
    assert.equal(texts[texts.length - 1], "주소", "값이 다 쓰인 뒤의 칸은 그대로")
  })

  it("행 머리가 없는(왼쪽이 한 칸짜리) 오른쪽 끝 이름 칸에는 쓰지 않는다", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => [tc(i, 0, "구분"), tc(i, 1, "성명")])
    const r = await fillHwpx(await makeHwpx(rows), { 성명: ["김하늘"] })
    assert.ok(!(await textsOf(r.buffer)).some(t => t.includes("김하늘")))
  })

  it("칸이 겹친 표는 문서에서 앞선 칸을 행 머리로 본다", async () => {
    // 「인적사항」이 3행에 걸치는데 둘째 행에 「구분」 칸이 겹쳐 놓였다. 「주소」 왼쪽은 둘 다 덮고 앞선 것은 「인적사항」이다
    const rows = [[tc(0, 0, "인적사항", 3), tc(0, 1, "성명")], [tc(1, 0, "구분"), tc(1, 1, "주소")], [tc(2, 1, "연락처")]]
    const r = await fillHwpx(await makeHwpx(rows), { 주소: "가온시", 연락처: "010-0000-0000" })
    assert.deepEqual(await textsOf(r.buffer), ["인적사항", "성명", "구분", "주소 가온시", "연락처 010-0000-0000"])
  })

  it("여러 행에 걸친 이름표 + 여러 값: 이름표가 걸친 행마다 차례로, 칸 좌표는 그 행", async () => {
    const n = 120
    const rows = [[tc(0, 0, "유효기간", n), tc(0, 1, "")], ...Array.from({ length: n - 1 }, (_, i) => [tc(i + 1, 1, "")])]
    const r = await fillHwpx(await makeHwpx(rows), { 유효기간: Array.from({ length: n }, (_, i) => `기간${i}`) })
    assert.equal(r.filled.length, n)
    assert.deepEqual(r.filled.map(f => f.target?.row), Array.from({ length: n }, (_, i) => i))
    assert.deepEqual(r.filled[n - 1], { label: "유효기간", value: `기간${n - 1}`, row: n - 1, col: 0, key: "유효기간", target: { table: 0, row: n - 1, col: 1 } })
  })
})

describe("칸 찾기·require_unique: 큰 입력", () => {
  /** 왼쪽 칸 하나가 n 행에 걸친 2열 표 */
  const tall = (n: number): IRBlock[] => [{ type: "table", table: {
    rows: n, cols: 2, hasHeader: false,
    cells: Array.from({ length: n }, (_, r) => [{ text: r === 0 ? "인적사항" : "", rowSpan: r === 0 ? n : 1, colSpan: 1 }, { text: r % 2 ? "성명" : "주소", rowSpan: 1, colSpan: 1 }]),
  } }]

  it("긴 병합 칸 옆에서 행마다 위로 거슬러 오르지 않는다", async () => {
    await assertNotQuadratic(tall(4000), tall(32000), b => extractFormFields(b))
    const f = extractFormFields(tall(5)).fields
    assert.deepEqual(f.map(x => [x.label, x.row, x.col]), [["주소", 0, 1], ["성명", 1, 1], ["주소", 2, 1], ["성명", 3, 1], ["주소", 4, 1]])
  })

  it("require_unique 는 겹친 키마다 입력 전체를 다시 보지 않는다", async () => {
    const input = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`항목 이름 ${i}`, "값"]))
    const run = (v: Record<string, unknown>): { filled: Array<{ key: string; label: string }> } => ({ filled: Object.keys(v).flatMap(l => [0, 1].map(() => ({ key: l.replace(/\s/g, ""), label: l }))) })
    await assertNotQuadratic(input(500), input(4000), v => fillWithUniqueGuard(v, run))
    assert.deepEqual((await fillWithUniqueGuard({ "성 명": "가", 주소: ["나", "다"] }, run)).rejected, ["성 명"], "배열 값은 여러 곳이 정상이다")
  })
})

describe("미리보기 글(PrvText) 다시 쓰기", () => {
  it("글만 읽는 길로 만들어도 문서를 다 읽은 것과 같은 글이고, 쪽과 마크다운은 만들지 않는다", async () => {
    const md = "# 제목\n\n본문 문단 **굵게** $x^2$\n\n| 성명 | 값 | 비고 |\n| --- | --- | --- |\n| 주소 |  | a &lt; b |\n\n<table>\n<tr><td colspan=\"2\">병합 칸</td></tr>\n<tr><td>연락처</td><td></td></tr>\n</table>\n\n- 목록 하나\n"
    const r = await fillHwpx(await markdownToHwpx(md) as ArrayBuffer, { 주소: "가온시 한빛로 1", 연락처: "010-0000-0000" })
    assert.equal(r.filled.length, 2)
    const zip = await JSZip.loadAsync(r.buffer), full = await parseHwpxDocument(r.buffer)
    const prv = await zip.file("Preview/PrvText.txt")!.async("string")
    assert.equal(prv, previewTextFromBlocks(full.blocks))
    assert.ok(prv.includes("<주소><가온시 한빛로 1>") && prv.includes("010-0000-0000"), prv)
    const light = await parseHwpxDocument(r.buffer, undefined, false, undefined, false, true)
    assert.equal(light.markdown, "")
    assert.deepEqual(light.blocks.map(b => [b.type, b.text]), full.blocks.map(b => [b.type, b.text]))
  })
})
