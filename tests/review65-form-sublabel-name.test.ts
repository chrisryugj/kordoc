/**
 * 65차 리뷰: 행 머리("신청인" 여러 행) 값이 옆의 인쇄된 하위 이름표("업체(업소)명"·"상호(법인인 경우 법인의 명칭)"·"기관ㆍ단체 또는 법인명")를
 * 지우고 그 자리에 들어갔다. 그 옆 칸도 이름표라(서식이 칸 안에 적는 꼴) 빈칸으로 가리던 규칙이 안 걸렸다. 사람 이름("최상호"·"이소명")은 값이다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { extractFormFields, fillForm, markdownToHwpx, parse } from "../src/index.js"
import { isNameSubLabel } from "../src/form/recognize.js"

const form = (sub: string, after: string): string =>
  `<table>\n<tr><td rowspan="2">신청인</td><td>${sub}</td>${after}</tr>\n<tr><td${after ? ' colspan="2"' : ""}>주소 또는 소재지</td></tr>\n</table>\n`

for (const [sub, after] of [
  ["업체(업소)명", "<td>사업장 규모(㎡)</td>"], ["상호(법인인 경우 법인의 명칭)", "<td>등록번호(제조업자만 적습니다)</td>"],
  ["기관ㆍ단체 또는 법인명", "<td>법인등록번호(사업자등록번호)</td>"], ["기관명:", "<td>사업자등록번호:</td>"], ["상호", "<td>사업자등록번호(법인의 경우 법인등록번호)</td>"],
  ["성명(법인인 경우 명칭 및 대표자 성명)", "<td>주민등록번호</td>"], ["성 명", ""],
]) test(`행 머리 값은 하위 이름표 "${sub}" 를 지우지 않는다 (두 경로·필드 인식)`, async () => {
  const doc = Buffer.from(await markdownToHwpx(form(sub, after)))
  for (const fmt of ["hwpx-preserve", "markdown"] as const) {
    const r = await fillForm(doc, { 신청인: "홍길동" }, fmt)
    const md = fmt === "markdown" ? r.output as string : await parse(Buffer.from(r.output as ArrayBuffer), { layoutTables: "keep" }).then(p => (p.success ? p.markdown : ""))
    assert.ok(md.includes(sub), `${fmt}: ${md}`)
    assert.ok(!md.includes("홍길동"), `${fmt}: ${md}`)
    assert.deepEqual(r.fill.unmatched, ["신청인"], fmt)
  }
  const p = await parse(doc, { layoutTables: "keep", keepTrailingEmptyCols: true })
  assert.ok(p.success)
  if (p.success) assert.ok(!extractFormFields(p.blocks).fields.some(f => f.label === "신청인" && f.value === sub))
})

test("다시 채우는 값은 그대로 값 자리다: 사람 이름·법인 이름, 한 행짜리 이름표", () => {
  for (const v of ["홍길동", "최상호", "이소명", "임종명", "주식회사 가나", "가나조합", "광진구청"]) assert.equal(isNameSubLabel(2, v), false, v)
  assert.equal(isNameSubLabel(1, "상호"), false)
  for (const v of ["업체(업소)명", "조합명(연합회명)", "명칭(상호)", "대표자 성명"]) assert.equal(isNameSubLabel(2, v), true, v)
})

test("신청인 값 칸이 있는 다시 채움은 전처럼 바꾼다", async () => {
  const doc = Buffer.from(await markdownToHwpx(form("홍길동", "<td>02-000-0000</td>")))
  const r = await fillForm(doc, { 신청인: "김철수" }, "markdown")
  assert.ok((r.output as string).includes("김철수") && !(r.output as string).includes("홍길동"), r.output as string)
})
