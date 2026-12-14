/**
 * 61차 리뷰: 제목 바로 아래 날짜 줄("2026. 10. 20.")이 마크다운 번호 목록("2026." + "10. 20.")으로 읽혀 연도·월이 사라졌다.
 * md-runs 목록 판정이 "2026." 을 목록 부호로 먹고, 아웃라인이 남은 "10. 20." 의 "10." 을 다시 법정 부호로 먹어 글은 "20." 만 남았다
 * (기안문·통지 "1.⇥20.", 보고서·업무보고·방침서 "10.⇥20."). 연도(4자리) + 월 꼴 줄은 목록이 아니라 문단이다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

async function plainText(md: string, preset: string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: { preset } }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<[^>]+>/g, "")
}

const MD = "# 공영주차장 스마트 주차관리 추진계획\n\n2026. 10. 20.\n○○구청 ○○과\n\n## 추진 배경\n\n- 이용 수요 증가\n"

for (const preset of ["official", "notice", "minutes", "report", "plan", "ministry", "bangchim", "gwangjin"]) {
  test(`${preset}: 제목 아래 날짜 줄 2026. 10. 20. 이 그대로 남는다`, async () => {
    const text = await plainText(MD, preset)
    assert.ok(text.includes("2026. 10. 20."), `${preset}: 날짜 유실: ${JSON.stringify(text.match(/.{0,6}20\..{0,4}/)?.[0])}`)
  })
}

test("날짜 꼴 줄은 문단, 연도 아닌 번호 목록은 그대로 목록", () => {
  const blocks = parseMarkdownToBlocks("2026. 10. 20.\n\n2026. 10. 20.(화) 14:00\n\n2026. 10.\n\n2026. ○. ○.\n\n1. 첫째\n2. 둘째\n\n2026. 사업 계획\n")
  assert.deepEqual(blocks.map((b) => [b.type, b.text]), [
    ["paragraph", "2026. 10. 20."],
    ["paragraph", "2026. 10. 20.(화) 14:00"],
    ["paragraph", "2026. 10."],
    ["paragraph", "2026. ○. ○."],
    ["list_item", "첫째"],
    ["list_item", "둘째"],
    ["paragraph", "2026. 사업 계획"], // 65차: 연도가 부호로 빠져 보고서에서 "□ 사업 계획" 이 되던 것
  ])
})
