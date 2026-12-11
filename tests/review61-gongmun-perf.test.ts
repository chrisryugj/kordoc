/**
 * 61차 리뷰: v5 공문서 글 다듬기의 제곱 시간.
 *  가. stripLawCodes: 공백으로 시작하는 꼴(`\s+(…)`·`[,，]?\s*\(?DT_`·`\s*\(\s*…MCP`)이 공백 묶음 가운데 자리마다 묶음 끝까지 다시 훑었다.
 *      항목 하나에 공백 6.4만 칸이면 기안문 생성 16.9초(기안문은 아웃라인을 두 번 만든다), 보고서 8.4초.
 *  나. polishGongmunText: 코드·링크 구간마다 그때까지 쌓은 글 전체에 `/[*_~]+$/` 를 걸었다. 링크 1.6만 개 한 문단 1.6초.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { stripLawCodes } from "../src/hwpx/outline.js"
import { polishGongmunText } from "../src/hwpx/gongmun-typo.js"
import { budget } from "./time-budget.js"

function ms(f: () => unknown): number {
  const t0 = performance.now(); f(); return performance.now() - t0
}

test("가. 긴 공백 줄의 stripLawCodes 는 선형(공백·쉼표·여는 괄호·탭 뒤 4만 칸)", () => {
  for (const s of ["가" + " ".repeat(40000) + "나", "가," + " ".repeat(40000) + "나", "가(" + " ".repeat(40000) + "나", "가" + "\t".repeat(40000) + "끝."]) {
    const t = ms(() => stripLawCodes(s))
    assert.ok(t < budget(300), `${t.toFixed(0)}ms`)
  }
})

test("나. 링크·코드 많은 문단의 polishGongmunText 는 선형", () => {
  const link = Array.from({ length: 16000 }, (_, i) => `[링크${i}](http://a.kr/${i}) 글`).join(" ")
  const code = Array.from({ length: 16000 }, (_, i) => `\`c${i}\` '글'`).join(" ")
  for (const s of [link, code]) {
    const t = ms(() => polishGongmunText(s))
    assert.ok(t < budget(300), `${t.toFixed(0)}ms`)
  }
  // 구간 첫머리 따옴표는 앞 구간 끝 글자(강조 부호 건너뜀)로 여닫음을 정한다: 종전 그대로
  assert.equal(polishGongmunText("'[링크](http://a.kr)' 와 **`c`**'글'"), "‘[링크](http://a.kr)’ 와 **`c`**’글’")
})

test("가. 공백 6.4만 칸 항목의 기안문 생성", async () => {
  const md = "# 제목\n\n- 가" + " ".repeat(64000) + "나\n"
  const t0 = performance.now()
  await markdownToHwpx(md, { gongmun: { preset: "official" } })
  const t = performance.now() - t0
  assert.ok(t < budget(1000), `${t.toFixed(0)}ms`)
})
