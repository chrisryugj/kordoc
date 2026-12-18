/**
 * 첫 쪽 몫으로 저장된 표 높이(행 안에서 가른 표)는 아래 여백 안에서 끝나도 가른다 (flowTableRows shareCut).
 *
 * rhwp issue5699 규제영향분석서(한컴 2020 PDF 49쪽): 13쪽 바닥 53851 에서 시작하는 1행 표(칸 나눔)의 저장 높이 18755 는 칸 높이 20219 보다 작고
 * 표 위에서 저장 높이만큼 내려간 자리가 본문 바닥(72848) 근처다. 한컴은 남은 1464 를 14쪽 맨 위 빈 조각으로 그려 14쪽이 빈 쪽이고 "< 규제의
 * 개요 >" 는 15쪽이다. 종전엔 표가 아래 여백 안에서 끝난다고 보고 가르지 않아 14쪽부터 블록 150 개가 한두 쪽씩 앞이었다.
 *
 * 기대값은 한컴 PDF 에서 잰 쪽이다. 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"

// 칸 글 다섯 줄(바닥 11100)에 칸 높이 20219 인 1행 2칸 표
const row = (height: number): FlowCellInput[] => [0, 1].map(() => ({
  row: 0, rowSpan: 1, height, textWidth: 40000, marginT: 0, marginB: 0, header: false,
  paras: [{ text: "글", segs: [0, 2400, 4800, 7200, 9600].map(v => ({ v, vs: 1500, th: 1500, sp: 900, hs: 40000 })) }],
}))
const table = (declared: number): FlowTable => ({ rows: 1, cells: row(20219), cellSplit: true, repeatHeader: false, outTop: 141, outBottom: 141, declared })

describe("첫 쪽 몫으로 저장된 표 높이", () => {
  it("저장 18755(칸 20219)·표 위 53851·본문 72848: 남은 행 조각이 다음 쪽", () => {
    const f = flowTableRows(table(18755), 53851, 72848, 5670)
    assert.equal(f?.pages, 1)
  })
  it("저장 높이가 행 높이와 같으면 아래 여백 안에서 끝나는 표는 가르지 않는다", () => {
    const f = flowTableRows(table(20219), 53851, 72848, 5670)
    assert.equal(f?.pages, 0)
  })
})

describe("코퍼스 한컴 PDF", () => {
  const path = fileURLToPath(new URL("../bench/corpus/rhwp/issue5699/37787_regulatory_impact.hwp", import.meta.url))
  it("rhwp issue5699 규제영향분석서: 49쪽, \"< 규제의 개요 >\" 15쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 49)
    // 같은 제목이 규제마다 있다(PDF 2·15·28·40쪽)
    assert.deepEqual(r.blocks.filter(b => (b.text ?? "").startsWith("< 규제의 개요 >")).map(b => b.pageNumber), [2, 15, 28, 40])
    assert.equal(r.blocks.find(b => (b.text ?? "").startsWith("○ 검사기관 지정현황 : 총 94개사"))?.pageNumber, 17)
  })
})
