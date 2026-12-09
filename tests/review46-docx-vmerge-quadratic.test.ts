/**
 * 재현: DOCX parseTable 의 "내용 있는 vMerge continue 칸" 처리(docx/parser.ts 782~797행)가 칸마다 위 행을 하나씩 거슬러
 * 오르며 행마다 find 로 칸을 훑는다. 위에 시작 칸이 없는(고아) continue 칸에 글이 든 표는 행 수의 제곱(× 열 수²)으로 느려진다.
 * 120KB 짜리 입력으로 십수 초.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

async function table(rows: number, cols: number, vmerge: boolean) {
  const tc = `<w:tc>${vmerge ? "<w:tcPr><w:vMerge/></w:tcPr>" : ""}<w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>`
  return makeDocx(`<w:tbl>${`<w:tr>${tc.repeat(cols)}</w:tr>`.repeat(rows)}</w:tbl>`)
}

async function time(buf: Buffer) {
  const t = performance.now()
  const r = await parse(buf)
  assert.ok(r.success)
  return performance.now() - t
}

test("결함: 글 든 고아 vMerge continue 칸 4000행×40열: 같은 크기 일반 표보다 수십 배 느리다", async () => {
  const plain = await time(await table(4000, 40, false))
  const buf = await table(4000, 40, true)
  const merged = await time(buf)
  assert.ok(merged < plain * 5 + 1000, `vMerge 처리에 ${(merged / 1000).toFixed(1)}초 (일반 ${(plain / 1000).toFixed(1)}초)`)
})
