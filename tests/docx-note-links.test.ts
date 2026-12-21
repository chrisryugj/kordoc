/** DOCX 각주·미주 안 하이퍼링크: 주소는 그 파트의 관계(word/_rels/footnotes.xml.rels·endnotes.xml.rels)에 있다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, p, W_NS } from "./review46-ooxml.js"

const HYPERLINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
const rels = (...items: Array<[id: string, target: string]>) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, target]) =>
    `<Relationship Id="${id}" Type="${HYPERLINK}" Target="${target}" TargetMode="External"/>`).join("")}</Relationships>`
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const link = (id: string, text: string) => `<w:hyperlink r:id="${id}">${run(text)}</w:hyperlink>`
const note = (kind: "footnote" | "endnote", id: number, xml: string) => `<w:${kind} w:id="${id}"><w:p>${xml}</w:p></w:${kind}>`
const notes = (kind: "footnote" | "endnote", ...items: string[]) => `<?xml version="1.0"?><w:${kind}s ${W_NS}>${items.join("")}</w:${kind}s>`
const ref = (kind: "footnote" | "endnote", id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`

async function markdown(body: string, files: Record<string, string>, relationships?: string): Promise<string> {
  const r = await parse(await makeDocx(body, { files, relationships }))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.success ? r.markdown.trim() : ""
}

describe("DOCX 각주·미주 안 하이퍼링크", () => {
  it("각주 출처의 주소를 [글](주소) 로 낸다", async () => {
    assert.equal(await markdown(`<w:p>${run("고용률은 올랐다")}${ref("footnote", 2)}</w:p>`, {
      "word/footnotes.xml": notes("footnote", note("footnote", 2, run("출처: ") + link("rId1", "통계청") + run(", 2026."))),
      "word/_rels/footnotes.xml.rels": rels(["rId1", "https://example.com/a?x=1&amp;y=2"]),
    }), "고용률은 올랐다 (주: 출처: [통계청](https://example.com/a?x=1&y=2), 2026.)")
  })

  it("미주와 표 칸 각주도 같다", async () => {
    assert.equal(await markdown(`<w:p>${run("본문")}${ref("endnote", 2)}</w:p>`, {
      "word/endnotes.xml": notes("endnote", note("endnote", 2, link("rId1", "누리집"))),
      "word/_rels/endnotes.xml.rels": rels(["rId1", "https://example.com/end"]),
    }), "본문 (주: [누리집](https://example.com/end))")
    const cell = (xml: string) => `<w:tc><w:p>${xml}</w:p></w:tc>`
    assert.ok((await markdown(`<w:tbl><w:tr>${cell(run("항목"))}${cell(run("금액") + ref("footnote", 2))}</w:tr><w:tr>${cell(run("가"))}${cell(run("1"))}</w:tr></w:tbl>`, {
      "word/footnotes.xml": notes("footnote", note("footnote", 2, link("rId1", "고시"))),
      "word/_rels/footnotes.xml.rels": rels(["rId1", "https://example.com/law"]),
    })).includes("금액 (주: [고시](https://example.com/law))"))
  })

  it("관계 id 는 파트마다 따로다: 본문·각주·미주의 같은 rId1 이 제 주소를 가리킨다", async () => {
    assert.equal(await markdown(`<w:p>${link("rId1", "본문")}${ref("footnote", 2)}${ref("endnote", 2)}</w:p>`, {
      "word/footnotes.xml": notes("footnote", note("footnote", 2, link("rId1", "각주"))),
      "word/_rels/footnotes.xml.rels": rels(["rId1", "https://example.com/foot"]),
      "word/endnotes.xml": notes("endnote", note("endnote", 2, link("rId1", "미주"))),
      "word/_rels/endnotes.xml.rels": rels(["rId1", "https://example.com/end"]),
    }, `<Relationship Id="rId1" Type="${HYPERLINK}" Target="https://example.com/body" TargetMode="External"/>`),
    "[본문](https://example.com/body) (주: [각주](https://example.com/foot) [미주](https://example.com/end))")
  })

  it("관계가 없거나 허용하지 않는 주소면 종전처럼 글만 낸다", async () => {
    const footnotes = notes("footnote", note("footnote", 2, link("rId1", "출처")))
    const body = `<w:p>${run("본문")}${ref("footnote", 2)}</w:p>${p("끝")}`
    assert.equal(await markdown(body, { "word/footnotes.xml": footnotes }), "본문 (주: 출처)\n\n끝")
    assert.equal(await markdown(body, { "word/footnotes.xml": footnotes, "word/_rels/footnotes.xml.rels": rels(["rId1", "javascript:alert(1)"]) }), "본문 (주: 출처)\n\n끝")
    assert.equal(await markdown(body, { "word/footnotes.xml": footnotes, "word/_rels/footnotes.xml.rels": "<깨진" }), "본문 (주: 출처)\n\n끝")
  })
})
