/**
 * 구역 끝에 빈 문단만 넘어간 쪽은 찍지 않는다 (HWP·HWPX 파서, page-blank-tail.ts). 한컴은 빈 문단을 새 쪽 맨 위에 저장해 두고도 앞 쪽에 자리가 남았으면
 * 그 쪽을 찍지 않는다. rhwp table-ipc 한컴 2020 PDF 10쪽이 15쪽으로 나왔다. 렌더(render/section-prep.ts)와 같은 판정이다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { BlankTail } from "../src/page-blank-tail.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { box, p, pack, readBoth, sectionPr } from "./helpers/line-cache-doc.js"

describe("BlankTail", () => {
  const area = { line: 1000, between: 300 }
  /** 본문 10000. 첫 쪽 글 줄이 [0, end) 를 채우고 높이 1000 빈 줄이 다음 쪽 0 에 있다 */
  const tail = (end: number, o: { broke?: boolean; big?: boolean; notes?: number[]; tables?: number; reach?: number; after?: number; at?: number } = {}) => {
    const t = new BlankTail(10000)
    t.line(0, 0, end, 0, false, false, o.big)
    t.closed(o.reach ?? 0, o.notes)
    t.line(1, o.at ?? 0, 1000, 600, true, !!o.broke)
    if (o.after) t.line(2, 0, o.after, 600, true, false)
    return t.last(o.after ? 2 : 1, o.tables ?? -1, area)
  }

  it("빈 줄이 앞 쪽 남은 자리에 들면 없는 쪽이고, 안 들면 둔다", () => {
    assert.deepEqual([tail(9000), tail(9001)], [0, 1])
  })
  it("글 줄이 이미 본문을 넘친 쪽 뒤의 빈 줄은 새 쪽이 아니다", () => assert.equal(tail(10001), 0))
  it("쪽·단 나누기로 시작한 빈 문단의 쪽은 둔다", () => assert.equal(tail(5000, { broke: true }), 1))
  it("각주 영역(구분선 간격 1000 + 각주 + 각주 사이 300)만큼 자리가 준다", () => {
    assert.deepEqual([tail(5000, { notes: [3000] }), tail(5001, { notes: [3000] })], [0, 1])
    assert.deepEqual([tail(4700, { notes: [1000, 2000] }), tail(4701, { notes: [1000, 2000] })], [0, 1])
  })
  it("본문보다 큰 글자처럼 놓은 그림 뒤의 빈 줄은 다음 쪽이다", () => assert.equal(tail(10001, { big: true }), 1))
  it("빈 줄이 쪽 맨 위가 아니라 표 조각 아래에 저장됐으면 그 쪽은 있다", () => {
    assert.deepEqual([tail(5000, { at: 1900 }), tail(5000, { at: 3610 })], [0, 1])
  })
  it("앞 문단의 표나 줄이 닿은 쪽까지는 남긴다", () => {
    assert.deepEqual([tail(5000, { tables: 1 }), tail(5000, { reach: 1 }), tail(5000, { after: 1000 }), tail(5000, { after: 1000, tables: 1 })], [1, 1, 0, 1])
    // 표가 끝난 쪽 뒤의 빈 쪽은 글이 있는 쪽이 찼어도 뺀다
    assert.equal(tail(9500, { after: 1000, tables: 1 }), 1)
  })
})

describe("끝 빈 문단이 새 쪽 0 에 저장된 문서의 쪽 수", () => {
  const pagesOf = async (body: string): Promise<number[]> => {
    const { hwpx, hwp } = await readBoth(body, r => r.metadata!.pageCount!)
    return [hwpx, hwp, (await renderHwpxPages(await pack(body))).pageSvgs.size]
  }
  const head = p("제목", 0, { pre: sectionPr() })

  it("앞 쪽에 자리가 남으면 세지 않는다. 뒤에 글이 있으면 센다", async () => {
    assert.deepEqual(await pagesOf(head + p("본문", 1600) + p("", 0)), [1, 1, 1])
    assert.deepEqual(await pagesOf(head + p("본문", 1600) + p("", 0) + p("", 1600)), [1, 1, 1])
    assert.deepEqual(await pagesOf(head + p("본문", 1600) + p("", 0) + p("끝", 1600)), [2, 2, 2])
  })
  it("앞 쪽이 찼으면 센다", async () => {
    const full = Array.from({ length: 40 }, (_, k) => p("글", 1600 * (k + 1))).join("")
    assert.deepEqual(await pagesOf(head + full + p("", 0)), [2, 2, 2])
  })
  it("글자처럼 놓은 본문보다 큰 그림 뒤 빈 문단은 다음 쪽이다", async () => {
    assert.deepEqual(await pagesOf(head + p("", 1600) + p("", 0, { pre: box(66000, true) }).replace(/vertsize="\d+" textheight="\d+"/, 'vertsize="66000" textheight="66000"') + p("", 0)), [3, 3, 3])
  })
})
