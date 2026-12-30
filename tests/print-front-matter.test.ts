/** PDF(renderHtml): 원고 맨 앞 YAML 머리말을 본문에 찍지 않는다 (HWPX 생성과 같은 판정) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHtml } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { budget } from "./time-budget.js"

const body = (md: string): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md))![1].trim()

describe("renderHtml 의 YAML 머리말", () => {
  const FRONT = "---\ntitle: 추진계획\ndate: 2026-12-30\ntags:\n  - 보고\n- 목록\n---\n"

  it("머리말을 빼고 본문만 낸다", () => {
    assert.equal(body(`${FRONT}\n# 제목\n\n본문`), "<h1>제목</h1>\n<p>본문</p>")
    assert.equal(body(`${FRONT}바로 본문`), "<p>바로 본문</p>")
    assert.equal(body("---\ntitle: 가\n...\n본문"), "<p>본문</p>")
  })

  it("CRLF 원고도 같다", () => {
    assert.equal(body(`${FRONT}\n본문`.replace(/\n/g, "\r\n")), "<p>본문</p>")
  })

  it("파일 앞에 BOM 이 있어도 머리말과 첫 제목을 읽는다", () => {
    assert.equal(body(`\uFEFF${FRONT}\n본문`), "<p>본문</p>")
    assert.equal(body("\uFEFF# 제목\n\n본문"), "<h1>제목</h1>\n<p>본문</p>")
  })

  it("닫는 줄 앞의 빈 줄은 키가 셋 이상일 때만 머리말이다", () => {
    const three = "---\nname: 가\nversion: 1\nmeta:\n  tags: [나]\n\n---\n\n본문"
    assert.equal(body(three), "<p>본문</p>")
    assert.equal(parseMarkdownToBlocks(three).length, 1)
    assert.match(body("---\nNote: 가\n\n---\n\n본문"), /Note: 가/)
    assert.match(body("---\nname: 가\nversion: 1\nmeta: 나\n\n본문\n\n---"), /name: 가/)
  })

  it("구분선 사이에 쓴 본문과 닫히지 않은 머리말은 남긴다", () => {
    for (const md of ["---\n일시: 12. 30.\n---\n\n본문", "---\n\n본문\n\n---", "---\n- 항목\n---", "---\ntitle: 가\n\n본문", "---\n---\n본문"]) {
      assert.ok(body(md).startsWith("<hr>"), md)
    }
    assert.match(body("---\n일시: 12. 30.\n---"), /일시: 12\. 30\./)
    assert.match(body("---\ntitle: 가\n\n본문"), /title: 가/)
  })

  it("문서 가운데의 같은 꼴은 머리말이 아니다", () => {
    assert.match(body("본문\n\n---\ntitle: 가\n---"), /title: 가/)
  })

  it("HWPX 생성과 같은 곳에서 본문이 시작한다", () => {
    for (const md of [`${FRONT}\n본문`, "---\n일시: 12. 30.\n---\n\n본문", "---\ntitle: 가\n\n본문"]) {
      assert.equal(/title|일시/.test(body(md)), parseMarkdownToBlocks(md).some(b => /title|일시/.test(b.text ?? "")), md)
    }
  })

  it("긴 원고도 글 길이에 비례한다", () => {
    const t = performance.now()
    renderHtml(`---\n${"key: 값\n".repeat(200_000)}---\n본문`)
    assert.ok(performance.now() - t < budget(3000))
  })
})
