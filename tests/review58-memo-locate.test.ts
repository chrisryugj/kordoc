/**
 * 58차 리뷰: 메모가 뒤 문단부터 붙으면(PPTX 새 메모는 단 순서) locateMemoBlocks 가 메모마다 블록을 처음부터 다시 찾아 메모 수 × 블록 수였다.
 * 같은 글 블록은 색인으로 찾는다. 표 칸 메모는 종전처럼 표 블록, 같은 글이 여럿이면 앞 메모 블록부터
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { locateMemoBlocks } from "../src/memo-notes.js"
import type { IRBlock, MemoNote } from "../src/types.js"
import { AC, P188, REL18, pptx, shape, slide } from "./review58-pptx.js"

/** 도형 하나에 문단 n 개, 새 메모 n 개가 txMk 로 뒤 문단부터 하나씩 */
async function reversedAnchors(n: number): Promise<ArrayBuffer> {
  let paras = "", cms = ""
  for (let k = 0; k < n; k++) paras += `<a:p><a:r><a:t>q${String(k).padStart(7, "0")}</a:t></a:r></a:p>`
  for (let k = n - 1; k >= 0; k--) {
    cms += `<p188:cm authorId="a"><ac:txMkLst ${AC}><ac:spMk id="2"/><ac:txMk cp="${k * 9}" len="8"/></ac:txMkLst><p188:txBody><a:p><a:r><a:t>m</a:t></a:r></a:p></p188:txBody></p188:cm>`
  }
  return pptx(slide(shape(2, paras)), `<Relationship Id="rIdM" Type="${REL18}/comments" Target="../comments/modernComment_1.xml"/>`,
    { "ppt/comments/modernComment_1.xml": `<p188:cmLst ${P188}>${cms}</p188:cmLst>` })
}

test("메모가 뒤 문단부터 붙어도 블록 찾기가 메모 수에 비례(4배 크기에 시간 8배 아래)", async () => {
  const time = async (n: number) => {
    const buf = await reversedAnchors(n)
    const t = performance.now()
    const r = await parse(buf)
    const ms = performance.now() - t
    assert.ok(r.success && r.memos?.length === n)
    // 메모 k 는 뒤에서 k 번째 문단 블록
    assert.equal(r.memos![0].blockIndex, n - 1)
    assert.equal(r.memos![n - 1].blockIndex, 0)
    return ms
  }
  await time(500) // 데우기
  const small = await time(2000), large = await time(8000)
  assert.ok(large < small * 8, `메모·문단 2,000개 ${small.toFixed(0)}ms → 8,000개 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배, 선형이면 4배)`)
})

const p = (text: string): IRBlock => ({ type: "paragraph", text })
const memo = (paragraph: string): MemoNote => ({ text: "m", anchor: paragraph, paragraph, offset: 0 })

test("블록 고르기는 종전과 같다: 표 칸 메모는 표, 같은 글이 둘이면 앞 메모 블록부터", () => {
  const table: IRBlock = { type: "table", table: { rows: 1, cols: 2, cells: [[{ text: "합계", colSpan: 1, rowSpan: 1 }, { text: "10", colSpan: 1, rowSpan: 1 }]], hasHeader: false } }
  const blocks = [p("머리"), table, p("합계"), p("반복"), p("가운데"), p("반복")]
  const got = locateMemoBlocks(blocks, [memo("합계"), memo("가운데"), memo("반복"), memo("머리"), memo("반복")]).map(m => m.blockIndex)
  // 합계 → 표(1), 가운데 → 4, 반복 → 4 뒤의 5, 머리 → 0, 반복 → 0 뒤의 첫 3
  assert.deepEqual(got, [1, 4, 5, 0, 3])
})
