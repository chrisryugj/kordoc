/** 강제 줄바꿈이 든 문단의 강조, 들여 쓴 강조 문단의 빈칸 정리 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { blocksToMarkdown, compare, fillFormFields, markdownToHwpx, parse, patchHwpx } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const SRC = "머리 줄\n\n앞말 **굵은 글** 뒷말\n\n| 항목 | 내용 |\n| --- | --- |\n| 가 | 보통 **강조** 끝 |\n"
const BR = "<hp:lineBreak/>"

async function doc(edit: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(SRC))
  const xml = await zip.file("Contents/section0.xml")!.async("string"), next = edit(xml)
  assert.notEqual(next, xml, "시험 문서를 고치지 못함")
  zip.file("Contents/section0.xml", Buffer.from(next, "utf8"))
  return zip.generateAsync({ type: "arraybuffer" })
}
const read = async (buf: ArrayBuffer | Uint8Array) => { const r = await parse(buf as ArrayBuffer); assert.ok(r.success); return r }
const md = async (buf: ArrayBuffer | Uint8Array): Promise<string> => (await read(buf)).markdown
const para = (...spans: NonNullable<IRBlock["spans"]>): string => blocksToMarkdown([{ type: "paragraph", text: spans.map(s => s.text).join(""), spans }])

describe("강제 줄바꿈이 든 문단의 강조", () => {
  it("줄마다 표지를 따로 여닫는다", async () => {
    assert.match(await md(await doc(x => x.replace("굵은 글", `굵은${BR}글`))), /^앞말 \*\*굵은\*\*\n\*\*글\*\* 뒷말$/m)
    assert.match(await md(await doc(x => x.replace("뒷말", `뒷말${BR}다음 줄`))), /^앞말 \*\*굵은 글\*\* 뒷말\n다음 줄$/m)
  })

  it("표 칸에서는 <br> 앞뒤로 나눈다", async () => {
    assert.match(await md(await doc(x => x.replace("강조", `강${BR}조`))), /\| 가 \| 보통 \*\*강\*\*<br>\*\*조\*\* 끝 \|/)
  })

  it("다시 만든 문서를 읽어도 같다", async () => {
    const one = await md(await doc(x => x.replace("강조", `강${BR}조`)))
    assert.equal(await md(await markdownToHwpx(one)), one)
  })

  it("줄바꿈이 든 강조 문단의 글을 patch 로 고친다", async () => {
    const buf = await doc(x => x.replace("굵은 글", `굵은${BR}글`)), before = await md(buf)
    for (const [a, b] of [["뒷말", "새말"], ["**글**", "**새 글**"], ["앞말", "첫말"]]) {
      const r = await patchHwpx(new Uint8Array(buf), before.replace(a, b))
      assert.ok(r.success && r.data)
      assert.equal(r.skipped.length, 0)
      assert.equal(await md(r.data), before.replace(a, b))
    }
  })

  it("강조만 다른 두 문서를 비교하면 그 문단이 바뀐 것으로 나온다", async () => {
    const a = await doc(x => x.replace("굵은 글", `굵은${BR}글`)), b = await doc(x => x.replace("굵은 글", `굵은${BR}글`).replace(/charPrIDRef="\d+"(><hp:t>굵은)/, `charPrIDRef="0"$1`))
    const r = await compare(a, b)
    assert.equal(r.stats.modified, 1)
  })
})

describe("강조가 든 문단의 빈칸", () => {
  it("앞뒤 빈칸을 지운다 (네 칸 들여쓰기는 코드 블록이 된다). 안쪽 빈칸은 둔다", () => {
    assert.equal(para({ text: "      " }, { text: "2. 서명부 1부.  끝.  ", bold: true }), "**2. 서명부 1부.  끝.**")
    assert.equal(para({ text: "     가. ", bold: true }, { text: " 나" }, { text: "  " }), "**가.**  나")
    assert.equal(para({ text: "\t" }, { text: " 다", underline: true }, { text: "\n  라" }), "<u>다</u>\n  라")
  })

  it("문단 첫머리의 코드 조각은 빈칸도 글이다", () => {
    assert.equal(para({ text: "a  b", code: true }, { text: "  끝 " }), "`a  b`  끝")
  })

  it("문단 안 빈 줄 뒤의 들여쓰기도 코드 블록이 되지 않는다", () => {
    assert.equal(para({ text: "가", bold: true }, { text: "\n\n\t나\n    다" }), "**가**\n\n나\n    다")
    assert.equal(blocksToMarkdown([{ type: "paragraph", text: "첫 문장\n\n\t둘째 문장\n\n  셋째 문장" }]), "첫 문장\n\n둘째 문장\n\n 셋째 문장")
    assert.equal(blocksToMarkdown([{ type: "paragraph", text: "가\n\n\t나", preserveWhitespace: true }]), "가\n\n\t나")
  })

  it("인용문은 줄마다 > 를 단다", () => {
    assert.equal(blocksToMarkdown([{ type: "paragraph", quote: true, text: "가\n나", spans: [{ text: "가\n나", bold: true }] }]), "> **가**\n> **나**")
  })
})

it("줄바꿈이 든 1칸 표의 이름표를 강조가 있어도 채운다", async () => {
  const blocks: IRBlock[] = [{ type: "table", table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "업 체 명 :\n대 표 자 :", colSpan: 1, rowSpan: 1, blocks: [
    { type: "paragraph", text: "업 체 명 :\n대 표 자 :", spans: [{ text: "업 체 명", bold: true }, { text: " :\n대 표 자 :" }] }] }]] } }]
  const r = fillFormFields(blocks, { "업체명": "가나상사", "대표자": "홍길동" })
  assert.equal(r.filled.length, 2)
  const out = blocksToMarkdown(r.blocks)
  assert.match(out, /가나상사/)
  assert.match(out, /홍길동/)
})
