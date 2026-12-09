/**
 * 재현: 음수 w:gridSpan(기형 DOCX)이면 그 뒤 칸의 그리드 열이 음수가 되어 buildTableDirect 가 칸을 버린다(글 유실, 경고 없음).
 * docx/parser.ts 764행 `parseInt(...) || 1` 은 0·NaN 만 막는다. 같은 파일의 음수 gridBefore 는 이미 클램프한다(753행).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

const tc = (t: string, gs?: string) => `<w:tc>${gs ? `<w:tcPr><w:gridSpan w:val="${gs}"/></w:tcPr>` : ""}<w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`

test("결함: gridSpan -3 뒤 칸 글이 사라진다", async () => {
  const r = await parse(await makeDocx(`<w:tbl><w:tr>${tc("첫칸", "-3")}${tc("둘째칸")}${tc("셋째칸")}</w:tr><w:tr>${tc("a")}${tc("b")}${tc("c")}</w:tr></w:tbl>`))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("둘째칸") && r.markdown.includes("셋째칸"), "음수 gridSpan 뒤 칸 글이 출력에 없다")
})
