/**
 * 58차 리뷰: 메모 수·메모 글 전체에 상한이 없었다(#318). 메모마다 붙은 글·문단(각 2,000자까지)을 실어 결과가 메모 수 × 2,000자,
 * 7KB PPTX(옛 메모 4만 개) 1.6억 자. locateMemoBlocks(형식 공통)가 문서 하나에 메모 수 MAX_MEMOS·메모 글 MAX_MEMO_CHARS 까지 싣고
 * 넘으면 뒤 메모를 빼고 PARTIAL_PARSE 경고. 메모 글(text)도 센다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import * as memoNotes from "../src/memo-notes.js"
import type { MemoNote } from "../src/types.js"
import { NS, REL, pptx, pptxOf, shape, slide } from "./review58-pptx.js"

// 고치기 전 코드에는 상한 상수가 없다: 같은 값으로 시험이 돌아 실패를 보이게
const { locateMemoBlocks } = memoNotes
const MAX_MEMOS: number = (memoNotes as { MAX_MEMOS?: number }).MAX_MEMOS ?? 10_000
const MAX_MEMO_CHARS: number = (memoNotes as { MAX_MEMO_CHARS?: number }).MAX_MEMO_CHARS ?? 16 * 1024 * 1024
const commentsRel =`<Relationship Id="rIdC" Type="${REL}/comments" Target="../comments/comment1.xml"/>`
const legacy = (cms: string) => ({ "ppt/comments/comment1.xml": `<p:cmLst ${NS}>${cms}</p:cmLst>` })
const memoChars = (memos: MemoNote[] = []) => memos.reduce((n, m) => n + m.anchor.length + m.paragraph.length + m.text.length, 0)
const dropWarning = (r: { warnings?: { code: string; message: string }[] }) => (r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE" && /메모/.test(w.message))

test("옛 메모 1만 개가 2,000자 제목에 붙으면 메모 글 상한까지만 싣고 경고", async () => {
  const buf = await pptx(slide(shape(2, `<a:p><a:r><a:t>${"제".repeat(1999)}</a:t></a:r></a:p>`, "title")), commentsRel,
    legacy('<p:cm authorId="0"><p:text>m</p:text></p:cm>'.repeat(10_000)))
  const r = await parse(buf)
  assert.ok(r.success)
  if (!r.success) return
  const chars = memoChars(r.memos)
  assert.ok(chars <= MAX_MEMO_CHARS, `메모 글 ${chars}자`)
  assert.ok(r.memos!.length > 1000, "상한 안의 앞 메모는 싣는다")
  const w = dropWarning(r)
  assert.equal(w.length, 1)
  assert.match(w[0].message, new RegExp(`앞 메모 ${r.memos!.length}개만 .* 뒤 메모 ${10_000 - r.memos!.length}개는 빠졌습니다`))
})

test("짧은 메모가 많으면 메모 수 상한, 슬라이드 여럿에 걸쳐도 문서 하나로 센다", async () => {
  const half = MAX_MEMOS / 2 + 1000
  const cms = '<p:cm authorId="0"><p:text>m</p:text></p:cm>'.repeat(half)
  const s = slide(shape(2, "<a:p><a:r><a:t>제목</a:t></a:r></a:p>", "title"))
  const buf = await pptxOf([[s, commentsRel], [s, `<Relationship Id="rIdC" Type="${REL}/comments" Target="../comments/comment2.xml"/>`]], {
    "ppt/comments/comment1.xml": `<p:cmLst ${NS}>${cms}</p:cmLst>`,
    "ppt/comments/comment2.xml": `<p:cmLst ${NS}>${cms}</p:cmLst>`,
  })
  const r = await parse(buf)
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.memos?.length, MAX_MEMOS)
  const w = dropWarning(r)
  assert.equal(w.length, 1, JSON.stringify(w))
  assert.match(w[0].message, new RegExp(`뒤 메모 ${2 * half - MAX_MEMOS}개는 빠졌습니다`))
})

test("메모 글(text) 자체도 예산에 넣는다", async () => {
  const big = "x".repeat(4 * 1024 * 1024)
  const buf = await pptx(slide(shape(2, "<a:p><a:r><a:t>제목</a:t></a:r></a:p>", "title")), commentsRel,
    legacy(`<p:cm authorId="0"><p:text>${big}</p:text></p:cm>`.repeat(5)))
  const r = await parse(buf)
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.memos?.length, 3)
  assert.ok(memoChars(r.memos) <= MAX_MEMO_CHARS)
  assert.equal(dropWarning(r).length, 1)
})

test("다른 형식이 같이 쓰는 locateMemoBlocks: 상한 안이면 경고 없음, 넘으면 경고 하나", () => {
  const blocks = [{ type: "paragraph" as const, text: "가나다" }]
  const memo: MemoNote = { text: "m", anchor: "나", paragraph: "가나다", offset: 1 }
  const warnings: { code: string; message: string }[] = []
  assert.equal(locateMemoBlocks(blocks, [memo, memo], warnings as never).length, 2)
  assert.equal(warnings.length, 0)
  const many = Array.from({ length: MAX_MEMOS + 5 }, () => memo)
  const out = locateMemoBlocks(blocks, many, warnings as never)
  assert.equal(out.length, MAX_MEMOS)
  assert.equal(out[0].blockIndex, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0].message, /뒤 메모 5개는 빠졌습니다/)
})
