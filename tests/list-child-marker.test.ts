/**
 * 표지 없는 1단 목록 아래 2단 항목도 제 번호 표지(listMarker)를 쓴다.
 * 종전엔 부모에 표지가 없으면 하위 항목이 listType 만 보고 "1."·"-" 를 붙여, "(1)"·"a)" 같은 자동 번호가 사라졌다
 * (부모에 표지가 있으면 listToMarkdown 이 표지를 그대로 냈다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, parse } from "../src/index.js"
import type { IRBlock } from "../src/index.js"
import { pptx, shape, slide } from "./review58-pptx.js"

describe("표지 없는 목록 아래 2단 항목의 번호 표지", () => {
  it("하위 항목의 listMarker 를 그대로 낸다", () => {
    const md = blocksToMarkdown([{
      type: "list", listType: "unordered", text: "투여 경로",
      children: [
        { type: "list", listType: "ordered", listMarker: "(1)", text: "경구" },
        { type: "list", listType: "ordered", listMarker: "(2)", text: "정맥" },
      ],
    }] as IRBlock[])
    assert.equal(md.trim(), "- 투여 경로\n  (1) 경구\n  (2) 정맥")
  })

  it("표지 없는 하위 항목은 종전처럼 listType 으로 부호를 붙인다", () => {
    const md = blocksToMarkdown([{
      type: "list", listType: "unordered", text: "부작용",
      children: [
        { type: "list", listType: "ordered", text: "오심" },
        { type: "list", listType: "unordered", text: "두통" },
      ],
    }] as IRBlock[])
    assert.equal(md.trim(), "- 부작용\n  1. 오심\n  - 두통")
  })

  it("PPTX 글머리 문단 아래 자동 번호 문단이 a)·b) 로 나온다", async () => {
    const bu = (lvl: number, inner: string, text: string) => `<a:p><a:pPr lvl="${lvl}">${inner}</a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`
    const num = `<a:buAutoNum type="alphaLcParenR"/>`
    const r = await parse(await pptx(slide(shape(2,
      bu(0, `<a:buChar char="•"/>`, "금기") + bu(1, num, "임신") + bu(1, num, "간부전"),
    ))))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("- 금기\n  a) 임신\n  b) 간부전"), r.markdown)
  })
})
