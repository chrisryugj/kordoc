/**
 * 변경 추적 HWP 의 쪽: 한컴은 변경 추적 문서를 ViewText 로 조판하고 줄 캐시도 ViewText 에만 온전히 둔다. BodyText 만 보면 줄 캐시가
 * 없어 쪽이 섹션 근사(1쪽)로 떨어졌다. ViewText 의 숨긴 글을 빼고 문단 끝이 숨겨진 문단을 합쳐 BodyText 문단과 맞춘 뒤 줄 캐시를 옮긴다.
 * 코퍼스 기대값은 한컴 인쇄 PDF 쪽 수다(코퍼스가 없으면 그 시험만 건너뛴다).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_PARA_LINE_SEG, TAG_PARA_RANGE_TAG, type HwpRecord } from "../src/hwp5/record.js"
import { trackHiddenTags, withViewTextLineSegs } from "../src/hwp5/track-viewtext.js"

const rec = (tagId: number, level: number, data: Buffer): HwpRecord => ({ tagId, level, size: data.length, data })
const text = (s: string): Buffer => Buffer.from(s + "\r", "utf16le")
/** 줄 하나(36바이트): 시작 위치·세로 위치 */
const rows = (...pairs: Array<[number, number]>): Buffer => Buffer.concat(pairs.map(([pos, vert]) => {
  const b = Buffer.alloc(36)
  b.writeUInt32LE(pos, 0)
  b.writeInt32LE(vert, 4)
  return b
}))
const range = (start: number, end: number, tag: number): Buffer => {
  const b = Buffer.alloc(12)
  b.writeUInt32LE(start, 0)
  b.writeUInt32LE(end, 4)
  b.writeUInt32LE(tag, 8)
  return b
}
/** 변경 기록: 1번 삭제(숨김), 2번 삽입(보임) */
function trackChange(kind: number, hide: number): HwpRecord {
  const b = Buffer.alloc(26)
  b.writeUInt32LE(kind, 0)
  b.writeUInt32LE(hide, 22)
  return rec(0x10 + 80, 0, b)
}
const hidden = trackHiddenTags([trackChange(0x11, 1), trackChange(0x10, 0)])
const DELETE_1 = (0x11 << 24) | 1

const segOf = (recs: HwpRecord[], para: number): Buffer | undefined => {
  let n = -1
  for (const r of recs) {
    if (r.tagId === TAG_PARA_HEADER && r.level === 0) n++
    else if (n === para && r.tagId === TAG_PARA_LINE_SEG && r.level === 1) return r.data
  }
  return undefined
}

describe("ViewText 줄 캐시를 BodyText 문단에 옮기기", () => {
  it("숨긴 문단 끝으로 합쳐진 두 문단: 첫 문단 줄을 보이는 글 위치로 옮긴다", () => {
    // ViewText: "가나다" + 숨긴 "라마\r"(끝 CR 포함) → 다음 문단 "바사\r" 와 합쳐 BodyText "가나다바사\r"
    const view = [
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나다라마")),
      rec(TAG_PARA_LINE_SEG, 1, rows([0, 0], [6, 1000])), rec(TAG_PARA_RANGE_TAG, 1, range(3, 6, DELETE_1)),
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("바사")),
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("끝")), rec(TAG_PARA_LINE_SEG, 1, rows([0, 2000])),
    ]
    const body = [
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나다바사")),
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("끝")),
    ]
    const out = withViewTextLineSegs(body, view, hidden)
    assert.ok(out)
    const first = segOf(out, 0)!
    assert.equal(first.length, 72)
    assert.deepEqual([first.readUInt32LE(0), first.readUInt32LE(36)], [0, 3]) // 원본 위치 6(바) → 보이는 위치 3
    assert.equal(first.readInt32LE(40), 1000)
    assert.equal(segOf(out, 1)!.readInt32LE(4), 2000)
    // 글은 BodyText 그대로
    assert.deepEqual(out.filter(r => r.tagId === TAG_PARA_TEXT).map(r => r.data), body.filter(r => r.tagId === TAG_PARA_TEXT).map(r => r.data))
  })

  it("보이는 글이 BodyText 와 다르면 구역을 건드리지 않는다", () => {
    const view = [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나")), rec(TAG_PARA_LINE_SEG, 1, rows([0, 0]))]
    const body = [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가다"))]
    assert.equal(withViewTextLineSegs(body, view, hidden), null)
  })

  it("숨기지 않은 삭제도 BodyText 에 없다: 지운 문단 끝으로 합쳐진 두 문단의 줄을 차례로 이어 옮긴다", () => {
    // rhwp issue6764 1613000: 숨김 0 인 삭제가 "제1절 "·문단 끝을 지워 BodyText 는 목차 두 줄이 한 문단, ViewText 는 두 문단이 저마다 줄을 가진다
    const shown = trackHiddenTags([trackChange(0x11, 0)])
    const DEL = (0x11 << 24) | 1
    const view = [
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("XY가나")),
      rec(TAG_PARA_LINE_SEG, 1, rows([0, 100])), rec(TAG_PARA_RANGE_TAG, 1, Buffer.concat([range(0, 2, DEL), range(4, 5, DEL)])),
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("Z다라")),
      rec(TAG_PARA_LINE_SEG, 1, rows([0, 2000], [2, 3000])), rec(TAG_PARA_RANGE_TAG, 1, range(0, 1, DEL)),
    ]
    const body = [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나다라"))]
    const out = withViewTextLineSegs(body, view, shown)
    assert.ok(out)
    const seg = segOf(out, 0)!
    assert.equal(seg.length, 108)
    // 원본 위치 0·5(Z)·7(라) → 보이는 위치 0·2(다)·3(라), 세로 위치는 ViewText 그대로
    assert.deepEqual([0, 36, 72].map(o => seg.readUInt32LE(o)), [0, 2, 3])
    assert.deepEqual([4, 40, 76].map(o => seg.readInt32LE(o)), [100, 2000, 3000])
  })

  it("숨기지 않은 삽입은 보이는 글이다(합치지 않는다)", () => {
    const view = [
      rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나")),
      rec(TAG_PARA_LINE_SEG, 1, rows([0, 0])), rec(TAG_PARA_RANGE_TAG, 1, range(0, 3, (0x10 << 24) | 2)),
    ]
    const body = [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_TEXT, 1, text("가나"))]
    const out = withViewTextLineSegs(body, view, hidden)
    assert.ok(out && segOf(out, 0))
  })
})

const corpus = (rel: string): string => fileURLToPath(new URL(`../bench/corpus/${rel}`, import.meta.url))

describe("변경 추적 HWP 의 조판 쪽 (한컴 인쇄 PDF 쪽 수)", () => {
  for (const [rel, pages] of [
    ["rhwp/issue5169_viewtext_changetracking.hwp", 6],
    ["rhwp/issue6778/156757920-animal-welfare-husbandry-guidelines.hwp", 12],
    ["rhwp/task2070/1130000-201900011_D0150004-1-002_2017년기준 시장구조조사.hwp", 315],
    // 숨기지 않은 삭제로 목차 두 줄이 BodyText 한 문단(그 문단만 줄 캐시 없음). 한컴 2020 PDF 204쪽
    ["rhwp/issue6764/1613000-202200037-air-traffic-controller-cbta.hwp", 204],
  ] as const) {
    const path = corpus(rel)
    it(`${rel.split("/").pop()}: ${pages}쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path))
      assert.ok(r.success)
      assert.equal(r.metadata?.pageMode, "layout")
      assert.equal(r.metadata?.pageCount, pages)
    })
  }
})
