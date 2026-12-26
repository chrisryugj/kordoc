/**
 * ODT 양식 컨트롤(ODF 1.3 3부 §13): 값은 office:forms 에 있고 본문에는 draw:control 자리만 있어, 채운 양식의 값이 경고 없이 빠졌다.
 * HWPX·HWP5 양식 개체와 같은 표시(☐·☑·○·●)로 놓인 자리에 낸다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const URN = "urn:oasis:names:tc:opendocument:xmlns:"
const NS = [
  `xmlns:o="${URN}office:1.0"`, `xmlns:t="${URN}text:1.0"`, `xmlns:g="${URN}table:1.0"`, `xmlns:s="${URN}style:1.0"`,
  `xmlns:d="${URN}drawing:1.0"`, `xmlns:f="${URN}form:1.0"`, `xmlns:l="http://www.w3.org/1999/xlink"`,
].join(" ")

async function odt(controls: string, body: string, header?: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:body><o:text><o:forms><f:form>${controls}</f:form></o:forms>${body}</o:text></o:body></o:document-content>`)
  if (header) zip.file("styles.xml", `<o:document-styles ${NS} o:version="1.3"><o:master-styles><s:master-page s:name="Standard"><s:header>${header}</s:header></s:master-page></o:master-styles></o:document-styles>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

const at = (id: string) => `<d:control d:control="${id}"/>`

async function md(controls: string, body: string, header?: string): Promise<string> {
  const r = await parse(await odt(controls, body, header))
  if (!r.success) assert.fail(r.error)
  return r.markdown
}

describe("ODT 양식 컨트롤", () => {
  it("선택 상자는 지금 상태(current-state)를 먼저, 없으면 처음 상태(state)를 본다", async () => {
    const out = await md(
      `<f:checkbox f:id="a" f:label="동의" f:current-state="checked"/>
       <f:checkbox f:id="b" f:label="미동의" f:state="checked" f:current-state="unchecked"/>
       <f:checkbox f:id="c" f:label="우편" f:state="checked"/>
       <f:checkbox f:id="d" f:current-state="unknown" f:is-tristate="true"/>`,
      `<t:p>개인정보:${at("a")}${at("b")}끝</t:p><t:p>${at("c")}</t:p><t:p>${at("d")}</t:p>`)
    assert.equal(out, "개인정보: ☑ 동의 ☐ 미동의 끝\n\n☑ 우편\n\n☐")
  })

  it("라디오 단추·입력 칸·목록 상자의 값을 낸다", async () => {
    const out = await md(
      `<f:radio xml:id="r1" f:name="성별" f:label="남" f:current-selected="true"/><f:radio xml:id="r2" f:name="성별" f:label="여"/>
       <f:text f:id="n" f:value="처음" f:current-value="홍길동"/>
       <f:textarea f:id="m"><t:p>첫 줄</t:p><t:p>둘째 줄</t:p></f:textarea>
       <f:number f:id="q" f:value="12"/>
       <f:combobox f:id="k" f:current-value="서울"><f:item f:label="부산"/></f:combobox>
       <f:listbox f:id="l" f:multiple="true"><f:option f:label="월" f:selected="true" f:current-selected="false"/><f:option f:label="화" f:current-selected="true"/><f:option f:selected="true">수</f:option></f:listbox>`,
      `<t:p>${at("r1")}${at("r2")}</t:p><t:p>성명${at("n")}</t:p><t:p>${at("m")}</t:p><t:p>${at("q")}</t:p><t:p>${at("k")}${at("l")}</t:p>`)
    assert.equal(out, "● 남 ○ 여\n\n성명 홍길동\n\n첫 줄\n둘째 줄\n\n12\n\n서울 화, 수")
  })

  it("표 칸·글상자·문단 밖·하위 양식의 컨트롤도 놓인 자리에 낸다", async () => {
    const out = await md(
      `<f:form><f:checkbox f:id="a" f:label="참석" f:current-state="checked"/></f:form><f:fixed-text f:id="b" f:label="신청 구분"/><f:text f:id="c" f:value="상자"/>`,
      `${at("b")}<g:table><g:table-column g:number-columns-repeated="2"/><g:table-row><g:table-cell><t:p>여부</t:p></g:table-cell><g:table-cell><t:p>${at("a")}</t:p></g:table-cell></g:table-row></g:table>
       <t:p><d:frame><d:text-box>${at("c")}</d:text-box></d:frame></t:p>`)
    assert.ok(out.startsWith("신청 구분"), out)
    assert.ok(out.includes("| 여부 | ☑ 참석 |"), out)
    assert.ok(out.endsWith("상자"), out)
  })

  it("값에 든 태그·달러 글자는 이스케이프하고, 같은 컨트롤을 여러 번 가리켜도 된다", async () => {
    const out = await md(`<f:text f:id="a" f:value="$5 &lt;b&gt;굵게"/>`, `<t:p>${at("a")}</t:p><t:p>${at("a")}</t:p>`)
    const [first, second] = out.split("\n\n")
    assert.equal(first, second)
    assert.ok(first.includes("\\$5") && first.includes("\\<b>"), out)
  })

  it("암호·숨은 값·파일 경로·인쇄하지 않는 단추, 없는 컨트롤과 머리글 컨트롤은 내지 않는다", async () => {
    const out = await md(
      `<f:password f:id="p" f:value="secret1"/><f:hidden f:id="h" f:value="secret2"/><f:file f:id="u" f:current-value="C:\\Users\\secret3"/>
       <f:button f:id="x" f:label="secret4" f:printable="false"/><f:button f:id="y" f:label="제출"/><f:checkbox f:id="z" f:label="secret5"/>`,
      `<t:p>본문${["p", "h", "u", "x", "y", "없음"].map(at).join("")}</t:p>`, `<t:p>기관${at("z")}</t:p>`)
    assert.equal(out, "기관\n\n본문 제출")
  })
})
