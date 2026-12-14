/**
 * 65차 리뷰: HwpxSession 칸 편집. 중첩 표가 든 칸을 편집 가능하다고 알리고, 고치면 중첩 표 글까지 평탄화한 칸 글 전체를 칸 문단에 한 번 더
 * 썼다(applied 1, skipped 0). 세션이 받는 칸 글은 어느 표의 글인지 가릴 수 없어 잠그고 건너뛴다. 바이트는 모두 합성
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { HwpxSession, markdownToHwpx, type BlockEdit } from "../src/index.js"

const docOf = async (md: string): Promise<Uint8Array> => new Uint8Array(await markdownToHwpx(md))
const tableAt = (s: HwpxSession): number => s.blocks.findIndex(b => b.type === "table")

/** 칸 하나를 고친다: 세션 결과와 다시 연 칸 글 */
async function editCell(doc: Uint8Array, row: number, col: number, to: (t: string) => string) {
  const s = await HwpxSession.open(doc)
  const bi = tableAt(s)
  const before = s.blocks[bi].table!.cells[row][col].text
  const editable = s.capability(bi).cells![row][col].editable
  const edit: BlockEdit = { blockIndex: bi, cells: [{ row, col, text: to(before) }] }
  const res = await s.patchBlocks([edit])
  assert.ok(res.success, res.error)
  return { s, res, before, editable, after: s.blocks[bi].table!.cells[row][col].text }
}

describe("중첩 표가 든 칸은 잠그고 건너뛴다 (65차)", () => {
  for (const [name, cell] of [["중첩 표만", "<table><tr><td>제목</td><td>동물 번식 보고</td></tr></table>"], ["글과 중첩 표", "안내 글<table><tr><td>제목</td><td>동물 번식 보고</td></tr></table>"]] as const) {
    it(name, async () => {
      const doc = await docOf(`머리\n\n<table>\n<tr><td>구분</td><td>${cell}</td></tr>\n<tr><td>비고</td><td>없음</td></tr>\n</table>\n\n끝`)
      const { s, res, before, editable, after } = await editCell(doc, 0, 1, t => t.replace("번식", "이동"))
      assert.match(before, /동물 번식 보고/, "시험 전제: 칸 글에 중첩 표 글이 평탄화돼 있다")
      assert.ok(s.blocks[tableAt(s)].table!.cells[0][1].blocks?.some(b => b.type === "table"), "시험 전제: 중첩 표")
      assert.equal(editable, false)
      assert.equal(res.applied, 0)
      assert.equal(res.skipped.length, 1)
      assert.match(res.skipped[0].reason, /중첩표/)
      assert.equal(after, before)
      assert.deepEqual(res.data, doc)
    })
  }

  it("같은 표의 글 칸은 전처럼 고친다", async () => {
    const doc = await docOf(`머리\n\n<table>\n<tr><td>구분</td><td><table><tr><td>가</td><td>나</td></tr></table></td></tr>\n<tr><td>비고</td><td>없음</td></tr>\n</table>\n\n끝`)
    const { res, editable, after } = await editCell(doc, 1, 1, () => "있음")
    assert.equal(editable, true)
    assert.equal(res.applied, 1)
    assert.equal(after, "있음")
  })
})
