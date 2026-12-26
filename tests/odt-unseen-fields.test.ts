/**
 * ODT 에서 화면에 나오지 않는 필드의 글: 스크립트 필드(ODF 1.3 3부 §7.7.9)의 소스, 조건이 참인 숨은 글(§7.7.4)·숨은 문단(§7.7.11).
 * 종전엔 본문 글에 섞여 나왔다. 숨긴 글(text:display="none")과 같이 빼고 HIDDEN_TEXT_FILTERED 로 알린다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const URN = "urn:oasis:names:tc:opendocument:xmlns:"
const NS = `xmlns:o="${URN}office:1.0" xmlns:t="${URN}text:1.0" xmlns:g="${URN}table:1.0" xmlns:s="${URN}style:1.0" xmlns:c="${URN}script:1.0" xmlns:l="http://www.w3.org/1999/xlink"`

async function run(body: string, styles = ""): Promise<{ md: string; hidden: boolean }> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:automatic-styles>${styles}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return { md: r.markdown, hidden: !!r.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED") }
}

const para = (hidden: boolean) => `<t:hidden-paragraph t:condition="ooow:X" t:is-hidden="${hidden}"/>`

describe("ODT 화면에 나오지 않는 필드", () => {
  it("스크립트 필드의 소스 코드는 내지 않는다", async () => {
    assert.deepEqual(await run(`<t:p>앞<t:script c:language="JavaScript">alert("x")</t:script>뒤</t:p>`), { md: "앞뒤", hidden: true })
    // 바깥 파일을 가리키는 스크립트는 글이 없어 알리지 않는다
    assert.deepEqual(await run(`<t:p>앞<t:script c:language="JavaScript" l:href="a.js"/>뒤</t:p>`), { md: "앞뒤", hidden: false })
  })

  it("숨은 글 필드는 조건이 참일 때만 뺀다", async () => {
    const field = (attr: string) => `<t:p>앞<t:hidden-text t:condition="ooow:X" ${attr} t:string-value="내부용">내부용</t:hidden-text>뒤</t:p>`
    assert.deepEqual(await run(field(`t:is-hidden="true"`)), { md: "앞뒤", hidden: true })
    assert.deepEqual(await run(field(`t:is-hidden="false"`)), { md: "앞내부용뒤", hidden: false })
    assert.deepEqual(await run(field("")), { md: "앞내부용뒤", hidden: false })
  })

  it("숨은 문단 필드는 그 문단을 통째로 빼고, 거짓인 필드가 하나라도 있으면 보인다", async () => {
    assert.deepEqual(await run(`<t:p>공개</t:p><t:p>${para(true)}비공개</t:p>`), { md: "공개", hidden: true })
    assert.deepEqual(await run(`<t:p>공개</t:p><t:p>${para(false)}보임</t:p>`), { md: "공개\n\n보임", hidden: false })
    assert.deepEqual(await run(`<t:p>${para(true)}둘 중<t:span>${para(false)}</t:span> 하나</t:p>`), { md: "둘 중 하나", hidden: false })
    // 보이게 되돌리는 글자 스타일도 숨은 문단 안에서는 소용없다
    const shown = `<s:style s:name="V" s:family="text"><s:text-properties t:display="true"/></s:style>`
    assert.deepEqual(await run(`<t:p>공개</t:p><t:p><t:span t:style-name="V">${para(true)}비공개</t:span></t:p>`, shown), { md: "공개", hidden: true })
  })

  it("표 칸·제목·목록 항목에서도 같다", async () => {
    const cell = (body: string) => `<g:table-cell>${body}</g:table-cell>`
    const { md } = await run(
      `<t:h t:outline-level="1">${para(true)}숨은 제목</t:h><t:list><t:list-item><t:p>항목</t:p></t:list-item><t:list-item><t:p>${para(true)}숨은 항목</t:p></t:list-item></t:list>
       <g:table><g:table-column g:number-columns-repeated="2"/><g:table-row>${cell("<t:p>칸</t:p>")}${cell(`<t:p>${para(true)}숨은 칸</t:p><t:p>보이는 칸</t:p>`)}</g:table-row></g:table>`)
    assert.ok(!md.includes("숨은"), md)
    assert.ok(md.includes("항목") && md.includes("| 칸 | 보이는 칸 |"), md)
  })

  it("각주 안의 숨은 문단 필드는 각주 문단만 숨긴다", async () => {
    const { md } = await run(`<t:p>본문<t:note t:note-class="footnote"><t:note-citation>1</t:note-citation><t:note-body><t:p>${para(true)}숨은 각주</t:p><t:p>출처</t:p></t:note-body></t:note></t:p>`)
    assert.ok(md.includes("본문") && md.includes("출처") && !md.includes("숨은"), md)
  })
})
