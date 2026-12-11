/**
 * 61차 리뷰: v5 조판.
 *  가. □(한 줄 강제 단계)는 장평 90·자간 -5 로도 넘치면 어절 단위 자연 줄바꿈만 했다. 한 줄보다 긴 어절이 있으면 그 어절이 다음 줄로
 *      넘어간 뒤 쪼개져 첫 줄 "□⇥市‧대학‧민간이" 만 남고 양쪽 정렬로 공백이 42배 벌어졌다(방침서 정답지 33586650 원문).
 *      넘치는 □ 도 다른 항목처럼 여러 줄 맞춤을 하고, 한 줄보다 긴 어절은 그 어절 안에서 끊는 글자 단위 조판을 받는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { fitCharBreaks } from "../src/hwpx/fit-line.js"
import { faceClassForGen, measureTextWidth, simulateWrap } from "../src/hwpx/text-metrics.js"

async function gen(md: string, gongmun: Record<string, unknown>): Promise<{ sec: string; head: string }> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  return { sec: await zip.file("Contents/section0.xml")!.async("string"), head: await zip.file("Contents/header.xml")!.async("string") }
}
function paraWith(sec: string, needle: string): string {
  for (const m of sec.matchAll(/<hp:p\b[^>]*>(?:(?!<hp:p\b)[\s\S])*?<\/hp:p>/g)) if (m[0].includes(needle)) return m[0]
  return ""
}
const paraPrOf = (head: string, id: string) => head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`))?.[0] ?? ""

test("가. 한 줄보다 긴 어절이 있는 넘치는 □ 항목은 글자 단위 줄바꿈(KEEP_WORD)", async () => {
  const md = "# 제목\n\n> 위원회를 구성하고자 함\n\n## 추진 체계\n\n- 市‧대학‧민간이 함께하는‘서울RISE위원회(서울혁신대학지원위원회)’구성\n  - 협력 거버넌스 구축\n"
  for (const preset of ["bangchim", "report"]) {
    const { sec, head } = await gen(md, { preset })
    const p = paraWith(sec, "서울RISE위원회")
    const id = p.match(/paraPrIDRef="(\d+)"/)![1]
    assert.ok(/breakNonLatinWord="KEEP_WORD"/.test(paraPrOf(head, id)), `${preset}: □ 문단이 어절 단위: 첫 줄이 크게 벌어진다`)
  }
})

test("가. 공백·목록 구분자 자리로 안 될 때만 긴 어절 안에서 끊고, 보통 어절은 쪼개지 않는다", () => {
  const W = 45000, fc = faceClassForGen("HY견고딕")
  const text = "市‧대학‧민간이 함께하는‘서울RISE위원회(서울혁신대학지원위원회)’구성 및 운영 계획을 올해 안에 수립하여 추진"
  const f = fitCharBreaks(text, "HY견고딕", 17, W, W, 90)
  assert.ok(f, "긴 어절 문단은 글자 단위")
  const long = [...text.matchAll(/[^ ]+/g)].filter((m) => measureTextWidth(m[0], 1700, 100, { faceClass: fc }) > W * 0.98).map((m) => [m.index, m.index + m[0].length])
  const starts = simulateWrap(text, W, W, 1700, f!.ratio, "charAll", { faceClass: fc, spacingPct: f!.spacing }).starts.slice(1)
  assert.ok(starts.length > 0 && starts.every((s) => text[s - 1] === " " || long.some(([a, b]) => s > a && s < b)), starts.map((s) => text.slice(s - 2, s + 2)).join(" "))
  // 한 줄에 드는 어절만 있으면 글자 단위로 내지 않는다
  assert.equal(fitCharBreaks("가나다 라마바 사아자 차카타 파하", "HY견고딕", 17, W, W, 90), null)
})
