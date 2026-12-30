/** PDF(renderHtml): 원고의 HTML 주석을 본문에 찍지 않는다 (HWPX 생성과 같은 stripHtmlComments) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHtml } from "../src/index.js"

const body = (md: string): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md))![1].trim()

describe("renderHtml 의 HTML 주석", () => {
  it("줄 전체·글 가운데·여러 줄 주석을 뺀다", () => {
    assert.equal(body("가\n\n<!-- 메모 -->\n\n나"), "<p>가</p>\n<p>나</p>")
    assert.equal(body("앞 <!-- 메모 --> 뒤"), "<p>앞 뒤</p>")
    assert.equal(body("가\n\n<!-- 메모\n\n둘째 줄 -->\n\n나"), "<p>가</p>\n<p>나</p>")
  })

  it("주석 바로 아래의 마크다운을 글자로 두지 않는다", () => {
    assert.equal(body("<!-- 확인: --> \n**굵은 글**\n\n- 항목"), "<p><strong>굵은 글</strong></p>\n<ul>\n<li>항목</li>\n</ul>")
  })

  it("GFM 표 관계 표지(tableFormat \"gfm\")도 뺀다", () => {
    const md = "<!-- <table id=\"t2\" parent=\"t1\" row=\"1\" col=\"1\" /> -->\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |"
    assert.ok(body(md).startsWith("<table>"))
  })

  it("코드 안, 이스케이프한 표지, 닫히지 않은 주석은 글자로 남긴다", () => {
    assert.equal(body("`<!-- 코드 -->`"), "<p><code>&lt;!-- 코드 --&gt;</code></p>")
    assert.match(body("```html\n<!-- 코드 -->\n```"), /&lt;!-- 코드 --&gt;/)
    assert.equal(body("\\<!-- 글자 -->"), "<p>&lt;!-- 글자 --&gt;</p>")
    assert.match(body("<!-- 열림\n\n본문"), /&lt;!-- 열림[\s\S]*본문/)
  })

  it("주석을 걷어 낸 자리에서 허용하지 않는 태그가 살아나지 않는다", () => {
    for (const md of ["<scr<!-- -->ipt>alert(1)</script>", "<img src=x <!-- -->onerror=alert(1)>", "<<!-- -->script>alert(1)</script>", "[가](java<!-- -->script:alert(1))"]) {
      assert.doesNotMatch(body(md), /<script|<img|href="javascript/i, md)
    }
  })
})
