/** 변경 추적으로 문단 표지를 지운 문단(w:pPr > w:rPr > w:del)은 뒤 문단과 한 문단이다(ECMA-376 17.13.5.15). 빈 문단으로 남아 번호를 하나 먹었다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

const GONE = `<w:rPr><w:del w:id="1" w:author="a"/></w:rPr>`
const NUM = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`
const DEL = (t: string) => `<w:del w:id="2" w:author="a"><w:r><w:delText>${t}</w:delText></w:r></w:del>`
const para = (ppr: string, inner: string) => P(`<w:pPr>${ppr}</w:pPr>${inner}`)
const numbering = { "word/numbering.xml": WPART("numbering", `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`) }
async function lines(body: string): Promise<string[]> {
  const r = await parse(await docx(body, `<Relationship Id="n" Type="${REL}/numbering" Target="numbering.xml"/>`, numbering))
  assert.equal(r.success, true)
  return r.success ? r.markdown.trim().split(/\n+/) : []
}

describe("DOCX 문단 표지를 지운 문단", () => {
  it("문단째 지운 항목은 번호를 세지 않는다 (끝·표 앞에서도)", async () => {
    const gone = para(NUM + GONE, DEL("지움"))
    assert.deepEqual(await lines(para(NUM, R("하나")) + gone + gone + para(NUM, R("둘"))), ["1. 하나", "2. 둘"])
    assert.deepEqual(await lines(para(NUM, R("하나")) + gone + `<w:tbl><w:tr><w:tc>${para(NUM, R("칸"))}${gone}</w:tc><w:tc>${para(NUM, R("칸"))}</w:tc></w:tr></w:tbl>`),
      ["1. 하나", "| 2. 칸 | 3. 칸 |", "| --- | --- |"])
  })

  it("표지만 지운 문단은 뒤 문단과 이어지고 뒤 문단의 속성을 쓴다", async () => {
    assert.deepEqual(await lines(para(GONE, R("앞 ")) + `<w:bookmarkStart w:id="9" w:name="b"/>` + para(GONE, R("가운데 ")) + para(NUM, R("뒤")) + para(NUM, R("다음"))),
      ["1. 앞 가운데 뒤", "2. 다음"])
  })

  it("옮긴 문단의 옛 자리도 번호를 세지 않는다", async () => {
    const from = para(NUM + `<w:rPr><w:moveFrom w:id="3" w:author="a"/></w:rPr>`, `<w:moveFrom w:id="4" w:author="a">${R("옮김")}</w:moveFrom>`)
    const to = para(NUM + `<w:rPr><w:moveTo w:id="5" w:author="a"/></w:rPr>`, `<w:moveTo w:id="6" w:author="a">${R("옮김")}</w:moveTo>`)
    assert.deepEqual(await lines(from + para(NUM, R("하나")) + to), ["1. 하나", "2. 옮김"])
  })

  it("바로 뒤가 표이거나 구역 끝을 든 문단의 글은 그대로 남는다", async () => {
    assert.deepEqual(await lines(para(GONE, R("표 앞")) + `<w:tbl><w:tr><w:tc>${P(R("칸"))}</w:tc></w:tr></w:tbl>` + para(GONE + `<w:sectPr/>`, R("구역 끝")) + P(R("새 구역"))),
      ["표 앞", "칸", "구역 끝", "새 구역"])
  })

  it("지운 문단이 많아도 시간이 문단 수에 비례한다", async () => {
    const t = performance.now()
    assert.deepEqual(await lines(para(GONE, R("가")).repeat(20_000) + P(R("끝"))), ["가".repeat(20_000) + "끝"])
    assert.ok(performance.now() - t < budget(5_000))
  })
})
