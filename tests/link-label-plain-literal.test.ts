/**
 * 링크 글의 대괄호 표기와 원문 문자 참조 글자 (앱 리뷰):
 * - 링크 글이 "[붙임 2] 명단 (참조)" 인 문서의 plain 출력이 "&#91;붙임 2&#93; 명단 (참조)" 였다(병합 표 칸은 "&amp;#91;"). 글만 저장한 결과에
 *   표기가 그대로 보였다. 링크를 걷은 글은 글자 "[붙임 2] 명단 (참조)" 다
 * - 링크 글 밖의 원문 글자 "&#91;" 를 이스케이프하지 않아 링크 글 표기와 가를 수 없고 렌더러에서 "[" 로 보였다. "\&#91;" 로 낸다("&amp;" → "\&amp;" 와 같은 규칙)
 * 마크다운의 링크 글 표기(&#91;·&#93;)는 그대로다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"
import { escapeGfm } from "../src/table/md-escape.js"
import { toPlainMarkdown } from "../src/plain-markdown.js"
import { budget } from "./time-budget.js"

const LINK = "[&#91;붙임 2&#93; 명단 (참조)](http://a.kr/list)"
const DOC = `앞 글 ${LINK} 뒤 글\n\n| 가 | 나 |\n|---|---|\n| ${LINK} | 2 |\n\n<table>\n<tr><td colspan="2">${LINK}</td></tr>\n<tr><td>1</td><td>2</td></tr>\n</table>\n`

test("plain 출력은 링크 글의 대괄호를 글자로 낸다 (문단·GFM 칸·병합 표 칸)", async () => {
  const doc = Buffer.from(await markdownToHwpx(DOC))
  const md = await parse(doc)
  const plain = await parse(doc, { plain: true })
  assert.ok(md.success && plain.success)
  if (!md.success || !plain.success) return
  // 마크다운의 링크 글 표기는 그대로
  assert.ok(md.markdown.includes(`앞 글 ${LINK} 뒤 글`) && md.markdown.includes(`| ${LINK} | 2 |`), md.markdown)
  assert.ok(!/#9[13];/.test(plain.markdown), plain.markdown)
  assert.ok(plain.markdown.includes("앞 글 [붙임 2] 명단 (참조) 뒤 글"), plain.markdown)
  assert.ok(plain.markdown.includes("| [붙임 2] 명단 (참조) | 2 |"), plain.markdown)
  assert.ok(plain.markdown.includes(`<th colspan="2">[붙임 2] 명단 (참조)</th>`) || plain.markdown.includes(`<td colspan="2">[붙임 2] 명단 (참조)</td>`), plain.markdown)
})

test("링크 글 밖의 원문 글자 &#91;·&#93; 는 \\& 로 이스케이프하고, 링크 글 안 표기는 그대로 둔다", () => {
  assert.equal(escapeGfm("원문 &#91;글&#93; 과 &amp;"), "원문 \\&#91;글\\&#93; 과 \\&amp;")
  assert.equal(escapeGfm(`앞 &#91; ${LINK} 뒤 &#93;`), `앞 \\&#91; ${LINK} 뒤 \\&#93;`)
  // 링크 둘, 주소 없는 대괄호 글, 줄을 넘는 글
  assert.equal(escapeGfm("[a&#93;](https://a.kr) &#91; [&#91;b](https://b.kr)"), "[a&#93;](https://a.kr) \\&#91; [&#91;b](https://b.kr)")
  assert.equal(escapeGfm("[글 &#91;] (주소 아님) &#93;"), "[글 \\&#91;] (주소 아님) \\&#93;")
  assert.equal(escapeGfm("[첫 줄 &#91;\n둘째 줄](https://a.kr)"), "[첫 줄 \\&#91;\n둘째 줄](https://a.kr)")
  // plain 은 이스케이프된 원문 글자를 건드리지 않는다
  assert.equal(toPlainMarkdown("[a\\&#91;b&#93;](https://a.kr) \\&#91;"), "a\\&#91;b] \\&#91;")
})

test("원문 글자 &#91; 는 파싱 → 생성 → 파싱에서 글자 그대로다", async () => {
  const first = await parse(Buffer.from(await markdownToHwpx("원문 \\&#91;글\\&#93; 과 링크 " + LINK + "\n")))
  assert.ok(first.success)
  if (!first.success) return
  assert.equal(first.blocks[0].text, "원문 &#91;글&#93; 과 링크 " + LINK)
  assert.ok(first.markdown.includes("원문 \\&#91;글\\&#93; 과 링크 " + LINK), first.markdown)
  const again = await parse(Buffer.from(await markdownToHwpx(first.markdown)))
  assert.ok(again.success)
  if (again.success) assert.equal(again.blocks[0].text, first.blocks[0].text)
})

test("라벨 찾기는 링크 주소 수에 선형이다 (주소 2만 개)", () => {
  const text = "&#91; " + "x](https://a.kr/1) ".repeat(20000) + "&#93;"
  const t0 = performance.now()
  const out = escapeGfm(text)
  assert.ok(out.startsWith("\\&#91; ") && out.endsWith("\\&#93;"))
  assert.ok(performance.now() - t0 < budget(3000), `${(performance.now() - t0).toFixed(0)}ms`)
})
