/**
 * 생성 재현(gen-repro): □·ㅇ 를 글자로 쓴 방침서 원고에서 소제목(❶)·서술 문단 바로 아래 "- …" 목록은 - 단계.
 * 종전엔 앞에 부호 항목이 없어 □ 로 올라갔다(정답지 34906816 3문단·33586650 10문단은 모두 -).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { flatSec } from "./gen-xml.js"

const opts = { gaejosik: true, consumeTitle: true, summaryFromQuote: true, headingFrames: true, keepMarkers: true, numbered: true, dashUnderHeading: true }
const depths = (src: string, o: Record<string, unknown> = opts) =>
  buildOutline(parseMarkdownToBlocks(src), o as never).nodes.filter((n) => n.kind === "item").map((n) => (n as { depth: number }).depth)

describe("방침서 소제목 아래 - 목록", () => {
  it("□·ㅇ 원고: 소제목·서술 문단 바로 아래 - 목록은 2단계", () => {
    assert.deepEqual(depths("□ 배경\n\nㅇ 현황\n\n#### 과제\n\n- 세부 하나\n\n- 세부 둘\n"), [0, 1, 2, 2])
    assert.deepEqual(depths("□ 배경\n\n서술 문단\n\n- 세부\n"), [0, 2])
  })

  it("부호 항목 바로 아래는 종전처럼 한 단계 아래(ㅇ 뒤 - → 2, □ 뒤 - → 1)", () => {
    assert.deepEqual(depths("ㅇ 현황\n\n- 세부\n"), [1, 2])
    assert.deepEqual(depths("□ 배경\n\n- 세부\n"), [0, 1])
  })

  it("더 깊은 부호(▸) 뒤 - 목록은 - 단계로 돌아온다", () => {
    assert.deepEqual(depths("ㅇ 현황\n\n- 세부 하나\n\n▸ 예시 과정\n\n- 세부 둘\n"), [1, 2, 3, 2])
  })

  it("들여 쓴 하위 목록은 2단계에서 센다", () => {
    assert.deepEqual(depths("□ 배경\n\n#### 과제\n\n- 세부\n  - 더 세부\n"), [0, 2, 3])
  })

  it("□·ㅇ 가 없는 원고·번호 목록·옵션이 꺼진 프리셋은 그대로 □ 부터", () => {
    assert.deepEqual(depths("#### 과제\n\n- 세부\n"), [0])
    assert.deepEqual(depths("□ 배경\n\n#### 과제\n\n1. 첫째\n"), [0, 0])
    const { dashUnderHeading: _, ...off } = opts
    assert.deepEqual(depths("□ 배경\n\n#### 과제\n\n- 세부\n", off), [0, 0])
  })

  it("생성본: 소제목 아래 - 줄은 - 부호·휴먼명조", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("# 계획\n\n> 목적\n\n## 추진계획\n\n□ 배경\n\n#### 캠퍼스 운영\n\n- 참여기업이 교육과정 설계\n", { gongmun: { preset: "bangchim" } }))
    const s = flatSec(await zip.file("Contents/section0.xml")!.async("string"))
    assert.ok(s.includes("<hp:t>- 참여기업이 교육과정 설계"), "- 부호")
    assert.ok(!s.includes("<hp:t>□ 참여기업이"))
  })
})
