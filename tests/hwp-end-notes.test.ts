/**
 * 구역 끝 미주가 차지한 쪽 (HWP·HWPX 파서). 미주는 본문 끝 줄 아래에 이어 단과 쪽을 채운다. 파서는 이 쪽을 빼서 해설이 미주에 든 시험지 27문서가
 * 한컴 PDF 18~24쪽인데 9·10쪽이었다. 렌더(render/page-stories.ts)와 같은 흐름을 쓴다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { endNoteStart, flowEndNotes, type EndNoteFloat } from "../src/hwp-end-notes.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { box, cols, longTable, p, pack, readBoth, sectionPr, unequalCols } from "./helpers/line-cache-doc.js"

describe("flowEndNotes", () => {
  it("단 바닥에 안 드는 떠 있는 개체는 다음 단 맨 위로 가고, 그 단 첫 줄은 그 아래다", () => {
    const line = (floats?: EndNoteFloat[]) => ({ v: 0, h: 0, vs: 1000, sp: 200, floats })
    const lines: number[][] = [], floats: number[][] = []
    const last = flowEndNotes([[line([{ at: 1000, h: 5000 }])], [line()], [line()]], { page: 0, col: 1, y: 7000 }, 2, 10000, 300,
      (_, v, page, col) => lines.push([page, col, v]), (_, y, page, col, from) => floats.push([page, col, y, from]))
    assert.deepEqual(lines, [[0, 1, 7000], [0, 1, 8300], [1, 0, 5000]])
    assert.deepEqual(floats, [[1, 0, 0, 1]])
    assert.equal(last, 1)
  })

  it("마지막 줄 뒤 쪽으로 옮긴 개체의 쪽도 쪽 수에 넣는다. 한 단보다 큰 개체는 옮기지 않는다", () => {
    const end = (h: number) => flowEndNotes([[{ v: 0, h: 0, vs: 1000, sp: 200, floats: [{ at: 1000, h }] }]], { page: 3, col: 0, y: 7000 }, 1, 10000, 300)
    assert.deepEqual([end(2000), end(2001), end(10001)], [3, 4, 3])
  })

  it("본문이 끝난 쪽에 각주가 있으면 다음 쪽 맨 위부터다", () => {
    const end = { page: 2, col: 1, y: 5000 }
    assert.deepEqual([endNoteStart(end, 700, false), endNoteStart(end, 700, true)], [{ page: 2, col: 1, y: 5700 }, { page: 3, col: 0, y: 0 }])
  })
})

const notePr = (name: string, between: number, below: number, above: number) => `<hp:${name}><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="${between}" belowLine="${below}" aboveLine="${above}"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="${name === "endNotePr" ? "END_OF_DOCUMENT" : "EACH_COLUMN"}" beneathText="0"/></hp:${name}>`
const secPr = sectionPr(1134, notePr("footNotePr", 283, 567, 850) + notePr("endNotePr", 400, 1400, 1000))
const note = (kind: "endNote" | "footNote", inner: string) => `<hp:ctrl><hp:${kind} number="1" suffixChar="41" instId="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${inner}</hp:subList></hp:${kind}></hp:ctrl>`
const endNotes = (n: number, w = 42520) => note("endNote", p("풀이", 0, { w })).repeat(n)

const two = secPr.replace(cols(1), cols(2)), half = { w: 20760 }

describe("미주가 있는 문서의 쪽 수", () => {
  const pagesOf = async (body: string): Promise<number[]> => {
    const { hwpx, hwp } = await readBoth(body, r => r.metadata!.pageCount!)
    return [hwpx, hwp, (await renderHwpxPages(await pack(body))).pageSvgs.size]
  }

  it("본문 끝 줄 바닥 + 구분선 위·아래 간격부터 미주 사이 간격을 두고 채운다: 첫 쪽 43개, 다음 쪽 47개", async () => {
    // 본문 바닥 2600 + 1000 + 1400 = 5000 부터 (1000 + 400) 씩, 본문 높이 65764
    const doc = (n: number) => p("제", 0, { pre: secPr }) + p("문제", 1600, { pre: endNotes(n) })
    assert.deepEqual(await pagesOf(doc(43)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(44)), [2, 2, 2])
    assert.deepEqual(await pagesOf(doc(90)), [2, 2, 2])
    assert.deepEqual(await pagesOf(doc(91)), [3, 3, 3])
  })

  it("두 단 구역은 본문이 끝난 단부터 채운다", async () => {
    const doc = (n: number, last: string) => p("제", 0, { pre: two, ...half }) + p("문제", 1600, { pre: endNotes(n, 20760), ...half }) + last
    // 왼쪽 단에서 끝난 본문: 43 + 47 개가 한 쪽
    assert.deepEqual(await pagesOf(doc(90, "")), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(91, "")), [2, 2, 2])
    // 오른쪽 단 첫 줄에서 끝난 본문(바닥 1000): 44개가 그 단, 나머지는 다음 쪽
    const right = p("끝", 0, half).replace('horzpos="0"', 'horzpos="21760"')
    assert.deepEqual(await pagesOf(doc(44, right)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(45, right)), [2, 2, 2])
  })

  it("단마다 가로 0 부터 저장된 구역은 되돌아간 횟수로 본문이 끝난 단을 정한다", async () => {
    const doc = (n: number) => p("가", 0, { pre: two, ...half }) + p("나", 1600, half) + p("다", 0, { pre: endNotes(n, 20760), ...half })
    assert.deepEqual(await pagesOf(doc(44)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(45)), [2, 2, 2])
  })

  it("너비가 다른 단은 저장된 단 폭으로 본문이 끝난 단을 정한다", async () => {
    const doc = (n: number) => p("가", 0, { pre: secPr.replace(cols(1), unequalCols), w: 10000 }) + p("나", 1600, { w: 10000 }) + p("다", 0, { pre: endNotes(n, 31520), w: 31520 }).replace('horzpos="0"', 'horzpos="11000"')
    assert.deepEqual(await pagesOf(doc(44)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(45)), [2, 2, 2])
  })

  it("글 없는 문단의 떠 있는 개체가 쪽 바닥에 안 들면 다음 쪽이다. 글이나 글자처럼 놓은 개체가 있는 문단의 개체는 줄이 이미 그 아래에 저장돼 있다", async () => {
    // 미주 5000 + 1600 아래. 본문 높이 65764
    const doc = (inner: string) => p("제", 0, { pre: secPr }) + p("문제", 1600, { pre: note("endNote", p("풀이", 0) + inner) })
    assert.deepEqual(await pagesOf(doc(p("", 1600, { pre: box(59000) }))), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(p("", 1600, { pre: box(59200) }))), [2, 2, 2])
    assert.deepEqual(await pagesOf(doc(p("글", 1600, { pre: box(59200) }))), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(p("", 1600, { pre: box(500, true) + box(59200) }))), [1, 1, 1])
  })

  it("쪽 바닥을 넘는 표는 옮기지 않고 남은 행만 다음 쪽이다. 아래 여백 안에서 끝나면 가르지 않는다", async () => {
    const doc = (rows: number) => p("제", 0, { pre: secPr }) + p("문제", 1600, { pre: note("endNote", p("풀이", 0) + p("", 1600, { pre: longTable(40000, rows) })) })
    assert.deepEqual(await pagesOf(doc(30)), [1, 1, 1])
    assert.deepEqual(await pagesOf(doc(40)), [2, 2, 2])
    assert.deepEqual(await pagesOf(doc(70)), [3, 3, 3])
  })

  it("줄 캐시가 표 높이를 담지 않아 다시 쌓은 구역은 쌓은 바닥 아래부터다", async () => {
    // 표 1600 ~ 81600: 둘째 쪽 16000 아래 글 두 줄, 미주 31개까지 둘째 쪽
    const doc = (inner: string) => p("제", 0, { pre: secPr }) + p("", 1600, { pre: longTable(40000) }) + p("뒤", 3200, { pre: inner }) + p("끝", 4800)
    const parsed = async (inner: string) => Object.values(await readBoth(doc(inner), r => r.metadata!.pageCount))
    assert.deepEqual(await parsed(endNotes(31)), [2, 2])
    assert.deepEqual(await parsed(endNotes(32)), [3, 3])
    assert.deepEqual(await parsed(note("footNote", p("주", 0)) + endNotes(1)), [3, 3])
  })

  it("본문이 끝난 쪽에 각주가 있으면 미주는 다음 쪽부터다. 앞 쪽 각주는 상관없다", async () => {
    const foot = note("footNote", p("주", 0))
    assert.deepEqual(await pagesOf(p("제", 0, { pre: secPr }) + p("문제", 1600, { pre: foot + endNotes(1) })), [2, 2, 2])
    assert.deepEqual(await pagesOf(p("제", 0, { pre: secPr + foot }) + p("문제", 0, { pre: endNotes(1), brk: "page" })), [2, 2, 2])
    // 단마다 0 부터 저장된 구역: 첫 쪽 오른쪽 단의 각주
    assert.deepEqual(await pagesOf(p("가", 0, { pre: two, ...half }) + p("나", 1600, half) + p("다", 0, { pre: foot, ...half }) + p("라", 1600, half) + p("마", 0, { pre: endNotes(1, 20760), ...half })), [2, 2, 2])
  })
})
