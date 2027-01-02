/** DOCX 장식 첫 글자(w:framePr w:dropCap, ECMA-376 1부 §17.3.1.11): 떼어 둔 첫 글자는 바로 뒤 문단과 화면에서 한 문단이다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

const cap = (t: string, kind = "drop", ppr = "") => P(`<w:pPr>${ppr}<w:framePr w:dropCap="${kind}" w:lines="3" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/></w:pPr>${t && R(t)}`)
const TABLE = `<w:tbl><w:tr><w:tc>${P(R("칸"))}</w:tc></w:tr></w:tbl>`
async function lines(body: string): Promise<string[]> {
  const r = await parse(await docx(body))
  assert.ok(r.success)
  return r.markdown.trim().split(/\n+/)
}

describe("DOCX 장식 첫 글자", () => {
  it("첫 글자를 뒤 문단 첫머리에 잇는다 (본문·여백 자리 모두)", async () => {
    assert.deepEqual(await lines(P(R("앞")) + cap("대") + P(R("한민국은 민주공화국이다."))), ["앞", "대한민국은 민주공화국이다."])
    assert.deepEqual(await lines(cap("T", "margin") + `<w:bookmarkStart w:id="1" w:name="b"/>` + P(`<w:pPr><w:jc w:val="both"/></w:pPr>${R("he quick fox")}`)), ["The quick fox"])
  })

  it("뒤 문단의 속성을 쓴다 (제목·표 칸 안)", async () => {
    assert.deepEqual(await lines(cap("개") + P(`<w:pPr><w:outlineLvl w:val="0"/></w:pPr>${R("요")}`)), ["# 개요"])
    assert.deepEqual(await lines(`<w:tbl><w:tr><w:tc>${cap("가")}${P(R("나다"))}</w:tc><w:tc>${P(R("라"))}</w:tc></w:tr></w:tbl>`), ["| 가나다 | 라 |", "| --- | --- |"])
  })

  it("dropCap 이 none 인 틀, 뒤가 표이거나 문단이 없는 것은 그대로", async () => {
    assert.deepEqual(await lines(cap("대", "none") + P(R("한민국"))), ["대", "한민국"])
    assert.deepEqual(await lines(cap("가") + TABLE + P(R("나")) + cap("다")), ["가", "칸", "나", "다"])
  })

  it("줄지어 온 첫 글자도 차례대로, 시간은 문단 수에 비례한다", async () => {
    assert.deepEqual(await lines(cap("가") + cap("나") + P(R("다"))), ["가나다"])
    const t = performance.now()
    assert.deepEqual(await lines(cap("가").repeat(20_000) + P(R("끝"))), ["가".repeat(20_000) + "끝"])
    assert.equal((await lines(cap("가").repeat(20_000) + TABLE)).length, 20_001)
    assert.ok(performance.now() - t < budget(8_000))
  })
})
