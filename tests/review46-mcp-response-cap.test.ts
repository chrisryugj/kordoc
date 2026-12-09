/**
 * 재현: MCP 응답 상한(MAX_RESPONSE_CHARS 200,000자, capResponseText)을 parse_document·parse_pages·parse_chunks·lint·redact 는 거는데
 * parse_table·compare_documents·parse_form·fill_form(마크다운 미리보기)·extract_tables 는 걸지 않는다. 큰 표·큰 문서 비교 한 번에
 * 클라이언트 도구 응답 한도를 넘는 응답이 나간다(shared.ts 주석: 응답 한도를 넘기면 호출 자체가 깨진다).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { call, withRoot } from "./review46-mcp.js"
import { makeXlsx, inlineCell, makeDocx, p } from "./review46-ooxml.js"

const CAP = 200_000

async function bigSheet(n: number) {
  let rows = ""
  for (let r = 1; r <= n; r++) rows += `<row r="${r}">${inlineCell(`A${r}`, `이름${r}`)}${inlineCell(`B${r}`, `서울특별시 광진구 어느길 ${r}번지`)}</row>`
  return makeXlsx([{ name: "명부", rows }])
}

test("대조: parse_document 는 200,000자에서 자른다", async () => {
  await withRoot(async root => {
    const f = join(root, "big.xlsx")
    await writeFile(f, await bigSheet(12_000))
    const r = await call("parse_document", { file_path: f })
    assert.ok(r.text.length <= CAP + 500)
  })
})

test("결함: parse_table 은 상한 없이 표 전체를 낸다", async () => {
  await withRoot(async root => {
    const f = join(root, "big.xlsx")
    await writeFile(f, await bigSheet(12_000))
    const r = await call("parse_table", { file_path: f, table_index: 0 })
    assert.ok(r.text.length <= CAP + 500, `parse_table 응답 ${r.text.length.toLocaleString()}자: 상한 ${CAP.toLocaleString()}자 초과`)
  })
})

test("결함: compare_documents 는 상한 없이 줄마다 낸다", async () => {
  await withRoot(async root => {
    const a = join(root, "a.docx"), b = join(root, "b.docx")
    const n = 4000
    await writeFile(a, await makeDocx(Array.from({ length: n }, (_, i) => p(`가 ${i}번째 문단입니다. `.repeat(8))).join("")))
    await writeFile(b, await makeDocx(Array.from({ length: n }, (_, i) => p(`나 ${i}번째 다른 글입니다. `.repeat(8))).join("")))
    const r = await call("compare_documents", { file_path_a: a, file_path_b: b })
    assert.ok(r.text.length <= CAP + 500, `compare_documents 응답 ${r.text.length.toLocaleString()}자: 상한 초과`)
  })
})
