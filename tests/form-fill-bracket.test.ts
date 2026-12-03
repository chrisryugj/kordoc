/**
 * 괄호로 싼 입력란 줄 채우기: 빈 자리에 넣을 때 닫는 괄호 앞에 빈칸을 두지 않고, 둥근 괄호도 짝으로 보아 닫는 괄호를 지킨다.
 * 종전엔 "[부서명: ]" → "[부서명: 스마트정보과 ]", "(부서명: )" → "(부서명: 스마트정보과" (닫는 괄호를 값으로 덮음)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, fillHwpx, parse, extractFormSchema } from "../src/index.js"
import { padInsertion } from "../src/form/match.js"

async function fillLine(line: string, values: Record<string, string>): Promise<string> {
  const out = await fillHwpx(await markdownToHwpx(`${line}\n\n본문입니다.\n`), values)
  const r = await parse(((out as { buffer?: ArrayBuffer }).buffer ?? out) as ArrayBuffer, { layoutTables: "keep" })
  return r.markdown.split("\n")[0]
}

test("괄호로 싼 빈 입력란을 채우면 닫는 괄호를 지키고 그 앞을 띄우지 않는다", async () => {
  assert.equal(await fillLine("[부서명: ]", { 부서명: "스마트정보과" }), "[부서명: 스마트정보과]")
  assert.equal(await fillLine("(부서명: )", { 부서명: "스마트정보과" }), "(부서명: 스마트정보과)")
  assert.equal(await fillLine("【담당자: 】", { 담당자: "홍길동" }), "【담당자: 홍길동】")
  assert.equal(await fillLine("신청인(대표자: ) 주소: ", { 대표자: "홍길동", 주소: "서울" }), "신청인(대표자: 홍길동) 주소: 서울")
  assert.equal(await fillLine("성명:      작성일자:   ", { 성명: "홍길동", 작성일자: "2026. 12. 3." }), "성명: 홍길동 작성일자: 2026. 12. 3.")
})

test("둥근 괄호 안 라벨의 값은 닫는 괄호에서 끝난다", async () => {
  const r = await parse(await markdownToHwpx("(단위: 명 / 천원)\n\n본문입니다.\n"), { layoutTables: "keep" })
  assert.deepEqual(extractFormSchema(r.blocks).fields.map(f => `${f.label}=${f.value}`), ["단위=명 / 천원"])
  const nested = await parse(await markdownToHwpx("(출처: S. Nadalin et al. (2016)) 본문 계속\n"), { layoutTables: "keep" })
  assert.deepEqual(extractFormSchema(nested.blocks).fields.map(f => `${f.label}=${f.value}`), ["출처=S. Nadalin et al. (2016)"])
  assert.equal(padInsertion("[부서명: ]", 6, "값"), "값")
  assert.equal(padInsertion("성명:작성일자:", 3, "값"), " 값 ")
})
