/** 마크다운 → HWPX: 참조 링크 `[글][1]` + `[1]: 주소` 는 링크가 된다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { inlineReferenceLinks } from "../src/hwpx/md-link-refs.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const D = "\n\n[1]: https://a.kr/x \"제목\"\n[둘째 자료]: <https://b.kr/가 나>\n"

describe("inlineReferenceLinks", () => {
  it("세 가지 참조 꼴을 글 속 링크로 바꾸고 쓴 정의 줄을 걷는다", () => {
    assert.equal(inlineReferenceLinks(`[공고문][1], [둘째  자료][], [1]${D}`),
      "[공고문](https://a.kr/x), [둘째  자료](https://b.kr/가%20나), [1](https://a.kr/x)\n\n")
    assert.equal(inlineReferenceLinks("![그림][A]\n\n[a]: https://a.kr/(1).png"), "![그림](https://a.kr/%281%29.png)\n")
    assert.equal(inlineReferenceLinks("[글][1][글][1]\n\n[1]: https://a.kr\n[1]: https://b.kr"), "[글](https://a.kr)[글](https://a.kr)\n")
  })

  it("링크가 될 주소가 아닌 정의 꼴과 부르지 않은 정의는 본문이다", () => {
    for (const md of ["[담당]: 홍길동\n\n[담당] 확인", "[출처]: https://a.kr\n\n본문", "[1]: javascript:x\n\n[글][1]", "[^1]: https://a.kr\n\n글[^1]"])
      assert.equal(inlineReferenceLinks(md), md)
  })

  it("코드·이스케이프·글 속 링크·HTML 표 안은 그대로다", () => {
    const keep = "`[1]` ``a ` [1]`` \\[1] [글](https://c.kr) [1](https://c.kr) [1]: 글"
    assert.equal(inlineReferenceLinks(`${keep} [1]${D}`).split("\n")[0], `${keep} [1](https://a.kr/x)`)
    for (const block of ["```\n[1]\n[1]: https://z.kr\n```", "<table>\n<tr><td>[1]</td></tr>\n</table>"])
      assert.ok(inlineReferenceLinks(`${block}\n\n[1]${D}`).startsWith(`${block}\n\n[1](https://a.kr/x)`))
  })

  it("표지가 많아도 글 길이에 비례한다", () => {
    const links = Array.from({ length: 50_000 }, (_, i) => `[l${i}]: https://a.kr/${i}`).join("\n")
    for (const md of ["[".repeat(200_000) + D, "[1][".repeat(100_000) + D, "`[1]".repeat(100_000) + D, `${links}\n\n[l5]`]) {
      const t = performance.now()
      inlineReferenceLinks(md)
      assert.ok(performance.now() - t < budget(1000), md.slice(0, 12))
    }
  })
})

describe("markdownToHwpx 참조 링크", () => {
  it("기본·공문서 모드에서 링크로 들어가고 정의 줄은 찍히지 않는다", async () => {
    for (const options of [undefined, { gongmun: { preset: "report" as const } }]) {
      const r = await parse(await markdownToHwpx(`# 보고\n\n- 근거는 [공고문][1] 참고\n\n| 곳 |\n| --- |\n| [공고문][1] |${D}`, options))
      assert.ok(r.success)
      assert.equal(r.markdown.match(/\[공고문\]\(https:\/\/a\.kr\/x\)/g)?.length, 2)
      assert.doesNotMatch(r.markdown, /\]\[|제목"/)
    }
  })

  it("견본 모드는 글만 남긴다", async () => {
    const template = await markdownToHwpx("# 견본\n\n본문")
    const warnings: string[] = []
    const r = await parse(await markdownToHwpx("근거는 [공고문][1] 참고\n\n[1]: https://a.kr/x", { template, warnings }))
    assert.ok(r.success)
    assert.match(r.markdown, /근거는 공고문 참고/)
    assert.doesNotMatch(r.markdown, /a\.kr/)
    assert.ok(warnings.some(w => w.includes("링크 1곳")))
  })
})
