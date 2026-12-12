/**
 * 목록 하위 항목·번호 표지 목록의 글도 문단·1단 목록과 같은 PUA 정리(sanitizePua)를 탄다.
 * 종전엔 1단 목록 글만 sanitizeText 를 거치고, 2단 항목(children)과 표지(listMarker) 목록 경로는 글을 그대로 내서
 * 글꼴 기호 코드(Wingdings U+F0E0 → "→" 등)가 깨진 글자로 마크다운에 남았다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, parse } from "../src/index.js"
import type { IRBlock } from "../src/index.js"
import { pptx, shape, slide } from "./review58-pptx.js"

const ARROW = "" // Wingdings 오른쪽 화살표 → "→"

describe("목록 하위 항목·표지 목록의 PUA 정리", () => {
  it("1단 목록 아래 2단 항목도 글꼴 기호를 표준 글자로 바꾼다", () => {
    const md = blocksToMarkdown([{ type: "list", text: `원인 ${ARROW} 결과`, children: [{ type: "list", text: `식전 복용 ${ARROW} 빠른 효과` }] }] as IRBlock[])
    assert.equal(md.trim(), "- 원인 → 결과\n  - 식전 복용 → 빠른 효과")
  })

  it("번호 표지(listMarker) 목록의 항목과 그 하위 항목도 바꾼다", () => {
    const md = blocksToMarkdown([{
      type: "list", listType: "ordered", listMarker: "a)", text: `흡수 ${ARROW} 분포`,
      children: [{ type: "list", listType: "ordered", listMarker: "(1)", text: `대사 ${ARROW} 배설` }],
    }] as IRBlock[])
    assert.ok(md.includes("a) 흡수 → 분포"), md)
    assert.ok(md.includes("(1) 대사 → 배설"), md)
    assert.ok(!md.includes(ARROW), md)
  })

  it("PPTX 2단 글머리 문단의 Wingdings 화살표도 1단 문단과 같이 → 로 낸다", async () => {
    const p = (text: string, lvl: number) => `<a:p><a:pPr lvl="${lvl}"><a:buChar char="•"/></a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`
    const r = await parse(await pptx(slide(shape(2, p(`기전 ${ARROW} 효과`, 0) + p(`식전 복용 ${ARROW} 빠른 효과`, 1)))))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("- 기전 → 효과\n  - 식전 복용 → 빠른 효과"), r.markdown)
  })
})
