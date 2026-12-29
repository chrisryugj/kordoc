/** 마크다운 → HWPX: 할 일 항목 "- [ ]"·"- [x]" 는 체크 상자 글자 ☐·☑ 로 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { markdownToHwpx, parse } from "../src/index.js"

const items = (md: string) => parseMarkdownToBlocks(md).map(b => b.text)

describe("할 일 항목", () => {
  it("표지가 체크 상자 글자가 된다", () => {
    assert.deepEqual(items("- [ ] 접수\n- [x] 검토\n* [X] 결재\n  - [ ] 회신\n1. [x] 배포"), ["☐ 접수", "☑ 검토", "☑ 결재", "☐ 회신", "☑ 배포"])
    assert.deepEqual(items("- [ ] **굵게** [공고](https://a.kr)"), ["☐ **굵게** [공고](https://a.kr)"])
    assert.deepEqual(items("- [ ] 반환형 string[] 확인"), ["☐ 반환형 string[] 확인"])
  })

  it("서식의 고르기 칸과 목록이 아닌 글은 그대로다", () => {
    for (const text of ["[ ] 예 [ ] 아니오", "[x] 예  [ ] 아니오", "[ ] 예 [√] 아니오", "[ ]", "[ ]예", "[가] 나", "\\[ \\] 글자", "[x](https://a.kr) 링크"]) {
      assert.deepEqual(items(`- ${text}`), [text])
    }
    assert.deepEqual(items("[ ] 문단"), ["[ ] 문단"])
    assert.deepEqual(items("```\n- [ ] 코드\n```"), ["- [ ] 코드"])
  })

  it("HWPX 로 만들어 다시 읽어도 같은 글자다 (공문서 모드도)", async () => {
    const md = "- [ ] 접수\n- [x] 검토"
    const r = await parse(await markdownToHwpx(md))
    assert.ok(r.success)
    assert.equal(r.markdown.trim().replace(/\n+/g, "\n"), "- ☐ 접수\n- ☑ 검토")
    const g = await parse(await markdownToHwpx(`# 제목\n\n${md}`, { gongmun: { preset: "report" } }))
    assert.ok(g.success)
    assert.ok(g.markdown.includes("☐ 접수") && g.markdown.includes("☑ 검토"), g.markdown)
  })
})
