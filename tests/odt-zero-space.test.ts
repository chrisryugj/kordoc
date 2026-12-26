/**
 * ODT text:s 의 text:c 는 0 도 되는 값이다(nonNegativeInteger, ODF 1.3 3부 §19.768). 종전엔 공백 0 개 하나로 문서 전체가 실패했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const URN = "urn:oasis:names:tc:opendocument:xmlns:"

async function run(body: string) {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content xmlns:o="${URN}office:1.0" xmlns:t="${URN}text:1.0" xmlns:g="${URN}table:1.0"><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  return parse(await zip.generateAsync({ type: "arraybuffer" }))
}

describe("ODT 공백 0 개", () => {
  it("text:c=\"0\" 은 공백 없이 읽고 나머지 글을 낸다", async () => {
    const r = await run(`<t:p>첫 문단</t:p><t:p>앞<t:s t:c="0"/>뒤<t:s t:c="2"/>끝<t:s/>.</t:p>`)
    if (!r.success) assert.fail(r.error)
    assert.equal(r.markdown, "첫 문단\n\n앞뒤  끝 .")
  })

  it("음수·글자 공백 수와 0 인 칸 반복 수(positiveInteger)는 종전처럼 손상으로 본다", async () => {
    for (const body of [
      `<t:p>앞<t:s t:c="-1"/>뒤</t:p>`,
      `<t:p>앞<t:s t:c="x"/>뒤</t:p>`,
      `<g:table><g:table-row><g:table-cell g:number-columns-repeated="0"><t:p>칸</t:p></g:table-cell></g:table-row></g:table>`,
    ]) assert.equal((await run(body)).success, false, body)
  })
})
