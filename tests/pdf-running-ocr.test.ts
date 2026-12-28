/** 스캔 쪽마다 조금씩 다르게 읽힌 머리글·바닥글 (src/pdf/running-ocr.ts, header-footer.ts) (#500) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { removeHeaderFooterBlocks, stripAbsorbedRunningLines } from "../src/pdf/block-detect.js"
import { joinPageBreakWraps, PARA_LAST_LINE } from "../src/pdf/line-wrap.js"
import type { IRBlock } from "../src/types.js"

const H = 842, NOTICE = "중요 문서 무단 반출시 관련 규정에 의해 처벌받을 수 있습니다."
const line = (page: number, y: number, text: string): IRBlock =>
  ({ type: "paragraph", text, pageNumber: page, bbox: { page, x: 60, y, width: 470, height: 10 }, style: { fontSize: 10 } })
const body = (page: number): IRBlock => line(page, 400, `${"가나다라마바사아자차"[page - 1]} 항목의 본문이다.`)
const heights = (pages: number) => new Map(Array.from({ length: pages }, (_, i) => [i + 1, H]))
const every = (pages: number) => new Set(heights(pages).keys())
/** 지우고 남은 띠 글 */
function left(blocks: IRBlock[], pages: number, ocrPages?: Set<number>): string[] {
  const gone = new Set(removeHeaderFooterBlocks(blocks, heights(pages), [], undefined, false, [], blocks.length, { ocrPages }))
  return blocks.filter((b, i) => !gone.has(i) && b.bbox!.y !== 400).map(b => `${b.pageNumber} ${b.text}`)
}

describe("OCR 로 다르게 읽힌 머리글·바닥글", () => {
  const heads = [NOTICE, NOTICE, "중요 문서 무단 반출시 관련 규정에 의해처벌받을 수 있습니다.", NOTICE, "승요 분서 무난 반줄시 관련 규정에 의해 저벌받을 수 있습니다.", NOTICE]
  const pages = () => heads.flatMap((text, i) => [line(i + 1, 827 + i % 3, text), body(i + 1)])
  it("띄어쓰기가 다르거나 몇 글자를 잘못 읽은 줄도 같은 머리글이다. 첫 쪽에 한 번 남긴다", () => {
    assert.deepEqual(left(pages(), 6, every(6)), [`1 ${NOTICE}`])
  })
  it("두 쪽에서 똑같이 잘못 읽은 줄도 같은 머리글이다. 홀짝 쪽이 번갈아 쓰는 머리말은 다른 줄이다", () => {
    const wrong = "중요 문서 무단 반줄시 관련 규정에 의해 저벌받을 수 있습니다."
    const twice = Array.from({ length: 10 }, (_, i) => [line(i + 1, 827, i === 3 || i === 7 ? wrong : NOTICE), body(i + 1)]).flat()
    assert.deepEqual(left(twice, 10, every(10)), [`1 ${NOTICE}`])
    const odd = "2026년 상반기 업무추진 실적보고서", even = "2026년 하반기 업무추진 실적보고서"
    const turns = [odd, even, odd, even, odd, even].flatMap((t, i) => [line(i + 1, 827, t), body(i + 1)])
    assert.deepEqual(left(turns, 6, every(6)), [`1 ${odd}`, `2 ${even}`])
  })
  it("글자층 쪽의 글은 적힌 그대로 비교한다", () => {
    assert.deepEqual(left(pages(), 6).map(t => t[0]), ["1", "3", "5"])
  })
  it("쪽 번호의 줄표 띄어쓰기가 달라도 쪽 번호다", () => {
    const blocks = ["- 1 -", "- 2 -", "-3 -", "-4 -", "- 5 -"].flatMap((t, i) => [body(i + 1), line(i + 1, 37, t)])
    assert.deepEqual(left(blocks, 5, every(5)), [])
  })
  it("뒤 구간에서 바뀐 머리말과 높이가 다른 줄은 다른 줄이다", () => {
    const first = "2026년 상반기 업무추진 실적보고서", second = "2026년 하반기 업무추진 실적보고서"
    const blocks = [first, first, first, second].flatMap((t, i) => [line(i + 1, 827, t), body(i + 1)])
    assert.deepEqual(left(blocks, 4, every(4)), [`1 ${first}`, `4 ${second}`])
    const low = [first, first, second, first, first].flatMap((t, i) => [line(i + 1, i === 2 ? 790 : 827, t), body(i + 1)])
    assert.deepEqual(left(low, 5, every(5)), [`1 ${first}`, `3 ${second}`])
  })
})

describe("출력자 표식", () => {
  it("날짜와 초까지 찍힌 줄은 한 번도 남기지 않는다", () => {
    const stamps = ["홍*동/기획예산부/2026-07-1110:22:57", "홍*동/기획예산부/2026-07-1110:21:01", "홍동/기획예산부/2026-07-1110:21:01", "홍**동/기획예산부/2026-07-1110:21:01"]
    const blocks = stamps.flatMap((t, i) => [body(i + 1), line(i + 1, 21, t)])
    assert.deepEqual(left(blocks, 4, every(4)), [])
  })
  it("쪽마다 다르게 잘못 읽혀 반복이 두 쪽씩이어도 남기지 않는다", () => {
    const stamps = ["1D: 1234/2026-07-1110:21:01/26년 단체협약서", "ID: 1234/2026-07-1110:21:01/26년 단체협약서", "1D: 1234/2026-07-1110:21:01/26년 단체험약서"]
    const blocks = [0, 0, 1, 1, 2, 2].flatMap((k, i) => [body(i + 1), line(i + 1, 21, stamps[k])])
    assert.deepEqual(left(blocks, 6, every(6)), [])
  })
  it("표의 끝 행으로 읽힌 쪽 번호와 표식도 걷는다. 값이 든 행은 남긴다", () => {
    const stamp = "홍*동/기획예산부/2026-07-1110:21:01"
    const table = (last: string[]): IRBlock => ({ type: "table", pageNumber: 5, bbox: { page: 5, x: 40, y: 16, width: 500, height: 300 },
      table: { rows: 2, cols: 2, hasHeader: false, cells: [["사용자", "조합"], last].map(r => r.map(text => ({ text, colSpan: 1, rowSpan: 1 }))) } })
    const rows = (last: string[]) => {
      const blocks = [1, 2, 3, 4].flatMap(p => [body(p), line(p, 37, `- ${p} -`), line(p, 21, stamp)]), end = table(last), all = [...blocks, end]
      const scan = { ocrPages: every(5), found: new Map() }
      removeHeaderFooterBlocks(all, heights(5), [], undefined, false, [], all.length, scan)
      stripAbsorbedRunningLines(all, heights(5), new Map(), scan)
      return end.table!.cells.length
    }
    assert.deepEqual([rows(["-5 -", stamp]), rows(["위원장", stamp]), rows(["5", "7"])], [1, 2, 2])
  })
})

describe("남긴 머리글·바닥글", () => {
  it("앞 쪽 바닥글과 다음 쪽 머리글을 한 문단으로 잇지 않는다", () => {
    const make = () => {
      const foot = line(1, 21, "기획예산부에서 인쇄한 문서로 외부에 내보내려면 부서장의 허가를"), head = line(2, 827, "중요 문서 무단 반출시 관련 규정에 의해 처벌받을 수")
      PARA_LAST_LINE.set(foot.bbox!, { right: 530, width: 470, fontSize: 10 } as never)
      return [foot, head]
    }
    const joined = make(), apart = make()
    joinPageBreakWraps(joined)
    joinPageBreakWraps(apart, undefined, new Map([[apart[0], "footer"], [apart[1], "header"]]))
    assert.deepEqual([joined.length, apart.length], [1, 2])
  })
})
