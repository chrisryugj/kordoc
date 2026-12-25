/** DOCX 글 없는 문단에 단 각주(그림·표 칸의 출처)와 칸 안 글상자의 각주가 경고 없이 빠졌다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const rels = `<Relationship Id="fn" Type="${REL}/footnotes" Target="footnotes.xml"/><Relationship Id="rIdP" Type="${REL}/image" Target="media/image1.png"/>`
const files = {
  "word/footnotes.xml": WPART("footnotes", [1, 2].map(n => `<w:footnote w:id="${n}">${P(R(`출처 ${n}`))}</w:footnote>`).join("")),
  "word/media/image1.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) as unknown as string,
}
const FN = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`
const PIC = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:imagedata r:id="rIdP" xmlns:r="${REL}"/></v:shape></w:pict></w:r>`
const TABLE = (cell: string) => `<w:tbl><w:tr><w:tc>${cell}</w:tc><w:tc>${P(R("값"))}</w:tc></w:tr></w:tbl>`
async function blocks(body: string): Promise<IRBlock[]> {
  const r = await parse(await docx(body, rels, files))
  assert.ok(r.success)
  return r.blocks
}

describe("DOCX 글 없는 문단의 각주", () => {
  it("본문: 각주만 든 빈 문단으로, 그림에 단 각주는 그림 뒤", async () => {
    assert.deepEqual((await blocks(P(FN(1)) + P(R("본문")))).map(b => [b.type, b.text, b.footnoteText]), [["paragraph", "", "출처 1"], ["paragraph", "본문", undefined]])
    assert.deepEqual((await blocks(P(PIC + FN(1)))).map(b => [b.type, b.footnoteText]), [["image", undefined], ["paragraph", "출처 1"]])
    const box = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${P(PIC + FN(2))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`
    assert.deepEqual((await blocks(P(R("앞") + box))).map(b => [b.type, b.footnoteText]), [["paragraph", undefined], ["image", undefined], ["paragraph", "출처 2"]])
  })

  it("표 칸: 칸 글 뒤 (주: …), 그림 칸은 그림 줄 뒤", async () => {
    const text = async (cell: string) => (await blocks(TABLE(cell)))[0].table!.cells[0][0].text
    assert.equal(await text(P(FN(1))), "(주: 출처 1)")
    assert.equal(await text(P(PIC + FN(1)) + P(R("설명") + FN(2))), "![image](image_001.png)\n(주: 출처 1)\n설명 (주: 출처 2)")
  })

  it("표 칸 안 글상자 문단의 각주", async () => {
    const box = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${P(R("상자 글") + FN(2))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`
    assert.equal((await blocks(TABLE(P(R("칸") + box))))[0].table!.cells[0][0].text, "칸\n상자 글 (주: 출처 2)")
  })

  it("숨긴 글(w:vanish)에 단 각주는 내지 않는다", async () => {
    const hidden = P(`<w:r><w:rPr><w:vanish/></w:rPr><w:t>숨김</w:t><w:footnoteReference w:id="1"/></w:r>`)
    assert.deepEqual(await blocks(hidden), [])
    assert.equal((await blocks(TABLE(hidden + P(R("칸")))))[0].table!.cells[0][0].text, "칸")
  })

  it("각주도 글도 없는 빈 문단은 종전처럼 내지 않는다", async () => {
    assert.deepEqual((await blocks(P("") + P(R("글")))).map(b => b.text), ["글"])
  })
})
