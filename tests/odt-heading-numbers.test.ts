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
  `xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"`,
  `xmlns:x="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"`,
].join(" ")

const level = (n: number, attrs: string) => `<t:outline-level-style t:level="${n}" ${attrs}/>`
/** "제1장", "1.1", "1.1.1" */
const CHAPTERS = level(1, `s:num-format="1" s:num-prefix="제" s:num-suffix="장"`)
  + level(2, `s:num-format="1" t:display-levels="2"`) + level(3, `s:num-format="1" t:display-levels="3"`)
const h = (n: number, text: string, attrs = "") => `<t:h t:outline-level="${n}" ${attrs}>${text}</t:h>`

const style = (name: string, parent: string, list?: string) =>
  `<s:style s:name="${name}" s:family="paragraph" ${parent ? `s:parent-style-name="${parent}"` : ""} ${list === undefined ? "" : `s:list-style-name="${list}"`}/>`

async function read(body: string, outline: string, o: { styles?: string; auto?: string; master?: string } = {}) {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:automatic-styles>${o.auto ?? ""}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  zip.file("styles.xml", `<o:document-styles ${NS} o:version="1.3"><o:styles>${o.styles ?? ""}<t:outline-style s:name="Outline">${outline}</t:outline-style></o:styles>`
    + `<o:master-styles>${o.master ?? ""}</o:master-styles></o:document-styles>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return r
}
const lines = async (...args: Parameters<typeof read>): Promise<string[]> => (await read(...args)).markdown.split(/\n+/).filter(Boolean)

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

  // 아래 기대값은 LibreOffice 26.2 가 같은 문서를 그린 번호다
  it("목록 이름을 다른 것으로 정했거나 비운 제목은 번호도 세기도 없다 (가장 가까운 스타일의 것, 부모에서 물려받는다)", async () => {
    const styles = style("Own", "", "WWNum1") + style("Same", "", "Outline") + style("Off", "", "")
    const auto = style("P1", "Own") + style("P2", "Own", "") + style("P3", "Same") + style("P4", "", "") + style("P5", "Off") + style("P6", "Same", "Outline")
    const at = (name: string) => h(1, name, `t:style-name="${name}"`)
    assert.deepEqual(await lines(["P1", "P2", "P3", "P4", "P5", "P6", "Own", "Off", "Same"].map(at).join(""), CHAPTERS, { styles, auto }),
      ["# P1", "# P2", "# 제1장 P3", "# P4", "# P5", "# P6", "# Own", "# Off", "# 제2장 Same"])
  })

  it("건너뛴 상위 수준은 시작값으로 센 것으로 둔다: 하위 제목이 먼저 나와도 번호가 겹치지 않는다", async () => {
    const plain = level(1, `s:num-format="1"`) + level(2, `s:num-format="1" t:display-levels="2"`) + level(3, `s:num-format="1" t:display-levels="3"`)
    assert.deepEqual(await lines(h(2, "가") + h(1, "나") + h(2, "다"), plain), ["## 1.1 가", "# 2 나", "## 2.1 다"])
    assert.deepEqual(await lines(h(1, "가") + h(3, "나") + h(2, "다") + h(3, "라"), plain), ["# 1 가", "### 1.1.1 나", "## 1.2 다", "### 1.2.1 라"])
    // 번호 없는 수준(4)도 그 위 수준을 센 것으로 둔다. 목록 머리·목록 이름을 비운 제목은 아니다
    assert.deepEqual(await lines(h(1, "가") + h(4, "나") + h(2, "다"), plain), ["# 1 가", "#### 나", "## 1.2 다"])
    assert.deepEqual(await lines(h(3, "가", `t:is-list-header="true"`) + h(3, "나", `t:style-name="P1"`) + h(2, "다"), plain, { auto: style("P1", "", "") }), ["### 가", "### 나", "## 1.1 다"])
    assert.deepEqual(await lines(h(2, "가") + h(1, "나"), level(1, `s:num-format="1" t:start-value="5"`) + level(2, `s:num-format="1" t:display-levels="2" t:start-value="3"`)), ["## 5.3 가", "# 6 나"])
  })

  it("번호 모양(loext:num-list-format)에서 번호 없는 수준은 이음 글째 뺀다", async () => {
    const shape = (...patterns: string[]) => patterns.map((p, i) => level(i + 1, `s:num-format="${p ? 1 : ""}" x:num-list-format="${p}"`)).join("")
    assert.deepEqual(await lines(h(1, "총칙") + h(2, "목적") + h(3, "용어"), shape("", "%1%.%2%", "%1%.%2%.%3%")), ["# 총칙", "## 1 목적", "### 1.1 용어"])
    assert.deepEqual(await lines(h(1, "가") + h(3, "다"), shape("제%1%장", "", "제%1%장 %2%절 (%3%)")), ["# 제1장 가", "### 제1장 1) 다"])
  })

  it("번호가 붙은 제목의 메모는 같은 글의 앞 문단이 아니라 그 제목에 붙는다", async () => {
    const memo = (text: string) => `<o:annotation><t:p>${text}</t:p></o:annotation>`
    const r = await read(`<t:p>개요</t:p><t:p>배경${memo("앞 메모")}</t:p>` + h(1, `개요${memo("제목 메모")}`), CHAPTERS)
    assert.deepEqual(r.memos?.map(m => [m.text, m.blockIndex, m.paragraph, m.offset]), [["앞 메모", 1, "배경", 2], ["제목 메모", 2, "제1장 개요", 6]])
  })

  it("번호 모양·앞글이 아주 긴 손상 파일도 제목 수에 비례해 끝난다 (글 없는 제목은 라벨을 만들지 않는다)", async () => {
    const started = process.cpuUsage()
    const out = await lines(h(1, "가").repeat(5000), level(1, `s:num-format="1" x:num-list-format="${"%5%".repeat(100_000)}%1%"`))
    assert.equal(out.length, 5000)
    assert.equal((await lines("<t:h/>".repeat(200_000) + h(1, "끝"), level(1, `s:num-format="1" s:num-prefix="${"가".repeat(1_000_000)}"`)))[0].length, "# ".length + 1000 + "200001 끝".length)
    assert.deepEqual(await lines("<t:h/>".repeat(200_000) + `<t:p>끝</t:p>`, level(1, `s:num-format="1" x:num-list-format="${"%1%".repeat(333)}"`)), ["끝"])
    const { user, system } = process.cpuUsage(started)
    assert.ok((user + system) / 1e6 < 15, `${(user + system) / 1e6}초`)
  })

  // 아래 기대값도 LibreOffice 26.2 가 그린 번호다
  it("글상자 안 제목은 본문과 따로 글상자끼리 세고, 도형 글의 제목은 번호가 없다", async () => {
    const box = (inner: string) => `<d:frame><d:text-box>${inner}</d:text-box></d:frame>`
    const cell = (inner: string) => `<g:table><g:table-column/><g:table-row><g:table-cell>${inner}</g:table-cell></g:table-row></g:table>`
    assert.deepEqual(await lines(`<t:p>글${box(h(1, "상자 하나"))}</t:p>` + h(1, "본문 하나") + `<t:p>글${box(cell(h(1, "상자 표")) + h(2, "상자 둘"))}</t:p>` + h(1, "본문 둘") + h(2, "아래"), CHAPTERS),
      ["글", "# 제1장 상자 하나", "# 제1장 본문 하나", "글", "제2장 상자 표", "## 2.1 상자 둘", "# 제2장 본문 둘", "## 2.1 아래"])
    // 제목 속 글상자
    assert.deepEqual(await lines(h(1, `${box(h(1, "안쪽"))}바깥`) + h(1, "다음"), CHAPTERS), ["# 제1장 안쪽", "# 제1장 바깥", "# 제2장 다음"])
    assert.deepEqual(await lines(h(1, "하나") + `<t:p>글<d:custom-shape>${h(1, "도형")}</d:custom-shape></t:p>` + h(1, "둘"), CHAPTERS), ["# 제1장 하나", "글", "# 도형", "# 제2장 둘"])
  })

  it("LibreOffice 가 저장한 워드 글상자(자동 스타일의 부모가 Frame 인 도형) 안 제목은 글상자와 같이 센다", async () => {
    const graphic = (name: string, parent: string) => `<s:style s:name="${name}" s:family="graphic" s:parent-style-name="${parent}"/>`
    const auto = graphic("gr1", "Frame") + graphic("gr2", "Graphics")
    const shape = (kind: string, name: string, text: string) => `<t:p>글<d:${kind} d:style-name="${name}">${h(1, text)}</d:${kind}></t:p>`
    const box = `<t:p>글<d:frame><d:text-box>${h(1, "글상자")}</d:text-box></d:frame></t:p>`
    assert.deepEqual(await lines(h(1, "하나") + shape("custom-shape", "gr1", "도형") + box + shape("custom-shape", "gr1", "도형 둘") + h(1, "둘"), CHAPTERS, { auto }),
      ["# 제1장 하나", "글", "# 제1장 도형", "글", "# 제2장 글상자", "글", "# 제3장 도형 둘", "# 제2장 둘"])
    // 이름 있는 스타일을 바로 쓴 도형, 부모가 다른 도형, 스타일이 같아도 custom-shape 가 아닌 도형은 번호가 없다
    assert.deepEqual(await lines(shape("custom-shape", "Named", "도형"), CHAPTERS, { styles: graphic("Named", "Frame") }), ["글", "# 도형"])
    assert.deepEqual(await lines(shape("custom-shape", "gr2", "도형") + shape("rect", "gr1", "사각형"), CHAPTERS, { auto }), ["글", "# 도형", "글", "# 사각형"])
  })

  it("라벨이 비는 긴 번호 모양을 제목마다 다시 풀지 않는다", async () => {
    // 같은 문서도 CI 러너에 따라 3~7초로 오가 초 한도로는 재지 못한다: 짧은 모양과 견준다 (제목마다 풀면 4배가 넘는다)
    const cpu = async (pattern: string) => {
      const started = process.cpuUsage()
      assert.equal((await lines(h(1, "가").repeat(100_000), level(1, `s:num-format="1" x:num-list-format="${pattern}"`))).length, 100_000)
      const { user, system } = process.cpuUsage(started)
      return (user + system) / 1e6
    }
    await cpu("%5%") // 데우기
    const short = await cpu("%5%"), long = await cpu("%5%".repeat(333))
    assert.ok(long < short * 2.5, `짧은 모양 ${short}초, 긴 모양 ${long}초`)
  })

  it("목록 번호의 상위 수준: 번호 모양이 빈 수준은 이음 글째 빠지고, 글머리표 수준은 이음 글이 남는다", async () => {
    const second = (shape: string) => `<t:list-level-style-number t:level="2" s:num-format="1" s:num-suffix="." t:display-levels="2" ${shape}/>`
    const list = `<t:list t:style-name="L"><t:list-item><t:p>가</t:p><t:list><t:list-item><t:p>나</t:p></t:list-item><t:list-item><t:p>다</t:p></t:list-item></t:list></t:list-item></t:list>`
    for (const shape of [`x:num-list-format="%1%.%2%."`, ""]) {
      const read = (first: string) => lines(list, CHAPTERS, { auto: `<t:list-style s:name="L">${first}${second(shape)}</t:list-style>` })
      assert.deepEqual(await read(`<t:list-level-style-number t:level="1" s:num-format=""/>`), ["가", "1. 나", "2. 다"])
      assert.deepEqual(await read(`<t:list-level-style-bullet t:level="1" t:bullet-char="•"/>`), ["- 가", "  - .1. 나", "  - .2. 다"])
    }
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
