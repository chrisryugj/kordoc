/**
 * DOCX 쪽 범위(pages): 쪽을 걸친 문단은 문단 안 쪽 표지(w:lastRenderedPageBreak)에서 가른다. 맞춤법 표지(w:proofErr)·책갈피·메모 범위처럼
 * 글이 없는 표지나 쪽 표지를 품지 않은 링크가 하나만 있어도 가르지 않아, 요청하지 않은 쪽의 글이 나오거나 요청한 쪽의 글이 빠졌다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
const BREAK = `<w:r><w:lastRenderedPageBreak/><w:t xml:space="preserve">둘째쪽 글</w:t></w:r>`
const LINK = `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>`

async function read(paragraph: string, pages?: string) {
  const doc = await makeDocx(`<w:p>${paragraph}</w:p>`, {
    relationships: LINK,
    files: { "docProps/app.xml": '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>' },
  })
  const r = await parse(Uint8Array.from(doc).buffer, pages ? { pages } : {})
  if (!r.success) assert.fail(r.error)
  return { markdown: r.markdown.trim(), approx: (r.warnings ?? []).filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").length }
}

const MARKERS: Record<string, string> = {
  "맞춤법 표지": '<w:proofErr w:type="spellStart"/>',
  "책갈피": '<w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/>',
  "메모 범위": '<w:commentRangeStart w:id="3"/><w:commentRangeEnd w:id="3"/>',
  "편집 허용 범위": '<w:permStart w:id="5" w:edGrp="everyone"/><w:permEnd w:id="5"/>',
}
for (const [name, marker] of Object.entries(MARKERS)) {
  test(`${name}가 든 문단도 쪽 표지에서 가른다`, async () => {
    const p = marker + run("첫쪽 ") + marker + BREAK + marker
    assert.deepEqual(await read(p, "1"), { markdown: "첫쪽", approx: 0 })
    assert.deepEqual(await read(p, "2"), { markdown: "둘째쪽 글", approx: 0 })
    assert.deepEqual(await read(p), { markdown: "첫쪽 둘째쪽 글", approx: 0 })
  })
}

test("쪽 표지를 품지 않은 링크는 제 쪽 조각에 주소째 남는다", async () => {
  const p = `<w:hyperlink r:id="rId9">${run("누리집")}</w:hyperlink>` + BREAK
  assert.deepEqual(await read(p, "1"), { markdown: "[누리집](https://example.com/)", approx: 0 })
  assert.deepEqual(await read(p, "2"), { markdown: "둘째쪽 글", approx: 0 })
})

test("쪽 표지를 품은 링크와 필드가 든 문단은 종전대로 가르지 않고 근사임을 알린다", async () => {
  for (const p of [run("첫쪽 ") + `<w:hyperlink r:id="rId9">${run("링")}${BREAK}</w:hyperlink>`, run("첫쪽 ") + `<w:fldSimple w:instr="REF a">${run("값")}</w:fldSimple>` + BREAK]) {
    const got = await read(p, "1")
    assert.match(got.markdown, /둘째쪽/)
    assert.equal(got.approx, 1)
  }
})
