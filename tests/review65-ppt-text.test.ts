/** 65회차: .ppt 글이 빠지거나 값이 바뀌던 것 (워드아트·첨자·쪽 번호 자리·글 양식) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { deck, fopt, OTHER, shape, text, textBox, utf16 } from "./review65-ppt-build.js"

async function read(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const r = await parse(file, options)
  assert.ok(r.success, r.success ? "" : r.error)
  return r
}

describe("PPT 워드아트 (gtextUNICODE)", () => {
  it("글상자가 없는 워드아트의 글을 문단으로: 줄마다 문단, 글머리 없음, 글상자가 있으면 글상자 글만", async () => {
    const wordArt = (s: string) => fopt([0x0004, 0], [0x00c0, utf16(s + "\0")], [0x00c5, utf16("돋움\0")])
    const r = await read(deck([{ shapes: [
      shape({ fopt: wordArt("2026년 예산\r\n설명회 $5") }),
      textBox("일시: 12월 20일"),
      shape({ fopt: wordArt(" ") }),
      shape({ fopt: wordArt("옛 글"), box: text(OTHER, "새 글") }),
    ] }]))
    assert.equal(r.markdown, "2026년 예산\n\n설명회 \\$5\n\n일시: 12월 20일\n\n새 글")
    assert.deepEqual(r.blocks.map(b => b.type), ["paragraph", "paragraph", "paragraph", "paragraph"])
    assert.equal(r.warnings, undefined)
  })
})
