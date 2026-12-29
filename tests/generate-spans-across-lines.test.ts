/** 마크다운 → HWPX: 줄을 넘는 굵게·링크의 표지가 글자로 찍히지 않는다. 한 줄 = 한 문단은 그대로다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { closeSpansPerLine } from "../src/hwpx/md-line-spans.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const same = (md: string) => assert.equal(closeSpansPerLine(md), md)

describe("줄을 넘는 굵게와 링크", () => {
  it("줄마다 닫고 다시 연다", () => {
    assert.equal(closeSpansPerLine("앞 **가\n나** 뒤"), "앞 **가**\n**나** 뒤")
    assert.equal(closeSpansPerLine("**가 \n나\n다** 뒤 **라**"), "**가**\n**나**\n**다** 뒤 **라**")
    assert.equal(closeSpansPerLine("앞 [가\n나](https://a.kr/x_(1)) 뒤"), "앞 [가](https://a.kr/x_(1))\n[나](https://a.kr/x_(1)) 뒤")
    assert.equal(closeSpansPerLine("**[가\n나](#a)**"), "**[가](#a)**\n**[나](#a)**")
  })

  it("목록 항목에 이어지는 줄과 인용도 같다", () => {
    assert.equal(closeSpansPerLine("- **가\n  나** 뒤\n- 다"), "- **가**\n  **나** 뒤\n- 다")
    assert.equal(closeSpansPerLine("* **가\n  나**"), "* **가**\n  **나**")
    assert.equal(closeSpansPerLine("> **가\n> 나**"), "> **가**\n> **나**")
  })

  it("다른 블록과 짝짓지 않는다", () => {
    same("**가\n\n나**")
    same("- **가\n- 나**")
    same("# **가\n나**")
    same("**가\n| 나** | 다 |\n|---|---|")
    same("> **가\n나**")
    same("**가\n---\n나**")
  })

  it("코드·이스케이프·가린 글자·각주 표시의 별은 그대로다", () => {
    same("`**가`\n나**")
    same("\\*\\*가\n나**")
    same("```\n**가\n나**\n```")
    same("단가*\n수량*")
    same("단가** 적용\n수량** 적용")
    same("010-****-1234\n010-****-5678")
    same("홍**\n김**")
  })

  it("HWPX 에 굵은 글과 링크로 들어가고 문단 수는 종전과 같다", async () => {
    const hwpx = await markdownToHwpx("이번 사업은 **올해 안에\n마치는 것을** 목표로 한다. [공고\n원문](https://a.kr) 참고")
    const section = async (b: ArrayBuffer) => (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("string")
    const xml = await section(hwpx), plain = await section(await markdownToHwpx("이번 사업은\n목표로 한다.\n참고"))
    assert.equal(xml.match(/<hp:p /g)!.length, plain.match(/<hp:p /g)!.length)
    assert.equal(xml.match(/name="Path">https:\/\/a\.kr</g)!.length, 2)
    const r = await parse(hwpx)
    assert.ok(r.success)
    assert.ok(!/\\\*|\\\[/.test(r.markdown), r.markdown)
  })

  it("긴 주소가 줄 수만큼 불어나지 않는다", () => {
    const md = `[${"가\n".repeat(20_000)}나](https://a.kr/${"x".repeat(20_000)})`
    same(md)
  })

  it("짝 없는 표지가 많아도 줄 수에 비례한다", () => {
    const t = performance.now()
    closeSpansPerLine("**가 [나\n".repeat(50_000))
    closeSpansPerLine("**가\n나** [다\n라](#a)\n".repeat(20_000))
    closeSpansPerLine("[".repeat(100_000) + "\n](#")
    const ms = performance.now() - t
    assert.ok(ms < budget(3_000), `${ms.toFixed(0)}ms`)
  })
})
