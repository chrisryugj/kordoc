/**
 * 65차 리뷰 gen-number-1: 번호 항목 사이에 설명 문단이 있으면 원고의 2.·3. 이 모두 1. 로 바뀌었다(문단마다 번호기를 지웠다).
 * 문단 뒤 "1." 로 다시 시작하는 목록만 재시작이고, 이어 쓴 번호와 1 아닌 시작 번호는 원고대로 낸다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

async function lines(md: string, gongmun: Record<string, unknown>): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return sec.replace(/<hp:nbSpace\/>/g, " ").replace(/<hp:tab\b[^>]*\/>/g, " ").replace(/<\/hp:p>/g, "\n").replace(/<[^>]+>/g, "").split("\n").map((t) => t.trim())
    .filter((t) => t && t !== "제목" && t !== "끝.")
}

const SAME: Record<string, string> = {
  "항목마다 설명 문단": "1. 신청 기간\n\n아래 표와 같습니다.\n\n2. 신청 방법\n\n누리집에서 신청합니다.\n\n3. 문의처",
  "들여 쓴 설명 문단": "1. 신청 기간\n\n   아래와 같습니다.\n\n2. 신청 방법\n\n   누리집에서 신청합니다.\n\n3. 문의처",
  "이어 쓴 줄": "1. 신청 기간은 다음과\n   같습니다.\n2. 신청 방법\n3. 문의처",
  "3. 부터 시작": "3. 셋째 안건\n4. 넷째 안건",
  "건너뛴 번호": "1. 첫째 안건\n2. 둘째 안건\n5. 다섯째 안건\n6. 여섯째 안건",
  "하위 항목 사이 문단": "1. 개요\n\n가. 목적\n\n목적 설명입니다.\n\n나. 방법\n\n방법 설명입니다.\n\n다. 예산\n\n2. 일정",
  "문단 뒤 새 목록": "1. 첫째\n2. 둘째\n\n서술 문단입니다.\n\n1. 새 첫째\n2. 새 둘째",
}
for (const preset of ["official", "notice", "minutes"]) for (const [name, md] of Object.entries(SAME)) {
  test(`${preset}: ${name} 원고 번호 그대로`, async () => {
    assert.deepEqual(await lines(`# 제목\n\n${md}\n`, { preset }), md.split("\n").map((l) => l.trim()).filter(Boolean))
  })
}

test("장 아래 목록은 가. 나. 로 바뀌되 문단을 지나도 잇는다", async () => {
  assert.deepEqual(await lines("# 제목\n\n## 신청 안내\n\n1. 기간\n\n설명입니다.\n\n2. 방법\n\n## 문의\n\n1. 전화\n", { preset: "official" }),
    ["1. 신청 안내", "가. 기간", "설명입니다.", "나. 방법", "2. 문의", "가. 전화"])
})

test("모두 1. 로 쓴 목록은 마크다운대로 1. 2. 3.", async () => {
  assert.deepEqual(await lines("# 제목\n\n1. 하나\n1. 둘\n1. 셋\n", { preset: "official" }), ["1. 하나", "2. 둘", "3. 셋"])
})

test("보도자료를 법정 번호로 만들어도 문단 뒤 번호를 잇는다", async () => {
  const t = await lines("# 제목\n\n1. 기간\n\n설명입니다.\n\n2. 방법\n\n다) 셋째\n\n라) 넷째\n", { preset: "press", numbering: "standard" })
  for (const l of ["1. 기간", "2. 방법", "다) 셋째", "라) 넷째"]) assert.ok(t.includes(l), `${l}: ${JSON.stringify(t)}`)
})

test("붙임 뒤 빈 줄 다음의 2. 는 본문 번호에 이어지지 않는다", async () => {
  const t = await lines("# 제목\n\n1. 관련: 공문\n\n2. 결과를 제출합니다.\n\n붙임 1. 결과 보고서 1부.\n\n2. 증명서 1부.  끝.\n", { preset: "official" })
  assert.deepEqual(t.filter((l) => /^\d\./.test(l)), ["1. 관련: 공문", "2. 결과를 제출합니다.", "2. 증명서 1부.  끝."])
})

test("한 단계에 1. 과 가. 가 섞이면 번호가 겹치지 않게 차례대로", async () => {
  const t = await lines("# 제목\n\n## 장\n\n가. 먼저\n\n1. 하나\n\n2. 둘\n", { preset: "official" })
  assert.deepEqual(t, ["1. 장", "가. 먼저", "나. 하나", "다. 둘"])
})

test("장 아래 1. 에 딸린 가. 는 한 단계 아래에서 따로 센다", async () => {
  const t = await lines("# 제목\n\n## 장\n\n1. 하나\n\n가. 세부 하나\n\n나. 세부 둘\n\n2. 둘\n", { preset: "official" })
  assert.deepEqual(t, ["1. 장", "가. 하나", "1) 세부 하나", "2) 세부 둘", "나. 둘"])
})

test("세 자리 번호도 건너뛴 자리까지 원고대로", async () => {
  assert.deepEqual(await lines("# 제목\n\n99. 가\n100. 나\n105. 다\n", { preset: "official" }), ["99. 가", "100. 나", "105. 다"])
})
