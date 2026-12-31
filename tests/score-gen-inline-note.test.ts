/**
 * 생성 재현(gen-repro): kordoc 파서가 낸 인라인 각주 표기("회의1), … (주: 1) 주석 글)")를 다시 각주 개체로.
 * 종전엔 참조 부호 "1)" 과 "(주: …)" 가 본문 글자로 남아 정답지 문단과 짝을 못 맺었다(33586650, 12문단).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { extractFootnoteDefs } from "../src/shared/md-footnotes.js"

async function section(md: string, opts = {}): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, opts))
  return zip.file("Contents/section0.xml")!.async("string")
}

describe("인라인 각주 표기 → 각주 개체", () => {
  it("본문 참조 부호 자리에 [^id] 를 두고 주석 글을 정의로 뺀다", () => {
    const { md, defs } = extractFootnoteDefs("ㅇ 인재 양성전략회의1), 발표(’23.2.) (주: 1) 윤석열 정부, 협의체 출범(’23.2.1))")
    assert.equal(defs.size, 1)
    assert.match(md, /^ㅇ 인재 양성전략회의\[\^[^\]]+\], 발표\(’23\.2\.\)$/)
    assert.equal([...defs.values()][0], "윤석열 정부, 협의체 출범(’23.2.1)")
  })

  it("주석 여럿(; 로 이음)은 본문 부호 순서대로 짝짓는다", () => {
    const { md, defs } = extractFootnoteDefs("가1) 나2) 다 (주: 1) 첫 주석; 2) 둘째 주석)")
    assert.equal(defs.size, 2)
    const ids = [...md.matchAll(/\[\^([^\]]+)\]/g)].map(m => m[1])
    assert.deepEqual(ids.map(id => defs.get(id)), ["첫 주석", "둘째 주석"])
  })

  it("괄호 안 부호(LINC2) 3.0)도 참조 자리로 읽는다", () => {
    const { md } = extractFootnoteDefs("□ 산학연협력 선도대학 육성사업(LINC2) 3.0) (주: 2) 산학연협력 사업)")
    assert.match(md, /\(LINC\[\^[^\]]+\] 3\.0\)$/)
  })

  it("본문에 부호 자리가 없으면 그대로 둔다: (1)·11) 은 참조 부호가 아니다", () => {
    const line = "(1) 항목 11) 글 (주: 1) 없음)"
    const { md, defs } = extractFootnoteDefs(line)
    assert.equal(md, line)
    assert.equal(defs.size, 0)
  })

  it("표 줄·코드 펜스 안은 바꾸지 않는다", () => {
    const src = "| 가1) | 나 (주: 1) 칸 주석) |\n\n```\n글1) (주: 1) 코드)\n```"
    const { md, defs } = extractFootnoteDefs(src)
    assert.equal(md, src)
    assert.equal(defs.size, 0)
  })

  it("방침서 생성본에 각주 개체가 들고 본문엔 (주: 글자가 없다", async () => {
    const sec = await section("# 제목\n\nㅇ 인재 양성전략회의1), 발표 (주: 1) 협의체 출범)", { gongmun: { preset: "bangchim" } })
    assert.match(sec, /<hp:footNote /)
    assert.doesNotMatch(sec, /<hp:t>[^<]*\(주: /)
    assert.doesNotMatch(sec, /양성전략회의1\)/)
  })

  it("다시 읽으면 같은 표기로 돌아온다(왕복)", async () => {
    const md = "ㅇ 인재 양성전략회의1), 발표(’23.2.) (주: 1) 윤석열 정부, 협의체 출범(’23.2.1))"
    const r = await parse(Buffer.from(await markdownToHwpx(md)))
    assert.ok(r.markdown.includes(md), r.markdown)
  })
})
