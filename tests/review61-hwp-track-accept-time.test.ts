/**
 * 61차 리뷰: HWP 패치의 변경 추적 지움 수락(acceptTrackedDeletes)이 제곱 시간이었다. 파서(deletedLookup)는 같은 입력을 선형으로 읽는다.
 *  가. 지운 구간이 많은 문단: 낱자마다 지운 구간 전체를 훑고(inDel), 남길 낱자·글자 모양 자리마다 뺀 구간 전체를 훑었다(keep·map).
 *      HWP 250KB(문단 13만 자, 구간 6.5만 개): parse 25ms, patchHwp 17.7초(그중 수락 17.4초).
 *  나. 지운 구간에 든 표·그리기 개체: 묶음 레코드를 지울 때 for 조건에서 groupEnd 를 매번 다시 재 묶음 레코드 수의 제곱.
 *      50열 표 HWP 164KB(레코드 16만): 37.6초.
 * patch_document 는 MCP 서버 안에서 동기로 돌아 그동안 다른 도구·시간 상한 타이머가 멈춘다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { acceptTrackedDeletes } from "../src/roundtrip/hwp5-track-accept.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG, TAG_CTRL_HEADER, TAG_LIST_HEADER } from "../src/hwp5/record.js"
import { budget } from "./time-budget.js"

interface Rec { tagId: number; level: number; data: Buffer }
const DEL = (0x11 << 24) >>> 0

function header(nChars: number, ranges: number, shapes = 1): Buffer {
  const h = Buffer.alloc(24)
  h.writeUInt32LE(nChars, 0); h.writeUInt16LE(shapes, 12); h.writeUInt16LE(Math.min(ranges, 0xffff), 14)
  return h
}
function rangeRec(ranges: Array<[number, number]>): Rec {
  const d = Buffer.alloc(ranges.length * 12)
  ranges.forEach(([s, e], k) => { d.writeUInt32LE(s, k * 12); d.writeUInt32LE(e, k * 12 + 4); d.writeUInt32LE(DEL, k * 12 + 8) })
  return { tagId: TAG_PARA_RANGE_TAG, level: 1, data: d }
}
/** 가: n 글자 문단, 한 글자씩 걸러 지운 구간 n/2 개. 글자 모양은 네 글자마다 바뀐다(자리 옮기기도 구간 수만큼) */
function altParagraph(n: number): Rec[] {
  const text = Buffer.alloc((n + 1) * 2)
  for (let k = 0; k < n; k++) text.writeUInt16LE(0xac00 + (k % 50), k * 2)
  text.writeUInt16LE(0x0d, n * 2)
  const ranges: Array<[number, number]> = []
  for (let k = 0; k < n; k += 2) ranges.push([k, k + 1])
  const shapes = Buffer.alloc((n / 4) * 8)
  for (let k = 0; k < n / 4; k++) { shapes.writeUInt32LE(k * 4, k * 8); shapes.writeUInt32LE(k % 2, k * 8 + 4) }
  return [
    { tagId: TAG_PARA_HEADER, level: 0, data: header(n + 1, ranges.length, n / 4) },
    { tagId: TAG_PARA_TEXT, level: 1, data: text },
    { tagId: TAG_CHAR_SHAPE, level: 1, data: shapes },
    rangeRec(ranges),
  ]
}
/** 나: 표 컨트롤 하나를 지운 문단, 표 묶음 아래 레코드 g 개 */
function deletedTable(g: number): Rec[] {
  const text = Buffer.alloc(18)
  text.writeUInt16LE(0x0b, 0); text.write(" lbt", 2, "latin1"); text.writeUInt16LE(0x0b, 14); text.writeUInt16LE(0x0d, 16)
  const ctrl = Buffer.alloc(8); ctrl.write(" lbt", 0, "latin1")
  const recs: Rec[] = [
    { tagId: TAG_PARA_HEADER, level: 0, data: header(9, 1) },
    { tagId: TAG_PARA_TEXT, level: 1, data: text },
    { tagId: TAG_CHAR_SHAPE, level: 1, data: Buffer.alloc(8) },
    rangeRec([[0, 8]]),
    { tagId: TAG_CTRL_HEADER, level: 1, data: ctrl },
  ]
  for (let k = 0; k < g; k++) recs.push({ tagId: TAG_LIST_HEADER, level: 2, data: Buffer.alloc(8) })
  return recs
}
function fastest(make: () => Rec[], check: (r: NonNullable<ReturnType<typeof acceptTrackedDeletes>>) => void): number {
  let best = Infinity
  for (let k = 0; k < 2; k++) {
    const recs = make()
    const t0 = performance.now()
    const r = acceptTrackedDeletes(recs)
    best = Math.min(best, performance.now() - t0)
    assert.ok(r)
    assert.equal(r.paras, 1)
    check(r)
  }
  return best
}

test("가. 지운 구간 3만 2천 개 문단의 수락이 낱자·구간 수에 선형이다(고치기 전 5.7초)", () => {
  const n = 65536
  const ms = fastest(() => altParagraph(n), r => {
    const kept = r.records.find(x => x.tagId === TAG_PARA_TEXT)!.data
    assert.equal(kept.length, (n / 2 + 1) * 2, "지운 낱자 절반이 빠진다")
    // 글자 모양 자리는 남은 글 기준으로 옮겨진다(네 글자마다 → 두 글자마다)
    const cs = r.records.find(x => x.tagId === TAG_CHAR_SHAPE)!.data
    assert.equal(cs.readUInt32LE(8), 2)
    assert.equal(cs.readUInt32LE(cs.length - 8), (n / 4 - 1) * 2)
    assert.equal(r.records.some(x => x.tagId === TAG_PARA_RANGE_TAG), false, "지움 영역 태그는 빠진다")
  })
  assert.ok(ms < budget(400), `${ms.toFixed(0)}ms`)
})

test("나. 지운 표(묶음 레코드 4만 개)의 수락이 레코드 수에 선형이다(고치기 전 1.2초)", () => {
  const g = 40000
  const ms = fastest(() => deletedTable(g), r => {
    assert.equal(r.records.some(x => x.tagId === TAG_LIST_HEADER || x.tagId === TAG_CTRL_HEADER), false, "표 묶음째 빠진다")
  })
  assert.ok(ms < budget(150), `${ms.toFixed(0)}ms`)
})
