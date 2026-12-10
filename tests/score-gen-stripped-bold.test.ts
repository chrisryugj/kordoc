/**
 * 생성 재현(gen-repro): 줄 전체 굵게의 바깥 ** 가 벗겨진 원고("전담기관**(비영리법인) **지정 등")는 짝 없는 ** 가 글자로
 * 찍혀 정답지 문단과 짝을 못 맺었다(33586650·36425365·36153188·34906816 19문단). 문단을 ** 로 감싸 모든 ** 가 짝을 이룰 때만 되살린다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { parseInlineMarkdown } from "../src/hwpx/md-runs.js"

const view = (t: string) => parseInlineMarkdown(t).map((s) => (s.bold ? `[${s.text}]` : s.text)).join("")

describe("바깥이 벗겨진 굵게", () => {
  it("닫힘·열림 순서로 남은 ** 는 바깥 굵게·안쪽 보통으로 읽는다", () => {
    assert.equal(view("전담부서, 전담기관**(비영리법인) **지정 등 추진체계 마련"), "[전담부서, 전담기관](비영리법인) [지정 등 추진체계 마련]")
    assert.equal(view("(지역격차)** 서울시는 강남과 강북의 **균형발전 전략 수립이 필요"), "[(지역격차)] 서울시는 강남과 강북의 [균형발전 전략 수립이 필요]")
  })

  it("맞붙은 ****(굵게 둘 사이)도 글자로 남지 않는다", () => {
    assert.equal(view("민간 도시정책 전문가****, 공동위원장 위촉"), "[민간 도시정책 전문가][, 공동위원장 위촉]")
  })

  it("각주 표시 ** 와 짝이 맞는 강조·링크가 든 문단은 그대로", () => {
    assert.equal(view("단가** 적용, 기준** 이하"), "단가** 적용, 기준** 이하")
    assert.equal(view("** 교원창업 기업 매출액"), "** 교원창업 기업 매출액")
    assert.equal(view("보통 **굵게** 보통"), "보통 [굵게] 보통")
  })

  it("생성본 본문에 ** 글자가 남지 않는다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("# 계획\n\n> 목적\n\n## 추진계획\n\nㅇ 지자체별 전담기관**(비영리법인) **지정 등 추진체계 마련\n", { gongmun: { preset: "bangchim" } }))
    const s = await zip.file("Contents/section0.xml")!.async("string")
    assert.doesNotMatch(s, /<hp:t>[^<]*\*\*/)
    assert.match(s, /<hp:t>\(비영리법인\) <\/hp:t>/)
  })
})
