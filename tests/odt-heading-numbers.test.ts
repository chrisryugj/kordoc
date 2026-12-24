/** ODT 제목 번호: styles.xml 의 text:outline-style(ODF 1.3 3부 §16.36). 번호는 화면에 그려질 뿐 text:h 글에는 없다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = [
  `xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"`,
  `xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"`,
  `xmlns:s="urn:oasis:names:tc:opendocument:xmlns:style:1.0"`,
  `xmlns:g="urn:oasis:names:tc:opendocument:xmlns:table:1.0"`,
].join(" ")

const level = (n: number, attrs: string) => `<t:outline-level-style t:level="${n}" ${attrs}/>`
/** "제1장", "1.1", "1.1.1" */
const CHAPTERS = level(1, `s:num-format="1" s:num-prefix="제" s:num-suffix="장"`)
  + level(2, `s:num-format="1" t:display-levels="2"`) + level(3, `s:num-format="1" t:display-levels="3"`)
const h = (n: number, text: string, attrs = "") => `<t:h t:outline-level="${n}" ${attrs}>${text}</t:h>`

async function lines(body: string, outline: string, o: { styles?: string; auto?: string; master?: string } = {}): Promise<string[]> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:automatic-styles>${o.auto ?? ""}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  zip.file("styles.xml", `<o:document-styles ${NS} o:version="1.3"><o:styles>${o.styles ?? ""}<t:outline-style s:name="Outline">${outline}</t:outline-style></o:styles>`
    + `<o:master-styles>${o.master ?? ""}</o:master-styles></o:document-styles>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return r.markdown.split(/\n+/).filter(Boolean)
}

describe("ODT 제목 번호 (text:outline-style)", () => {
  it("수준별 번호를 제목 글 앞에 붙이고, 윗 수준이 나오면 아랫 수준을 다시 센다", async () => {
    assert.deepEqual(await lines(h(1, "총칙") + h(2, "목적") + `<t:p>글</t:p>` + h(2, "정의") + h(3, "용어") + h(1, "보칙") + h(2, "위임"), CHAPTERS),
      ["# 제1장 총칙", "## 1.1 목적", "글", "## 1.2 정의", "### 1.2.1 용어", "# 제2장 보칙", "## 2.1 위임"])
  })

  it("번호만 있는 수준은 화면처럼 점 없이 낸다", async () => {
    assert.deepEqual(await lines(h(1, "개요"), level(1, `s:num-format="1"`)), ["# 1 개요"])
  })

  it("LibreOffice 기본값(num-format 빈 값)·num-format 없는 수준은 번호가 없다", async () => {
    assert.deepEqual(await lines(h(1, "개요") + h(2, "배경"), level(1, `s:num-format=""`) + level(2, "")), ["# 개요", "## 배경"])
  })

  it("is-list-header 제목은 번호도 세기도 없고, start-value·restart-numbering 은 다시 센다", async () => {
    assert.deepEqual(await lines(h(1, "머리말", `t:is-list-header="true"`) + h(1, "가") + h(1, "나", `t:restart-numbering="true" t:start-value="5"`) + h(1, "다")
      + h(1, "라", `t:restart-numbering="true"`), level(1, `s:num-format="1" s:num-suffix="."`)), ["# 머리말", "# 1. 가", "# 5. 나", "# 6. 다", "# 1. 라"])
  })

  it("글 없는 제목도 번호를 센다", async () => {
    assert.deepEqual(await lines(h(1, "가") + h(1, "") + h(1, "다"), CHAPTERS), ["# 제1장 가", "# 제3장 다"])
  })

  it("문단 스타일이 제 목록 양식을 정한 제목은 제목 번호를 받지 않는다 (부모에서 물려받고, 빈 값은 물려받지 않는다)", async () => {
    const style = (name: string, parent: string, list?: string) =>
      `<s:style s:name="${name}" s:family="paragraph" ${parent ? `s:parent-style-name="${parent}"` : ""} ${list === undefined ? "" : `s:list-style-name="${list}"`}/>`
    const styles = style("Own", "", "WWNum1") + style("Same", "", "Outline")
    const auto = style("P1", "Own") + style("P2", "Own", "") + style("P3", "Same")
    assert.deepEqual(await lines(h(1, "가", `t:style-name="P1"`) + h(1, "나", `t:style-name="P2"`) + h(1, "다", `t:style-name="P3"`), CHAPTERS, { styles, auto }),
      ["# 가", "# 제1장 나", "# 제2장 다"])
  })

  it("목록 안 제목은 목록 번호를, 머리글의 제목은 번호를 받지 않는다", async () => {
    const auto = `<t:list-style s:name="L"><t:list-level-style-number t:level="1" s:num-format="1" s:num-prefix="부록 "/></t:list-style>`
    const master = `<s:master-page s:name="Standard"><s:header>${h(1, "머리글")}</s:header></s:master-page>`
    assert.deepEqual(await lines(`<t:list t:style-name="L"><t:list-item>${h(1, "서식")}</t:list-item></t:list>` + h(1, "총칙"), CHAPTERS, { auto, master }),
      ["머리글", "# 부록 1 서식", "# 제1장 총칙"])
  })

  it("표 칸·구역 안 제목도 문서 차례대로 센다", async () => {
    const out = await lines(h(1, "가") + `<t:section t:name="S">${h(1, "나")}</t:section>` + h(1, "다"), CHAPTERS)
    assert.deepEqual(out, ["# 제1장 가", "# 제2장 나", "# 제3장 다"])
  })

  it("손상 파일의 큰 수준·표시 수준 값은 문서를 막지 않는다", async () => {
    const out = await lines(h(4000000000, "가") + h(1, "나"), level(4000000000, `s:num-format="1" t:display-levels="4000000000"`) + level(1, `s:num-format="1" t:display-levels="999999999"`))
    assert.deepEqual(out, ["###### 가", "# 1 나"])
  })
})
