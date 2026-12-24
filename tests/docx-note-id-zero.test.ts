/** DOCX 각주·미주: 구분선은 번호가 아니라 w:type 으로 가린다 (ECMA-376 1부 §17.11, w:type 이 없으면 normal) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, W_NS } from "./review46-ooxml.js"

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const note = (kind: string, id: number, text: string, type = "") => `<w:${kind} ${type && `w:type="${type}"`} w:id="${id}"><w:p>${run(text)}</w:p></w:${kind}>`
const notes = (kind: string, ...items: string[]) => `<?xml version="1.0"?><w:${kind}s ${W_NS}>${items.join("")}</w:${kind}s>`
const ref = (kind: string, id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`

async function markdown(body: string, files: Record<string, string>): Promise<string> {
  const r = await parse(await makeDocx(body, { files }))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.success ? r.markdown.trim() : ""
}

describe("DOCX 각주 번호 0", () => {
  it("번호가 0 부터인 각주·미주의 첫 글이 빠지지 않는다", async () => {
    for (const kind of ["footnote", "endnote"]) {
      assert.equal(await markdown(`<w:p>${run("가")}${ref(kind, 0)}</w:p><w:p>${run("나")}${ref(kind, 1)}</w:p>`, {
        [`word/${kind}s.xml`]: notes(kind, note(kind, 0, "첫 주"), note(kind, 1, "둘째 주", "normal")),
      }), "가 (주: 첫 주)\n\n나 (주: 둘째 주)")
    }
  })

  it("구분선(w:type)은 번호가 무엇이든 각주 글이 아니다", async () => {
    assert.equal(await markdown(`<w:p>${run("가")}${ref("footnote", 0)}${ref("footnote", 1)}${ref("footnote", 2)}${ref("footnote", 3)}</w:p>`, {
      "word/footnotes.xml": notes("footnote", note("footnote", 0, "선", "separator"), note("footnote", 1, "이어짐 선", "continuationSeparator"),
        note("footnote", 2, "이어짐 안내", "continuationNotice"), note("footnote", 3, "진짜 주")),
    }), "가 (주: 진짜 주)")
  })
})
