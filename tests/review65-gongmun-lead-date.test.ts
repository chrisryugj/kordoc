/**
 * 65차 리뷰 gen-date-1: 월·일로 시작하는 항목·문단("- 10. 28.(수) 14:00", "12. 31.(목)까지 …")의 월을 항목 부호로 보고 지웠다.
 * 기안문은 "가. 28.(수) 14:00 1차 설명회", 보고서는 "□ 31.(목)까지 …" 로 나왔다. 연도 줄(61차)만 막혀 있었다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { parseLeadingMarker } from "../src/hwpx/outline.js"
import * as numbering from "../src/shared/numbering.js"

const PRESETS = ["official", "notice", "minutes", "report", "plan", "ministry", "bangchim", "gwangjin", "gaejosik", "press"] as const

async function paras(md: string, options: Parameters<typeof markdownToHwpx>[1]): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<\/hp:p>/g, "\n").replace(/<[^>]+>/g, "")
}

const LINES = [
  "- 10. 28.(수) 14:00 1차 설명회",
  "- 11. 5. 2차 설명회",
  "- 11. 9(월) 3차 설명회",
  "- 26. 12. 1. 최종 보고",
  "12. 31.(목)까지 신청서를 제출하여 주시기 바랍니다.",
  "12. 30.까지 회신하여 주시기 바랍니다.",
  "9. 1. 기준 대상 인원은 350명입니다.",
  "9. 7. ~ 9. 11. 접수",
  "9. 14. 14:00 개찰",
  "2026. 하반기 채용 일정은 추후 안내",
  "### 10. 2. 준비 회의",
]
const MD = `# 설명회 개최 알림\n\n## 일정\n\n${LINES.join("\n\n")}\n`

for (const preset of PRESETS) {
  test(`${preset}: 월·일로 시작하는 줄이 글자 그대로 남는다`, async () => {
    const text = await paras(MD, { gongmun: { preset } })
    for (const l of LINES) {
      const want = l.replace(/^(?:-|###) /, "")
      assert.ok(text.includes(want), `${preset}: 「${want}」 유실: ${JSON.stringify(text.split("\n").filter((t) => t.includes(want.slice(-6))))}`)
    }
  })
}

test("견본 모드: 월·일이 남는다", async () => {
  const template = await markdownToHwpx("# 제목\n\n## 장\n\n- 대항목\n  - 중항목\n\n본문\n", { gongmun: { preset: "report" } })
  const text = await paras(MD, { template: new Uint8Array(template) })
  for (const l of LINES) assert.ok(text.includes(l.replace(/^(?:-|###) /, "")), `${l}: ${text}`)
})

test("번호 목록 항목 안 날짜는 목록 번호만 부호", () => {
  const b = parseMarkdownToBlocks("1. 10. 28.(수) 14:00 1차 회의\n2. 11. 5. 2차 회의\n")
  assert.deepEqual(b.map((x) => [x.type, x.marker, x.text]), [["list_item", "1.", "10. 28.(수) 14:00 1차 회의"], ["list_item", "2.", "11. 5. 2차 회의"]])
  assert.equal(parseLeadingMarker("1. 10. 28.(수) 회의").rest, "10. 28.(수) 회의")
})

test("날짜가 아닌 번호는 종전대로 부호", () => {
  for (const t of ["3. 5배 증가", "2. 3개 기관", "1. 2026년 계획", "2. 3.5% 인상", "1. 5.18 기념식", "2. 3 ~ 5명 선발", "13. 5. 항목", "1. 32. 항목"]) {
    assert.equal(numbering.leadsWithDate(t), false, t)
    assert.equal(parseLeadingMarker(t).kind, "legal", t)
  }
  for (const t of ["10. 28.(수)", "12. 31.", "10. 28(수) 회의", "10. 28 ~ 11. 3 접수", "26. 10. 28.(수)"]) assert.equal(numbering.leadsWithDate(t), true, t)
})

test("번호 항목 안 날짜에 일 뒤 마침표가 없어도 목록 번호만 부호", () => {
  for (const [line, rest] of [["1. 10. 28(수) 14:00 회의", "10. 28(수) 14:00 회의"], ["2. 11. 3 ~ 11. 5 접수", "11. 3 ~ 11. 5 접수"]]) {
    assert.equal(numbering.leadsWithDate(line), false, line)
    assert.deepEqual(parseMarkdownToBlocks(line).map((b) => [b.type, b.text]), [["list_item", rest]])
  }
  for (const t of ["12. 31. 10 ~ 12시 행사", "12. 31. 14:00", "12. 31. 3층 회의실"]) assert.equal(numbering.leadsWithDate(t), true, t)
})
