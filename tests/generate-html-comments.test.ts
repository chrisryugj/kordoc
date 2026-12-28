/** 마크다운 → HWPX: HTML 주석은 본문에 찍히지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"
import { stripHtmlComments } from "../src/hwpx/md-comments.js"
import { budget } from "./time-budget.js"

describe("stripHtmlComments", () => {
  it("한 줄·여러 줄·빈 줄을 넘는 주석을 걷는다", () => {
    assert.equal(stripHtmlComments("가\n<!-- 메모 -->\n나"), "가\n\n나")
    assert.equal(stripHtmlComments("가\n\n<!-- 메모\n\n둘째 줄\n-->\n\n나"), "가\n\n\n\n나")
    assert.equal(stripHtmlComments("가 <!-- 하나 --> 나 <!-- 둘 -->다"), "가 나 다")
    assert.equal(stripHtmlComments("가 <!-- 여러\n줄 --> 나"), "가 나")
    assert.equal(stripHtmlComments("가<!-->나<!--->다"), "가나다")
  })

  it("코드 안과 이스케이프한 표지는 남긴다", () => {
    for (const md of ["```html\n<!-- 코드 -->\n```", "~~~\n<!--\n~~~\n-->", "`<!-- 코드 -->` 꼴", "``a ` <!-- b -->`` 꼴", "\\<!-- 글자 -->"]) assert.equal(stripHtmlComments(md), md)
    assert.equal(stripHtmlComments("<!--\n```\n-->\n가"), "\n가")
    assert.equal(stripHtmlComments("짝 없는 ` 뒤 <!-- 메모 -->끝"), "짝 없는 ` 뒤 끝")
  })

  it("닫히지 않은 주석은 글로 남긴다: 뒤 글을 지우지 않는다", () => {
    assert.equal(stripHtmlComments("<!-- 열림\n\n본문"), "<!-- 열림\n\n본문")
    assert.equal(stripHtmlComments("글 <!-- 열림\n\n다음 문단 --> 끝"), "글 <!-- 열림\n\n다음 문단 --> 끝")
  })

  it("닫히지 않은 표지가 많아도 글 길이에 비례한다", () => {
    for (const md of ["<!-- ".repeat(100_000), "<!-- 가\n".repeat(100_000), "글 <!-- 가\n".repeat(100_000) + "\n-->", "`<!-- ".repeat(100_000), "<!-- 가 -->`".repeat(200_000), "가 <!-- 나 --> ".repeat(200_000)]) {
      const t = performance.now()
      stripHtmlComments(md)
      assert.ok(performance.now() - t < budget(1000), md.slice(0, 12))
    }
  })
})

describe("markdownToHwpx HTML 주석", () => {
  const MD = "# 보고\n\n<!-- 검토: 수치 확인\n\n[^1]: 주석 안 각주 -->\n\n본문 <!-- 메모 --> 글\n\n- 가\n<!-- 목록 사이 -->\n- 나\n"

  it("기본·공문서 모드 본문에 주석이 없다", async () => {
    for (const options of [undefined, { gongmun: { preset: "report" as const } }]) {
      const r = await parse(await markdownToHwpx(MD, options))
      assert.ok(r.success)
      assert.doesNotMatch(r.markdown, /!--|--|메모|수치 확인|주석 안/)
      assert.match(r.markdown, /본문 글/)
    }
  })

  it("견본 모드도 같다", async () => {
    const template = await markdownToHwpx("# 견본\n\n본문\n\n- 항목")
    const r = await parse(await markdownToHwpx(MD, { template }))
    assert.ok(r.success)
    assert.doesNotMatch(r.markdown, /!--|메모|수치 확인/)
  })

  it("목록과 인용 안에 들여 쓴 코드 블록의 주석도 글자다", () => {
    for (const md of ["- 목록\n\n    ```html\n    <!-- 남김 -->\n    ```", "> ~~~\n> <!-- 남김 -->\n> ~~~"]) assert.equal(stripHtmlComments(`${md}\n<!-- 메모 -->`), `${md}\n`)
  })

  it("파서가 낸 글자 \"<!--\" 와 표 관계 표지: 글자는 남고 표지는 걷힌다", async () => {
    const first = await parse(await markdownToHwpx("글자 \\<!-- 그대로 --> 끝"))
    assert.ok(first.success)
    const again = await parse(await markdownToHwpx(first.markdown))
    assert.ok(again.success)
    assert.equal(again.markdown, first.markdown)
    assert.match(again.markdown, /<!-- 그대로/)
    const marked = await parse(await markdownToHwpx("<!-- <table id=\"t2\" parent_id=\"t1\" /> -->\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |"))
    assert.ok(marked.success)
    assert.doesNotMatch(marked.markdown, /parent_id/)
    assert.match(marked.markdown, /\| 1 \| 2 \|/)
  })
})
