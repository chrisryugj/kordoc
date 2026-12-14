/** 65차 pdf-head-1: 쪽 맨 위의 "붙임 1", 접수번호, 날짜와 접수번호 표가 머리글로 지워지던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { removeHeaderFooterBlocks } from "../src/pdf/block-detect.js"
import type { IRBlock } from "../src/types.js"
import { grid, makePdf, text } from "./review65-pdf-helpers.js"

const heights = new Map(Array.from({ length: 60 }, (_, i) => [i + 1, 842] as [number, number]))
const block = (t: string, page: number, y: number): IRBlock => ({ type: "paragraph", text: t, pageNumber: page, bbox: { page, x: 60, y, width: 200, height: 12 } })
const removed = (texts: string[], opts: { pages?: number[]; y?: number } = {}) =>
  removeHeaderFooterBlocks(texts.map((t, i) => block(t, opts.pages?.[i] ?? i + 1, opts.y ?? 780)), heights, []).length
const box = (page: number, texts: string[], y = 760): IRBlock => ({ type: "table", pageNumber: page, bbox: { page, x: 62, y, width: 471, height: 40 },
  table: { rows: 1, cols: texts.length, cells: [texts.map(t => ({ text: t, colSpan: 1, rowSpan: 1 }))], hasHeader: false } })

describe("쪽마다 숫자만 다른 머리 띠 본문", () => {
  const parts = ["총무과", "복지과", "교통과", "환경과"]
  const page = (k: number, head: string) => head + text(200, 690, ["세부 추진 일정", "예산 집행 계획", "참여 기관 현황", "협조 요청 사항"][k]!, 16) +
    text(72, 640, `${parts[k]}에서 신청하신 건은 검토를 마쳤습니다.`, 11) + text(285, 30, `- ${k + 1} -`)
  const cases: Array<[string, string[]]> = [
    ["첨부 이름표", ["붙임 1", "붙임 2", "붙임 3", "붙임 4"]],
    ["접수번호", ["접수번호 : 1001", "접수번호 : 1002", "접수번호 : 1003", "접수번호 : 1004"]],
    ["날짜", ["2026. 12. 1.", "2026. 12. 2.", "2026. 12. 3.", "2026. 12. 4."]],
    ["쪽과 함께 늘지 않는 번호", ["민원 1001", "민원 1004", "민원 1009", "민원 1013"]],
  ]
  for (const [name, heads] of cases) it(`${name}: 남기고 쪽 번호만 뺀다`, async () => {
    const r = await parse(makePdf(heads.map((h, k) => ({ content: page(k, text(72, 775, h, 13)) }))), { ocr: false })
    assert.ok(r.success)
    for (const h of heads) assert.ok(r.markdown.includes(h), `${h}\n${r.markdown}`)
    assert.ok(!/- \d -/.test(r.markdown))
  })

  it("접수번호 표", async () => {
    const rows = (k: number) => [[{ t: ["접수번호"] }, { t: [String([1001, 1004, 1009, 1013][k])] }, { t: ["접수일"] }, { t: [`2026. 12. ${k + 1}.`] }], [{ t: ["처리 부서"] }, { t: ["총무과"] }, { t: ["처리 기한"] }, { t: ["7일"] }]]
    const r = await parse(makePdf(parts.map((_, k) => ({ content: page(k, grid(72, 800, [80, 140, 80, 150], rows(k))[0]) }))), { ocr: false })
    assert.ok(r.success)
    assert.equal(r.blocks.filter(b => b.table).length, 4)
  })

  it("바닥 띠 표의 바뀌는 날짜·절 번호 상자는 본문이다 (창원 \"홍보 계획\", 고흥 절 번호)", () => {
    const run = (rows: string[][], y: number) => removeHeaderFooterBlocks(rows.map((t, i) => box(i + 1, t, y)), heights, [], undefined, true).length
    assert.equal(run([["사업홍보", "'26. 1.~3."], ["사업홍보", "'26. 1.~6."], ["사업홍보", "'26. 2.~4."]], 45), 0)
    assert.equal(run([["10-1", "2-1생활권 건립"], ["10-2", "2-4생활권 건립"], ["10-3", "4-1생활권 건립"]], 760), 0)
    assert.equal(run([["-", "1 -"], ["-", "2 -"], ["-", "3 -"]], 45), 3)
  })
})

describe("쪽과 함께 느는 번호와 되풀이 글은 종전대로 뺀다", () => {
  it("쪽 번호·모아찍기·번호를 새로 시작하는 문서·총 쪽수", () => {
    assert.equal(removed(["업무편람 1", "업무편람 2", "업무편람 3"]), 3)
    assert.equal(removed(["- 1 -", "- 2 -", "- 1 -", "- 2 -", "- 3 -"], { y: 30 }), 5)
    assert.equal(removed(["- 1 -", "- 2 -", "- 3 -", "- 4 -", "- 5 -", "- 6 -"], { pages: [1, 1, 2, 2, 3, 3], y: 30 }), 6)
    assert.equal(removed(["부서: 세무1과", "부서: 세무1과", "부서: 세무2과", "부서: 세무2과"]), 4)
    assert.equal(removed(["쪽 : 1", "쪽 : 2", "쪽 : 3"]), 3)
  })
  it("절차서 머리말: 문서번호는 그대로고 쪽 번호만 바뀐다", () => {
    for (const head of [(p: number) => `문서번호 : QP-701  페이지 : ${p} / 5`, (p: number) => `문서번호 : QP-701  ${p} / 5`, (p: number) => `관리번호 A-12 Page ${p}`]) {
      const texts = [1, 2, 3, 4, 5].map(head)
      assert.equal(removed(texts), 5, texts[0])
      assert.equal(removed(texts, { y: 30 }), 5, texts[0])
    }
    const run = (f: (p: number) => string[], y = 760) => removeHeaderFooterBlocks([1, 2, 3, 4, 5].map(p => box(p, f(p), y)), heights, [], undefined, true).length
    assert.equal(run(p => ["문서번호", "QP-701", "페이지", `${p} / 5`]), 5)
    assert.equal(run(p => ["문서번호", "QP-701", "쪽", `${p} / 5`, "개정번호", "3", "시행일", "2026. 1. 5."]), 5)
    assert.equal(run(p => ["관리번호 A-1", `${p}`], 40), 5)
    // 문서마다 다른 번호는 표 상자에서도, 앞이 같은 번호("2026-1001")에서도 본문이다
    assert.equal(run(p => ["접수번호", `${1000 + p}`, "접수일", `2026. 12. ${p}.`]), 0)
    assert.equal(removed([1, 2, 3, 4].map(p => `접수번호 : 2026-${1000 + p}`)), 0)
  })
  it("붙임마다 1 부터 다시 매긴 바닥 쪽 번호", () => {
    const again = (f: (n: number) => string) => Array.from({ length: 30 }, (_, i) => f(i % 3 + 1))
    for (const f of [(n: number) => `${n}`, (n: number) => `- ${n} -`, (n: number) => `${n} / 3`]) assert.equal(removed(again(f), { y: 30 }), 30, f(1))
    assert.equal(removed(["1-1", "1-2", "1-3", "2-1", "2-2", "2-3"], { y: 30 }), 6)
    // 머리 띠의 절 번호와, 쪽과 상관없는 바닥 숫자는 남긴다
    assert.equal(removed(again(n => `${n}`)), 0)
    assert.equal(removed(["1204", "88", "317", "52", "940", "61"], { y: 30 }), 0)
  })
  it("바닥 띠의 드문 본문 줄은 남기고, 글자까지 같은 줄이 잇단 쪽마다 있으면 뺀다", () => {
    assert.equal(removed([": '26. 10.", ": '27. 1.", ": '26. 12."], { pages: [10, 24, 50], y: 30 }), 0)
    assert.equal(removed(["담당 총무과(☏1234)", "담당 복지과(☏5678)", "담당 총무과(☏1234)"].map(t => t.replace(/총무과|복지과/, "총무과")), { pages: [10, 24, 50], y: 30 }), 0)
    const code = "☞ : 064-3100-3118-211-210 :"
    assert.equal(removed([code, code, code, "☞ : 064-7100-7118-203-320 :", "☞ : 064-7100-7134-504-260 :"], { pages: [1, 2, 3, 30, 59], y: 30 }), 3)
  })
})
