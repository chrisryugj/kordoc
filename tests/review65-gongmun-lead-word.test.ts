/**
 * 65차 리뷰 gen-marker-1: 항목·문단 앞 낱말 "(주)"·"(안)"·"월)"·"네." 를 법정 항목 부호로 보고 지웠다.
 * 기안문에서 "- (주) 광진산업 선정" 이 "1. 광진산업 선정", "(주) 광진산업과 계약함" 이 "(가) 광진산업과 계약함" 이 됐다.
 * 법정 부호는 가·나·다 … 하·거·너 순서로 이어지므로, 원고에 앞 부호가 나온 글자만 부호로 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

const PRESETS = ["official", "notice", "minutes", "report", "plan", "ministry", "bangchim", "gwangjin", "gaejosik", "press"] as const

async function text(md: string, options: Parameters<typeof markdownToHwpx>[1]): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<\/hp:p>/g, "\n").replace(/<[^>]+>/g, "").split("\n").map((t) => t.trim())
}

const WORDS = [
  "(주) 한빛산업", "(사) 한빛문화원", "(재) 한빛재단", "(구) 청사 부지", "(안) 검토", "월) 10:00 간부회의", "수) 14:00 현장점검", "토) 09:00 행사",
  "네. 확인 후 보고하겠습니다.", "예. 이의 없습니다.", "자. 시작하겠습니다.", "주) 잠정치임",
]

for (const preset of PRESETS) {
  test(`${preset}: 항목·문단 앞 낱말이 부호로 바뀌지 않는다`, async () => {
    for (const w of WORDS) {
      const t = await text(`# 큰제목\n\n시작 줄\n\n- ${w}\n\n사이 줄\n\n${w}\n`, { gongmun: { preset } })
      const got = t.filter((l) => l.endsWith(w))
      // 항목은 부호 + 탭 + 글, 문단은 글만
      assert.equal(got.length, 2, `${preset} 「${w}」: ${JSON.stringify(t.filter(Boolean))}`)
      assert.ok(got.every((l) => l === w || /^\S{1,3}\t$/.test(l.slice(0, -w.length))), JSON.stringify(got))
    }
  })
}

const items = (md: string, gaejosik = false) => buildOutline(parseMarkdownToBlocks(md), { gaejosik, consumeTitle: true, summaryFromQuote: false }).nodes
  .map((n) => n.kind === "item" ? [n.depth, n.legalMarker ?? "", n.text] : [n.kind, "", "text" in n ? n.text : ""])

test("가나다 차례로 쓴 부호는 종전대로 법정 부호", () => {
  assert.deepEqual(items("# 제목\n\n가. 목적\n\n나. 방법\n\n(가) 하나\n\n(나) 둘\n"), [[1, "", "목적"], [1, "", "방법"], [5, "", "하나"], [5, "", "둘"]])
  assert.deepEqual(items("# 제목\n\n### 가. 목적\n\n나. 방법\n", true).at(-1), [0, "나.", "방법"])
  const long = [..."가나다라마바사아자차카타파하거너"].map((c) => `${c}. 항목${c}`).join("\n\n")
  assert.ok(items(`# 제목\n\n${long}\n`).every((n) => n[0] === 1), "하 다음 거·너 까지")
})

test("앞 부호가 없는 한 글자는 글로 남긴다", () => {
  assert.deepEqual(items("# 제목\n\n다. 이런 경우\n\n(가) 하나\n\n(사) 한빛문화원\n"), [["para", "", "다. 이런 경우"], [5, "", "하나"], ["para", "", "(사) 한빛문화원"]])
})

test("우연히 이웃한 두 낱말은 부호가 아니다", async () => {
  // 우·주 는 부호 차례로 이웃(57·58째), 자·아 도 이웃이라 "- (주) …" 이 "51. …", "- 자. …" 이 "9. …" 가 됐다
  const lines = ["(우) 05000 서울특별시", "(주) 한빛산업과 계약함", "자. 시작하겠습니다.", "아. 그렇습니다."]
  for (const preset of PRESETS) {
    const t = await text(`# 큰제목\n\n시작 줄\n\n${lines.map((l) => `- ${l}`).join("\n")}\n\n사이 줄\n\n${lines.join("\n\n")}\n`, { gongmun: { preset } })
    for (const l of lines) assert.equal(t.filter((x) => x.endsWith(l)).length, 2, `${preset} 「${l}」: ${JSON.stringify(t.filter(Boolean))}`)
    assert.ok(!t.some((x) => /^(?:9|5\d)\./.test(x)), JSON.stringify(t.filter(Boolean)))
  }
})

test("굵게 쓴 가. 다음 나. 와, 가 없이 셋 이상 이어진 부호는 부호", () => {
  assert.deepEqual(items("# 제목\n\n**가. 목적**\n\n나. 방법\n").at(-1), [1, "", "방법"])
  assert.deepEqual(items("# 제목\n\n다. 하나\n\n라. 둘\n\n마. 셋\n").map((n) => n[0]), [1, 1, 1])
})
