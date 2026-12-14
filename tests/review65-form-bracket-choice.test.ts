/**
 * 65차 리뷰: "[ ] 예 [ ] 아니오" 고르기 칸. 채우기 경고는 "고를 항목 이름을 키로 ☑ 를 주세요" 라고 안내하는데 그대로 {"예":"☑"} 를 넣어도
 * unmatched 였다("□ 예" 꼴만 됐다). 법령 서식 557건 중 151건이 이 꼴이고 "[ ]에는 해당되는 곳에 √표를 합니다" 라고 적는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { extractFormSchema, fillForm, markdownToHwpx, parse, type FillInput } from "../src/index.js"

const doc = async (cell: string): Promise<ArrayBuffer> => markdownToHwpx(`| 동의 여부 | ${cell} |\n| --- | --- |\n| 성명 |  |\n`)

/** 두 채우기 경로(IR·서식 보존)로 채운 첫 행 값 칸 글 */
async function fill(cell: string, values: Record<string, FillInput>) {
  const buf = await doc(cell)
  const out: Array<{ fmt: string; text: string; filled: string[]; unmatched: string[]; warnings: string[] }> = []
  for (const fmt of ["markdown", "hwpx-preserve"] as const) {
    const r = await fillForm(new Uint8Array(buf), values, fmt)
    const md = fmt === "markdown" ? r.output as string : await parse(r.output as ArrayBuffer, { layoutTables: "keep" }).then(p => (p.success ? p.markdown : ""))
    const text = md.split("\n")[0].replace(/^\| 동의 여부 \| | \|$/g, "").replace(/\\(?=[[\]])/g, "")
    out.push({ fmt, text, filled: r.fill.filled.map(f => `${f.key}=${f.value}`), unmatched: r.fill.unmatched, warnings: (r.fill as { warnings?: string[] }).warnings ?? [] })
  }
  return out
}

for (const value of ["☑", "√", "v"]) {
  test(`항목 이름을 키로 ${value} 를 주면 [√] 로 고른다 (두 경로)`, async () => {
    for (const r of await fill("[ ] 예 [ ] 아니오", { 예: value })) {
      assert.equal(r.text, "[√] 예 [ ] 아니오", r.fmt)
      assert.deepEqual(r.filled, ["예=☑"], r.fmt)
      assert.deepEqual(r.unmatched, [], r.fmt)
    }
  })
}

test("빈칸 없는 [ ], 여러 낱말 항목, 괄호 설명이 붙은 항목", async () => {
  for (const [cell, key, want] of [
    ["[  ]신규 [  ]변경", "변경", "[ ]신규 [√]변경"],
    ["[ ] 신규 등록 [ ] 변경 등록", "변경 등록", "[ ] 신규 등록 [√] 변경 등록"],
    ["[ ] 직접(본인) [ ] 대리(위임장 첨부)", "대리", "[ ] 직접(본인) [√] 대리(위임장 첨부)"],
    ["□ 신규 등록 □ 변경 등록", "변경 등록", "□ 신규 등록 ☑ 변경 등록"],
    ["[ ] 남 / [ ] 여", "남", "[√] 남 / [ ] 여"],
    ["[ ] 유 ㆍ [ ] 무", "유", "[√] 유 ㆍ [ ] 무"],
    ["[ ] 동의합니다. [ ] 동의하지 않습니다.", "동의합니다", "[√] 동의합니다. [ ] 동의하지 않습니다."],
  ] as const) for (const r of await fill(cell, { [key]: "☑" })) assert.equal(r.text, want, `${r.fmt}: ${cell}`)
})

test("[ ] 항목의 첫 낱말만 같은 키는 고르지 않고 unmatched 로 알린다", async () => {
  for (const r of await fill("[ ] 변경 신고 [ ] 변경 허가", { 변경: "☑" })) {
    assert.equal(r.text, "[ ] 변경 신고 [ ] 변경 허가", r.fmt)
    assert.deepEqual(r.unmatched, ["변경"], r.fmt)
  }
})

test("체크 뜻이 아닌 값·빈 값은 고르지 않는다. 칸 이름을 키로 주면 덮지 않고 안내한다", async () => {
  for (const v of ["", "아니오"]) for (const r of await fill("[ ] 예 [ ] 아니오", { 예: v })) assert.equal(r.text, "[ ] 예 [ ] 아니오", r.fmt)
  const both = await fill("[ ] 예 [ ] 아니오", { "동의 여부": "예", 예: "☑" })
  for (const r of both) {
    assert.equal(r.text, "[√] 예 [ ] 아니오", r.fmt)
    assert.deepEqual(r.unmatched, ["동의 여부"], r.fmt)
  }
  assert.match(both[0].warnings.join(), /고를 항목 이름을 키로 "☑"/)
  // "○" 는 채우기가 고르지 못하는 표지라 되지 않는 방법을 안내하지 않는다
  const circle = (await fill("○ 있음 ○ 없음", { "동의 여부": "있음" }))[0]
  assert.equal(circle.text, "○ 있음 ○ 없음")
  assert.doesNotMatch(circle.warnings.join(), /고를 항목 이름을 키로/)
})

test("[√] 로 고른 칸도 서식 스키마에서 checkbox", async () => {
  const p = await parse(await doc("[√] 예 [ ] 아니오"), { layoutTables: "keep" })
  assert.ok(p.success)
  if (p.success) assert.equal(extractFormSchema(p.blocks).fields.find(f => f.label === "동의 여부")?.type, "checkbox")
})
