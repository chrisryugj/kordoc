/**
 * 쪽보다 높은 칸 나눔 행의 칸 줄 되돌림: 가운데 부분(되돌림 사이)이 모두 쪽 바닥 언저리에서 끝나는 칸은 쪽 높이로 짠 캐시라 되돌림 자리에서 가른다(pagedResets).
 * rhwp task2097 18095317 어구 사용 금지구역 별표(한컴 2020 PDF 21쪽): 주1)~ 칸 되돌림 일곱 자리가 PDF 11~17쪽 첫 줄과 같다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { pagedResets, type FlowCellInput } from "../src/hwp-table-lines.js"
import { parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const seg = (v: number) => ({ v, vs: 1200, th: 1200, sp: 720, hs: 10000 })
const cell = (vs: number[]): FlowCellInput => ({ row: 0, rowSpan: 1, height: 1000, textWidth: 10000, marginT: 141, marginB: 141, header: false, paras: vs.map(v => ({ text: "가", segs: [seg(v)] })) })

describe("pagedResets", () => {
  it("가운데 부분이 쪽 바닥 언저리(본문 − 3000 안)에서 끝나면 참", () => assert.equal(pagedResets(cell([60000, 0, 72960, 0, 72960, 0, 1920]), 75685), true))
  it("가운데 부분이 쪽 중간에서 끝나면 거짓(옛 캐시)", () => assert.equal(pagedResets(cell([60000, 0, 57560, 0, 64000, 0]), 65764), false))
  it("되돌림이 하나뿐이면(가운데 부분 없음) 거짓", () => assert.equal(pagedResets(cell([60000, 0, 1920]), 75685), false))
})

describe("rhwp task2097 18095317 어구 금지구역 별표 (한컴 2020 PDF 21쪽)", () => {
  const path = "bench/corpus/rhwp/task2097/18095317_eogu_geumji.hwp"
  it("주1) 칸 되돌림 자리 글이 PDF 쪽: \"18) 북위 34도 37분\" 12쪽, 주11) 15쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path))
    const pages: number[] = []
    const walk = (bs: IRBlock[] | undefined) => { for (const b of bs ?? []) { for (const k of ["18) 북위 34도 37분", "주11) 다음 좌표를"]) if ((b.text ?? "").startsWith(k)) pages.push(b.pageNumber!); for (const row of b.table?.cells ?? []) for (const c of row ?? []) walk(c?.blocks) } }
    walk(r.blocks)
    assert.deepEqual(pages, [12, 15])
  })
})
