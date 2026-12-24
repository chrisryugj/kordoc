/**
 * 56차 리뷰: ODT 위·아래첨자(style:text-position super/sub)를 보지 않아 "10⁴" 가 "104", "H₂O" 가 "H2O"(값이 바뀜).
 * DOCX·PPTX·HWPX 는 <sup>·<sub>. 글자 스타일 위치를 숨김처럼 부모 스타일·바깥 span 에서 물려받는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3"'
async function odt(body: string, auto = "", styles = ""): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<office:document-content ${NS}>${auto ? `<office:automatic-styles>${auto}</office:automatic-styles>` : ""}<office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  if (styles) zip.file("styles.xml", `<office:document-styles ${NS}><office:styles>${styles}</office:styles></office:document-styles>`)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}
const style = (name: string, pos: string, parent = "") =>
  `<style:style style:name="${name}" style:family="text"${parent ? ` style:parent-style-name="${parent}"` : ""}>${pos ? `<style:text-properties style:text-position="${pos}"/>` : ""}</style:style>`

test("ODT 위·아래첨자는 <sup>·<sub> 로(10⁴ → 10<sup>4</sup>, H₂O → H<sub>2</sub>O)", async () => {
  const r = await parse(await odt('<text:p>면적 10<text:span text:style-name="T1">4</text:span>, 물 H<text:span text:style-name="T2">2</text:span>O</text:p>',
    style("T1", "super 58%") + style("T2", "sub 58%")))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("10<sup>4</sup>") && r.markdown.includes("H<sub>2</sub>O"), r.markdown)
})

test("ODT 첨자: 비율 값·부모 스타일·바깥 span 을 따르고, 0% 는 보통 위치", async () => {
  const auto = style("P1", "33% 58%") + style("N1", "-33% 58%") + style("C1", "", "Base") + style("Z1", "0% 100%")
  const named = style("Base", "super 58%")
  const r = await parse(await odt(
    '<text:p>a<text:span text:style-name="P1">b</text:span> c<text:span text:style-name="N1">d</text:span> e<text:span text:style-name="C1">f</text:span>' +
    ' x<text:span text:style-name="P1">n<text:span>+</text:span><text:span text:style-name="Z1">0</text:span></text:span></text:p>', auto, named))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("a<sup>b</sup>") && r.markdown.includes("c<sub>d</sub>") && r.markdown.includes("e<sup>f</sup>"), r.markdown)
  assert.ok(r.markdown.includes("x<sup>n+</sup>0"), r.markdown)
})

test("ODT 글자 크기가 그대로면(100%) 올리거나 내린 글도 첨자가 아니다(Word 의 글자 위치 w:position)", async () => {
  const r = await parse(await odt('<text:p><text:span text:style-name="U">사업비</text:span> <text:span text:style-name="D">총액</text:span> m<text:span text:style-name="P">2</text:span> n<text:span text:style-name="S">3</text:span></text:p>',
    style("U", "7% 100%") + style("D", "-5% 100%") + style("P", "33% 58%") + style("S", "super 100%")))
  assert.equal(r.success && r.markdown.trim(), "사업비 총액 m<sup>2</sup> n<sup>3</sup>")
})

test("ODT 첨자 표지와 원문 글자 \"<sub>\"(span 경계에서 나뉜 것 포함)는 섞이지 않는다", async () => {
  const r = await parse(await odt('<text:p>글자 &lt;su<text:span>b&gt;</text:span> 와 m<text:span text:style-name="T1">2</text:span> 와 $5</text:p>', style("T1", "super 58%")))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("\\<sub>") && r.markdown.includes("m<sup>2</sup>") && r.markdown.includes("\\$5"), r.markdown)
  const off = await parse(await odt('<text:p>m<text:span text:style-name="T1">2</text:span></text:p>', style("T1", "super 58%")), { scriptTags: false })
  assert.ok(off.success && off.markdown.trim() === "m2", off.success ? off.markdown : "")
})

test("ODT 숨긴 문단 안에서 보이게 되돌린 span 도 첨자를 따른다", async () => {
  const auto = '<style:style style:name="H" style:family="paragraph"><style:text-properties text:display="none"/></style:style>' +
    '<style:style style:name="V" style:family="text"><style:text-properties text:display="true" style:text-position="super 58%"/></style:style>'
  const r = await parse(await odt('<text:p>보임</text:p><text:p text:style-name="H">숨김<text:span text:style-name="V">2</text:span></text:p>', auto))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("<sup>2</sup>") && !r.markdown.includes("숨김"), r.markdown)
})
