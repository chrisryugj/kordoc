/**
 * 59차 리뷰: MCP generate_document 가 preset 없이 준 공문서 서식 옵션(font·org·approval·toc·cover 등)을 말없이 버리고
 * 범용으로 성공했다. template_path·layout_path 처럼 오류로 알린다(CLI 는 기본 preset 기안문이라 옵션이 버려지지 않는다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { call, withRoot } from "./review46-mcp.js"

test("generate_document: preset 없이 공문서 옵션을 주면 파일을 만들지 않고 오류", async () => {
  await withRoot(async root => {
    const cases: Array<Record<string, unknown>> = [
      { org: "가온시" }, { font: "gothic" }, { approval: ["담당", "팀장"] }, { toc: true }, { cover: false },
      { total_row: "bottom" }, { press: { release: "즉시" } }, { org: "가온시", date: "2026. 1. 2.", page_numbers: true },
    ]
    for (const [i, extra] of cases.entries()) {
      const out = join(root, `a${i}.hwpx`)
      const r = await call("generate_document", { markdown: "# 제목\n\n본문", output_path: out, ...extra })
      // 고치기 전: "✓ HWPX 생성 (범용)" 로 성공하고 옵션은 버려졌다
      assert.equal(r.isError, true, `${JSON.stringify(extra)}: ${r.text}`)
      for (const k of Object.keys(extra)) assert.match(r.text, new RegExp(k), r.text)
      assert.match(r.text, /preset 과 함께/)
      assert.equal(existsSync(out), false)
    }
  })
})

test("generate_document: preset 이 있거나 공문서 옵션이 없으면 그대로 만든다", async () => {
  await withRoot(async root => {
    const plain = await call("generate_document", { markdown: "# 제목\n\n본문", output_path: join(root, "p.hwpx"), paper: "A4", inline_math: true })
    assert.ok(!plain.isError, plain.text)
    assert.match(plain.text, /범용/)
    const preset = await call("generate_document", { markdown: "# 제목\n\n본문", output_path: join(root, "g.hwpx"), preset: "보고서", org: "가온시", toc: false })
    assert.ok(!preset.isError, preset.text)
    assert.match(preset.text, /공문서:report/)
  })
})
