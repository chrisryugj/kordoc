/**
 * ODT 채울 자리 표지 text:placeholder(ODF 1.3 3부 §7.7.2): 글은 "여기에 무엇을 넣나" 안내라 문서 글이 아니다.
 * HWPX·HWP5 미기입 누름틀 안내문(#92)과 같이 기본은 빼고, includeFieldPlaceholders 로 남긴다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"

const NS = [
  `xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"`,
  `xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"`,
  `xmlns:g="urn:oasis:names:tc:opendocument:xmlns:table:1.0"`,
  `xmlns:l="http://www.w3.org/1999/xlink"`,
].join(" ")

async function odt(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

const ph = (text: string, type = "text") => `<t:placeholder t:placeholder-type="${type}" t:description="이름을 적으세요">${text}</t:placeholder>`

async function md(body: string, o?: ParseOptions): Promise<string> {
  const r = await parse(await odt(body), o)
  if (!r.success) assert.fail(r.error)
  return r.markdown
}

describe("ODT text:placeholder", () => {
  it("문단 안 채울 자리 안내문은 빼고 앞뒤 글은 남긴다", async () => {
    const out = await md(`<t:p>성명: ${ph("&lt;이름&gt;")} (서명)</t:p>`)
    assert.ok(out.includes("성명:") && out.includes("(서명)"), out)
    assert.ok(!out.includes("이름"), out)
  })

  it("안내문만 든 문단은 빠지고, 표 칸·링크·span 안도 같다", async () => {
    const table = `<g:table g:name="T"><g:table-column/><g:table-column/><g:table-row>`
      + `<g:table-cell><t:p>소속</t:p></g:table-cell><g:table-cell><t:p>${ph("&lt;부서&gt;")}</t:p></g:table-cell></g:table-row></g:table>`
    const out = await md(`<t:p>앞</t:p><t:p>${ph("&lt;제목&gt;")}</t:p>${table}<t:p><t:span>가 ${ph("&lt;그림&gt;", "image")}</t:span> <t:a l:href="https://example.com">링크 ${ph("&lt;글&gt;")}</t:a></t:p>`)
    for (const t of ["앞", "소속", "가", "링크"]) assert.ok(out.includes(t), out)
    for (const t of ["제목", "부서", "그림", "&lt;글"]) assert.ok(!out.includes(t), out)
    assert.ok(!out.includes("<글>"), out)
  })

  it("includeFieldPlaceholders 면 안내문도 낸다 (종전 출력)", async () => {
    const body = `<t:p>성명: ${ph("&lt;이름&gt;")}</t:p>`
    const out = await md(body, { includeFieldPlaceholders: true })
    assert.ok(out.includes("이름"), out)
  })

  it("채운 입력 칸(text:text-input)은 그대로", async () => {
    const out = await md(`<t:p>성명: <t:text-input t:description="이름">홍길동</t:text-input></t:p>`)
    assert.ok(out.includes("홍길동"), out)
  })
})
