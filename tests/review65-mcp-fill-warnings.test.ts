// 65차: MCP fill_form 과 fillForm(hwpx-preserve)이 채우기 경고를 버려, 한 값이 다른 사람 칸에 들어가고 원래 값이 사라져도 경고 없이 완료로 답했다
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fillForm, markdownToHwpx, parse } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const FORM = "## 신청인\n\n| 성 명 |  | 연락처 |  |\n|---|---|---|---|\n| 개인정보 동의 | □ 예 □ 아니오 | 비고 | ※ 기관에서 적는 칸 |\n\n## 대리인\n\n| 성명 |  |\n|---|---|\n| 관계 |  |\n"
const FIELDS = { "성 명": "김신청", "성명": "박대리", "개인정보 동의": "예", "비고": "없음", "관계": "배우자" }

test("fill_form: 이름 충돌·고르기 칸·안내 글 칸 경고를 응답에 싣는다(hwpx-preserve·hwpx·markdown)", async () => {
  await withRoot(async root => {
    const form = join(root, "form.hwpx")
    await writeFile(form, Buffer.from(await markdownToHwpx(FORM)))
    for (const output_format of ["hwpx-preserve", "hwpx", "markdown"]) {
      for (const output_path of [undefined, join(root, output_format === "markdown" ? "out.md" : `out-${output_format}.hwpx`)]) {
        const r = await call("fill_form", { file_path: form, fields: FIELDS, output_format, ...(output_path ? { output_path } : {}) })
        assert.ok(!r.isError, r.text)
        const at = `${output_format} ${output_path ? "저장" : "응답"}`
        assert.match(r.text, /⚠️ 입력 라벨 "성명"이 정규화 키 "성명"에서 다른 라벨과 충돌/, at)
        assert.match(r.text, /⚠️ 입력 "개인정보 동의" 의 값은 넣지 않았습니다.*고르기 칸/, at)
        assert.match(r.text, /⚠️ 입력 "비고" 의 값은 넣지 않았습니다.*안내 글/, at)
        assert.match(r.text, /⚠️ 에 이유가 적힌 항목은 그 이유대로/, at)
      }
    }
  })
})

test("fill_form: 경고가 없으면 종전 응답 그대로", async () => {
  await withRoot(async root => {
    const form = join(root, "form.hwpx")
    await writeFile(form, Buffer.from(await markdownToHwpx(FORM)))
    const r = await call("fill_form", { file_path: form, fields: { 관계: "배우자", 없는칸: "값" }, output_path: join(root, "out.hwpx") })
    assert.doesNotMatch(r.text, /⚠️/)
    assert.match(r.text, /매칭 실패: 없는칸/)
  })
})

test("fill_form mask_values: 경고에 든 칸 원래 글을 가린다", async () => {
  await withRoot(async root => {
    const form = join(root, "form.hwpx")
    // "신고" 값은 이름이 앞부분만 같은 "신고인" 칸 옆 글을 덮지 않고, 그 글(개인정보일 수 있다)을 경고에 싣는다
    await writeFile(form, Buffer.from(await markdownToHwpx("| 신고인 | 홍길동 010-1234-5678 |\n|---|---|\n| 관계 |  |\n")))
    for (const output_format of ["hwpx-preserve", "markdown"]) {
      const args = { file_path: form, fields: { 신고: "접수함", 관계: "본인" }, output_format }
      const open = await call("fill_form", args)
      assert.match(open.text, /넣지 않았습니다.*글 "홍길동 010-1234-5678"/, output_format)
      const masked = await call("fill_form", { ...args, mask_values: true })
      assert.match(masked.text, /⚠️ 입력 "신고" 의 값은 넣지 않았습니다.*"신고인".*글 \[가림\]\)는 글이 든 다른 칸이라/, output_format)
      assert.doesNotMatch(masked.text, /홍길동|010-1234/, output_format)
    }
  })
})

test("fillForm: hwpx-preserve 도 fill.warnings 를 돌려준다", async () => {
  const form = Buffer.from(await markdownToHwpx(FORM))
  const r = await fillForm(form, FIELDS, "hwpx-preserve")
  assert.equal(r.fill.warnings?.length, 3)
  assert.match(r.fill.warnings![0], /충돌/)
  assert.equal((await fillForm(form, FIELDS, "markdown")).fill.warnings?.length, 3)
  const clean = await fillForm(form, { 관계: "배우자" }, "hwpx-preserve")
  assert.equal(clean.fill.warnings, undefined)
  assert.ok((await parse(Buffer.from(clean.output as ArrayBuffer))).success)
})
