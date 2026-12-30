/** PDF: 문서에서 읽은 문단의 줄바꿈을 지킨다 (blocksToPdf 기본, renderHtml·markdownToPdf 는 breaks 옵션) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToPdf, markdownToPdf, parse, renderHtml, type IRBlock } from "../src/index.js"
import { findChromiumPath } from "../src/print/renderer.js"

const body = (md: string, breaks?: boolean): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md, { breaks }))![1].trim()

describe("renderHtml 의 breaks 옵션", () => {
  it("켜면 문단·목록·인용 안의 줄바꿈이 <br> 이 된다", () => {
    assert.equal(body("일시: 12월\n장소: 회의실", true), "<p>일시: 12월<br>\n장소: 회의실</p>")
    assert.equal(body("- 하나\n  이어서", true), "<ul>\n<li>하나<br>\n이어서</li>\n</ul>")
    assert.match(body("> 가\n> 나", true), /가<br>\n나/)
  })

  it("기본은 종전 그대로다", () => {
    assert.equal(body("일시: 12월\n장소: 회의실"), "<p>일시: 12월\n장소: 회의실</p>")
    assert.equal(body("일시: 12월\n장소: 회의실", false), "<p>일시: 12월\n장소: 회의실</p>")
  })

  it("한 번 켠 것이 다음 호출에 남지 않는다", () => {
    body("가\n나", true)
    assert.equal(body("가\n나"), "<p>가\n나</p>")
  })

  it("코드 블록과 표에는 <br> 을 더하지 않는다", () => {
    assert.doesNotMatch(body("```\n가\n나\n```\n\n| 가 |\n|---|\n| 나 |", true), /<br>/)
  })
})

describe("blocksToPdf 의 줄바꿈", { skip: findChromiumPath() ? false : "Chromium 없음" }, () => {
  const lines = async (pdf: Buffer): Promise<string[]> => {
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    return r.markdown.split("\n").map(l => l.trim()).filter(Boolean)
  }
  // 한글 글꼴이 없는 CI 실행기에서는 PDF 에 한글이 들어가지 않아 영문·숫자로 잰다
  const blocks: IRBlock[] = [{ type: "paragraph", text: "Date: 12 30\nPlace: Hall A\nCount: 5" }]

  it("문단 안에서 나눈 줄이 한 줄로 붙지 않는다", async () => {
    assert.deepEqual(await lines(await blocksToPdf(blocks)), ["Date: 12 30", "Place: Hall A", "Count: 5"])
  })

  it("breaks: false 와 markdownToPdf 기본은 한 줄로 잇는다", async () => {
    const joined = ["Date: 12 30 Place: Hall A Count: 5"]
    assert.deepEqual(await lines(await blocksToPdf(blocks, { breaks: false })), joined)
    assert.deepEqual(await lines(await markdownToPdf(blocks[0].text!)), joined)
  })
})
