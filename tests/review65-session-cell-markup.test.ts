/**
 * 65차 리뷰: HwpxSession 칸 편집이 IR 표기(첨자 표지·\$)를 글자 그대로 써 한글에 "40m<sup>2</sup>"·"\$7" 이 보였다(문단 편집은 53차에
 * 고쳤고 칸만 빠졌다). 첨자 칸은 반대로 잠겼다고 알렸다. 바이트는 모두 합성
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { HwpxSession, markdownToHwpx, patchHwpx, type BlockEdit } from "../src/index.js"

const docOf = async (md: string): Promise<Uint8Array> => new Uint8Array(await markdownToHwpx(md))
const section = async (b: Uint8Array): Promise<string> => (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("string")
const runs = async (b: Uint8Array): Promise<string[]> => [...(await section(b)).matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(m => m[1])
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

describe("칸 편집은 IR 표기를 서식과 원래 글자로 쓴다 (65차)", () => {
  const MD = "| 항목 | 단위 | 금액 |\n| --- | --- | --- |\n| 면적 | 30m<sup>2</sup> | \\$5 |\n| 농도 | CO<sub>2</sub> 양 | 100 |\n"

  it("첨자·\\$ 칸은 편집 가능하고, 고친 글자만 바뀌며 patchHwpx 와 바이트가 같다", async () => {
    const doc = await docOf(MD)
    const s = await HwpxSession.open(doc)
    const bi = tableAt(s)
    const cap = s.capability(bi).cells!
    for (const [r, c] of [[1, 1], [1, 2], [2, 1]]) assert.equal(cap[r][c].editable, true, `${r},${c}: ${cap[r][c].reason}`)
    const md = s.markdown
    const res = await s.patchBlocks([{ blockIndex: bi, cells: [
      { row: 1, col: 1, text: "40m<sup>2</sup>" }, { row: 1, col: 2, text: "\\$7" }, { row: 2, col: 1, text: "CO<sub>2</sub> 총량" },
    ] }])
    assert.equal(res.applied, 3)
    assert.deepEqual(res.skipped, [])
    assert.deepEqual((await runs(res.data!)).slice(-9), ["면적", "40m", "2", "$7", "농도", "CO", "2", " 총량", "100"])
    const cells = s.blocks[bi].table!.cells
    assert.deepEqual([cells[1][1].text, cells[1][2].text, cells[2][1].text], ["40m<sup>2</sup>", "\\$7", "CO<sub>2</sub> 총량"])
    const same = await patchHwpx(doc, md.replace("30m", "40m").replace("\\$5", "\\$7").replace("양", "총량"))
    assert.equal(same.applied, 3)
    assert.deepEqual(res.data, same.data)
  })

  it("평문($7)으로 넘겨도 같다. 무변경 글(평문·블록 글)은 다시 쓰지 않는다", async () => {
    const doc = await docOf(MD)
    const a = await editCell(doc, 1, 2, () => "$7")
    assert.equal(a.after, "\\$7")
    for (const t of ["$5", "\\$5"]) {
      const b = await editCell(doc, 1, 2, () => t)
      assert.equal(b.res.applied, 0)
      assert.deepEqual(b.res.skipped, [])
      assert.deepEqual(b.res.data, doc)
    }
    const c = await editCell(doc, 1, 1, () => "30m<sup>2</sup>")
    assert.deepEqual(c.res.data, doc)
  })

  it("새로 넣은 첨자는 첨자 글자 모양으로 쓴다. 첨자 칸에 같은 평문(30m2)을 넘기면 무변경", async () => {
    const doc = await docOf(MD)
    const a = await editCell(doc, 2, 2, () => "10<sup>4</sup>")
    assert.equal(a.res.applied, 1)
    assert.equal(a.after, "10<sup>4</sup>", JSON.stringify(a.res.skipped))
    const b = await editCell(doc, 1, 1, () => "30m2")
    assert.equal(b.after, "30m<sup>2</sup>")
    assert.deepEqual(b.res.data, doc)
  })

  it("글자 * ~ ` \\ 와 \"<sub>\"·\"<br>\" 가 든 칸은 그 글자 그대로 남는다", async () => {
    const z = await JSZip.loadAsync(await docOf("| 가 | 나 |\n| --- | --- |\n| 자리 | 2 |\n"))
    const sec = await z.file("Contents/section0.xml")!.async("string")
    z.file("Contents/section0.xml", sec.replace("<hp:t>자리</hp:t>", () => "<hp:t>*주* a~b~c `코드` C:\\길 &lt;sub&gt; &lt;br&gt; 옛말</hp:t>"))
    const doc = new Uint8Array(await z.generateAsync({ type: "uint8array" }))
    const { res, after, before } = await editCell(doc, 1, 0, t => t.replace("옛말", "새말"))
    assert.equal(res.applied, 1)
    assert.deepEqual(res.skipped, [])
    assert.equal(after, before.replace("옛말", "새말"))
    assert.ok((await runs(res.data!)).includes("*주* a~b~c `코드` C:\\길 &lt;sub&gt; &lt;br&gt; 새말"), JSON.stringify(await runs(res.data!)))
  })
})
