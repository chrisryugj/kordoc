/**
 * 56차 리뷰: HWPML
 *  - 각주 안 문단 안 각주 … 1,000겹이면 collectNote → collectCellText(깊이 0부터) → extractParagraphText → collectCharText(깊이 0부터)로
 *    깊이 상한이 각주마다 초기화돼 호출 스택을 넘겼다 → 문서 전체 PARSE_ERROR
 *  - pageCount 를 내지 않아 pages 가 문서와 겹치지 않아도 경고 없는 빈 성공(다른 형식은 PARTIAL_PARSE 경고)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

const hml = (body: string) => new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0">${body}</SECTION></BODY></HWPML>`).buffer

test("HWPML 각주 1,000겹 중첩도 앞뒤 본문을 읽는다(스택 넘침 없음)", async () => {
  let inner = "<CHAR>끝</CHAR>"
  for (let i = 0; i < 1000; i++) inner = `<CHAR>${i}</CHAR><FOOTNOTE><PARALIST><P><TEXT>${inner}</TEXT></P></PARALIST></FOOTNOTE>`
  const r = await parse(hml(`<P><TEXT><CHAR>앞 본문</CHAR></TEXT></P><P><TEXT>${inner}</TEXT></P><P><TEXT><CHAR>뒤 본문</CHAR></TEXT></P>`))
  assert.ok(r.success, `문서 전체 실패: ${!r.success ? `${r.code} ${r.error}` : ""}`)
  if (!r.success) return
  assert.ok(r.markdown.includes("앞 본문") && r.markdown.includes("뒤 본문"), r.markdown.slice(0, 300))
})

test("HWPML 각주 안 각주(몇 겹)는 그대로 읽는다", async () => {
  let inner = "<CHAR>가장 안</CHAR>"
  for (let i = 0; i < 5; i++) inner = `<CHAR>겹${i}</CHAR><FOOTNOTE><PARALIST><P><TEXT>${inner}</TEXT></P></PARALIST></FOOTNOTE>`
  const r = await parse(hml(`<P><TEXT>${inner}</TEXT></P>`))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("가장 안"), r.markdown)
})

test("HWPML 은 구역 수를 pageCount 로 내고, 겹치지 않는 쪽 범위는 PARTIAL_PARSE 경고", async () => {
  const two = await parse(hml('<P><TEXT><CHAR>첫 구역</CHAR></TEXT></P></SECTION><SECTION Id="1"><P><TEXT><CHAR>둘째 구역</CHAR></TEXT></P>'))
  assert.ok(two.success)
  if (!two.success) return
  assert.equal(two.pageCount, 2)
  const r = await parse(hml("<P><TEXT><CHAR>본문</CHAR></TEXT></P>"), { pages: "5" })
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.markdown, "")
  assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("겹치지 않")), JSON.stringify(r.warnings))
  const second = await parse(hml('<P><TEXT><CHAR>첫 구역</CHAR></TEXT></P></SECTION><SECTION Id="1"><P><TEXT><CHAR>둘째 구역</CHAR></TEXT></P>'), { pages: "2" })
  assert.ok(second.success && second.markdown.includes("둘째 구역") && !second.markdown.includes("첫 구역"))
})
