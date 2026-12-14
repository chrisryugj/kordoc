/**
 * 65차 리뷰 gen-title-1: 제목·장 제목 앞 숫자를 장 번호로 보고 잘랐다. "# 5.18 민주화운동 기념식" → "18 민주화운동 기념식",
 * "# 2026. 10. 정례회의" → "10. 정례회의". 정규식이 되짚으며 첫 숫자와 마침표만 지웠다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { stripChapterNumber } from "../src/hwpx/gaejosik.js"

const PRESETS = ["official", "notice", "minutes", "report", "plan", "ministry", "bangchim", "gwangjin", "gaejosik", "press"] as const
const KEEP = [
  "5.18 민주화운동 기념식 추진계획", "3.1절 기념행사 추진계획", "4.19혁명 기념", "6.25전쟁 기념행사", "1.5 개요", "1.5℃ 목표 이행계획",
  "2026. 10. 정례회의 개최 계획", "2026. 하반기 채용 계획", "12. 31. 종무식 개최 계획", "10. 28.(수) 설명회", "5. 5. 어린이날 행사",
]

async function text(md: string, options: Parameters<typeof markdownToHwpx>[1]): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<\/hp:p>/g, "\n").replace(/<[^>]+>/g, "").split("\n").map((t) => t.trim())
}

for (const preset of PRESETS) {
  test(`${preset}: 제목·장 제목 앞 숫자가 남는다`, async () => {
    for (const h of KEEP) {
      const asTitle = await text(`# ${h}\n\n본문\n`, { gongmun: { preset } })
      assert.ok(asTitle.some((t) => t === h), `# ${h}: ${JSON.stringify(asTitle.filter(Boolean))}`)
      // 장 제목은 부호("1.⇥"·"Ⅰ. ")가 앞에 설 수 있다
      const asChapter = await text(`# 큰제목\n\n## ${h}\n\n본문\n`, { gongmun: { preset } })
      assert.ok(asChapter.some((t) => t.endsWith(h) && !/[\d.]$/.test(t.slice(0, -h.length).replace(/^\d{1,2}\.\t/, ""))), `## ${h}: ${JSON.stringify(asChapter.filter(Boolean))}`)
    }
  })
}

test("장 번호는 종전대로 벗긴다", () => {
  for (const [from, to] of [
    ["1. 추진배경", "추진배경"], ["1.추진배경", "추진배경"], ["0. 개요", "개요"], ["Ⅱ. 현황", "현황"], ["Ⅱ.현황", "현황"], ["3) 방법", "방법"], ["□ 개요", "개요"],
    ["1. 2026년 추진계획", "2026년 추진계획"], ["2. 5.18 기념식", "5.18 기념식"], ["1. 10. 28. 행사 계획", "10. 28. 행사 계획"], ["1.5.1. 세부", "세부"],
  ]) assert.equal(stripChapterNumber(from), to, from)
})

test("장 번호가 자동으로 다시 붙지 않는 문서 제목은 앞 번호도 남긴다", async () => {
  const t = await text("# 3) 부문별 추진계획\n\n본문\n", { gongmun: { preset: "report" } })
  assert.ok(t.includes("3) 부문별 추진계획"), JSON.stringify(t.filter(Boolean)))
})
