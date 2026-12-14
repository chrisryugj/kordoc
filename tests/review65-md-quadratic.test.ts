/**
 * 65차 리뷰: 역슬래시·빈칸·<br> 이 길게 이어진 글에서 정규식이 묶음 안 자리마다 묶음 끝까지 다시 세어 제곱 시간이었다.
 * 역슬래시 10만 자 문단 하나(1.7KB DOCX)의 파싱이 30.8초, 빈칸 10만 개를 plain 으로 낼 때 19.4초(리뷰 실측)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { escapeGfm } from "../src/table/builder.js"
import { toPlainMarkdown } from "../src/plain-markdown.js"
import { styledInline } from "../src/roundtrip/inline-edit.js"
import { P, R, docx, timed } from "./review63k-ooxml-fixtures.js"
import { budget } from "./time-budget.js"

const N = 100_000

test("역슬래시 10만 자 DOCX 파싱이 글자 수에 비례한다", async () => {
  const file = await docx(P(R("\\".repeat(N))))
  const [r, ms] = await timed(() => parse(file))
  assert.ok(r.success)
  assert.ok(r.markdown.length >= N)
  assert.ok(ms < budget(2000), `${Math.round(ms)}ms`)
})

test("긴 빈칸·<br> 묶음을 평문으로, 긴 역슬래시를 강조 읽기로 낼 때도 같다", async () => {
  const [plain, a] = await timed(async () => toPlainMarkdown(`가${" ".repeat(N)}나`))
  assert.equal(plain.length, N + 2)
  const [, b] = await timed(async () => toPlainMarkdown("<br>".repeat(N / 4) + "끝"))
  const [styled, c] = await timed(async () => styledInline("\\".repeat(N)))
  assert.ok(styled.plain.length > 0)
  for (const ms of [a, b, c]) assert.ok(ms < budget(1500), `${Math.round(ms)}ms`)
})

test("결과는 종전과 같다: 링크 닫는 괄호 이스케이프, 줄 끝 빈칸·칸 끝 <br> 걷기", () => {
  assert.equal(escapeGfm("[가](javascript:x)"), "[가\\](javascript:x)")
  assert.equal(escapeGfm("가\\](나) \\\\](다)"), "가\\\\\\](나) \\\\\\\\\\](다)")
  assert.equal(toPlainMarkdown("가  \n\t 나 \t\n<td>다<br><br></td> 라<br>마"), "가\n\t 나\n<td>다</td> 라<br>마")
})
