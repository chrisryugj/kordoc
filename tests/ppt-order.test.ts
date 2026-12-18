/** .ppt 도형 읽는 순서 (pptxOrder "position"): [MS-PPT] 2.7.1 OfficeArtClientAnchor·[MS-ODRAW] 2.2.39 OfficeArtChildAnchor 자리로 PPTX 와 같은 자르기 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { box, deck, OTHER, rec, text, TITLE, u32 } from "./review65-ppt-build.js"
import { budget } from "./time-budget.js"

const i32 = (...vs: number[]) => { const b = Buffer.alloc(4 * vs.length); vs.forEach((v, i) => b.writeInt32LE(v, i * 4)); return b }
const i16 = (...vs: number[]) => { const b = Buffer.alloc(2 * vs.length); vs.forEach((v, i) => b.writeInt16LE(v, i * 2)); return b }

type Rect = [left: number, top: number, right: number, bottom: number]
/** 슬라이드 맨 겹 자리: ClientAnchor 는 top·left·right·bottom 차례(small 이면 2바이트씩) */
const client = ([l, t, r, b]: Rect, small = false) => rec(0xf010, small ? i16(t, l, r, b) : i32(t, l, r, b))
/** 그룹 안 자리: ChildAnchor 는 left·top·right·bottom 차례 */
const child = ([l, t, r, b]: Rect) => rec(0xf00f, i32(l, t, r, b))

const fsp = (flags = 0xa00) => rec(0xf00a, u32(1024, flags), 2, 1)
/** 글상자 도형 하나 (anchor 가 없으면 자리 모름) */
const textShape = (s: string, anchor?: Buffer, type = OTHER) => box(0xf004, [fsp(), ...(anchor ? [anchor] : []), box(0xf00d, text(type, s))])
/** 그룹: 첫 도형이 그룹 자신(그룹 좌표 + 바깥 자리) */
const groupOf = (anchor: Buffer, items: Buffer[]) => box(0xf003, [box(0xf004, [rec(0xf009, i32(0, 0, 1000, 1000), 1), rec(0xf00a, u32(1, 0x205), 2), anchor]), ...items])

const read = async (shapes: Buffer[], options?: Parameters<typeof parse>[1]) => {
  const r = await parse(deck([{ shapes }]), options)
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown.split(/\n+/).filter(Boolean)
}
const position = { pptxOrder: "position" } as const

// 두 단 슬라이드: 제목은 맨 나중에 만들었고, 오른쪽 아래 글을 먼저 그렸다
const twoColumns = (small = false) => [
  textShape("오른쪽 아래", client([500, 300, 900, 500], small)),
  textShape("왼쪽 단", client([0, 100, 400, 500], small)),
  textShape("슬라이드 제목", client([0, 0, 900, 80], small), TITLE),
  textShape("오른쪽 위", client([500, 100, 900, 200], small)),
]

describe("PPT 도형 읽는 순서 (pptxOrder)", () => {
  it("기본은 그리는 순서 그대로", async () => {
    assert.deepEqual(await read(twoColumns()), ["오른쪽 아래", "왼쪽 단", "## 슬라이드 제목", "오른쪽 위"])
  })

  it("position: 제목 먼저, 나머지는 화면 위치(왼쪽 단 → 오른쪽 위 → 오른쪽 아래)", async () => {
    assert.deepEqual(await read(twoColumns(), position), ["## 슬라이드 제목", "왼쪽 단", "오른쪽 위", "오른쪽 아래"])
  })

  it("ClientAnchor 가 8바이트(SmallRectStruct)여도 같은 자리", async () => {
    assert.deepEqual(await read(twoColumns(true), position), ["## 슬라이드 제목", "왼쪽 단", "오른쪽 위", "오른쪽 아래"])
  })

  it("그룹은 바깥 자리로 한 덩어리, 안은 그룹 좌표(ChildAnchor)로 다시 놓는다", async () => {
    const shapes = [
      groupOf(client([0, 300, 900, 500]), [
        textShape("그룹 오른쪽", child([600, 0, 1000, 1000])),
        textShape("그룹 왼쪽", child([0, 0, 400, 1000])),
      ]),
      textShape("위 글", client([0, 0, 900, 200])),
    ]
    assert.deepEqual(await read(shapes), ["그룹 오른쪽", "그룹 왼쪽", "위 글"])
    assert.deepEqual(await read(shapes, position), ["위 글", "그룹 왼쪽", "그룹 오른쪽"])
  })

  it("자리를 모르는 도형이 있는 겹은 그리는 순서 (글 없는 도형은 자르기에 넣지 않는다)", async () => {
    const unknown = [textShape("아래", client([0, 300, 900, 400])), textShape("자리 없음"), textShape("위", client([0, 0, 900, 100]))]
    assert.deepEqual(await read(unknown, position), ["아래", "자리 없음", "위"])
    const empty = box(0xf004, [fsp()]) // 글도 그림도 없고 자리도 없는 도형
    assert.deepEqual(await read([textShape("아래", client([0, 300, 900, 400])), empty, textShape("위", client([0, 0, 900, 100]))], position), ["위", "아래"])
  })

  it("거꾸로 된 사각형(right < left)은 자리 모름으로 보고, layoutTables keep 이면 그리는 순서", async () => {
    const bad = [textShape("아래", client([0, 300, 900, 400])), textShape("뒤집힘", client([900, 0, 0, 100]))]
    assert.deepEqual(await read(bad, position), ["아래", "뒤집힘"])
    assert.deepEqual(await read(twoColumns(), { ...position, layoutTables: "keep" }), ["오른쪽 아래", "왼쪽 단", "## 슬라이드 제목", "오른쪽 위"])
  })

  it("겹쳐서 자를 수 없는 도형들은 그리는 순서", async () => {
    const overlap = [textShape("나중", client([0, 0, 500, 500])), textShape("먼저", client([100, 100, 600, 600]))]
    assert.deepEqual(await read(overlap, position), ["나중", "먼저"])
  })

  it("문서의 자르기 예산을 다 쓰면 남은 겹은 그리는 순서: 도형 400개 그룹을 여럿 둔 파일이 자르기로 시간을 끌지 않는다", async () => {
    // 그리는 순서와 거꾸로 놓인 계단은 한 번에 하나씩만 잘려 비용이 도형 수의 세제곱이다 (PPTX 와 같은 예산)
    const N = 400, G = 12
    const groups = Array.from({ length: G }, (_, g) => groupOf(client([0, g * 20, 10, g * 20 + 10]),
      Array.from({ length: N }, (_, i) => textShape(`g${g}-${i}`, child([N - i, N - i, N - i + 1, N - i + 1])))))
    const t0 = performance.now()
    const got = await read(groups, position)
    const ms = performance.now() - t0
    const stored = (g: number) => Array.from({ length: N }, (_, i) => `g${g}-${i}`)
    assert.equal(got.length, N * G)
    assert.deepEqual(got.slice(0, N), stored(0).reverse(), "첫 그룹은 위치대로")
    assert.deepEqual(got.slice(-N), stored(G - 1), "예산이 다한 뒤 그룹은 그리는 순서")
    assert.ok(ms < budget(5_000), `${Math.round(ms)}ms`)
  })
})

