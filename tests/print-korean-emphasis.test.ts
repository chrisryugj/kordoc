/** PDF(renderHtml): 조사가 붙는 한국어 강조와 가린 이름의 별을 HWPX 생성과 같게 읽는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, renderHtml } from "../src/index.js"
import { budget } from "./time-budget.js"

const body = (md: string): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md))![1].trim()
const inline = (md: string): string => body(md).replace(/^<p>|<\/p>$/g, "")

describe("renderHtml 의 별 강조", () => {
  it("문장부호로 끝난 강조 뒤에 조사가 붙어도 별이 찍히지 않는다", () => {
    assert.equal(inline("**전담기관(비영리)**의 지정"), "<strong>전담기관(비영리)</strong>의 지정")
    assert.equal(inline("**‘인용’**은 **99.9%**가"), "<strong>‘인용’</strong>은 <strong>99.9%</strong>가")
    assert.equal(inline("*가(나)*는 ***다(라)***를"), "<em>가(나)</em>는 <em><strong>다(라)</strong></em>를")
    assert.equal(inline("**契約(案)**書"), "<strong>契約(案)</strong>書")
  })

  it("글에 붙어 문장부호로 시작하는 강조도 읽는다", () => {
    assert.equal(inline("사업**(신규)**은"), "사업<strong>(신규)</strong>은")
    assert.equal(inline("| 가 |\n|---|\n| 나**(다)**라 |").includes("<td>나<strong>(다)</strong>라</td>"), true)
  })

  it("가린 이름과 번호의 별은 글자로 남는다", () => {
    for (const s of ["홍*동, 김*수", "홍**, 김**", "010-****-1234, 010-****-5678", "900101-1******", "단가*, 수량*", "가로*세로*높이"]) assert.equal(inline(s), s)
  })

  it("별이 이스케이프됐거나 안쪽이 빈칸이면 전처럼 글자다", () => {
    assert.equal(inline("\\*\\*가(나)\\*\\*는"), "**가(나)**는")
    assert.equal(inline("4 * 5 * 6, 가 ** 나 ** 다"), "4 * 5 * 6, 가 ** 나 ** 다")
    assert.equal(inline("`**가(나)**는`"), "<code>**가(나)**는</code>")
  })

  it("로마자 글과 밑줄 강조의 판정은 바뀌지 않는다", () => {
    assert.equal(inline("**a(b)**c __가__ snake_case_name"), "**a(b)**c <strong>가</strong> snake_case_name")
    assert.equal(inline("**bold** *it* ***both***"), "<strong>bold</strong> <em>it</em> <em><strong>both</strong></em>")
  })

  it("같은 원고로 만든 HWPX 와 굵은 글이 같다", async () => {
    const md = "**전담기관(비영리)**의 지정, 홍*동 사업**(신규)**은 **“나”**와"
    const r = await parse(await markdownToHwpx(md))
    assert.ok(r.success)
    const bold = (s: string, re: RegExp): string[] => [...s.matchAll(re)].map(m => m[1])
    assert.deepEqual(bold(inline(md), /<strong>(.*?)<\/strong>/g), bold(r.markdown, /\*\*(.*?)\*\*/g))
  })

  it("별이 많아도 글 길이에 비례한다", () => {
    const t = performance.now()
    for (const s of ["**가(", "홍*동, ", "가**(나)**", "*a"]) renderHtml(s.repeat(20_000))
    assert.ok(performance.now() - t < budget(6000))
  })
})
