// 101차: 안내문의 "kordoc *.pdf -d 결과" 가 윈도우에서는 되지 않았다. 윈도우 명령 창·PowerShell 은 * 를 풀지 않고 넘겨 "*.pdf" 라는 파일을 찾았다
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expandWildcards } from "../src/cli/wildcards.js"

test("expandWildcards: 윈도우에서만 마지막 이름의 * · ? 를 그 폴더 파일로 푼다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-glob-"))
  const p = (n: string) => join(dir, n)
  try {
    for (const f of ["나.pdf", "가 (1).PDF", "다.hwp", "가1.pdf.txt", "a+b.pdf"]) writeFileSync(p(f), "")
    mkdirSync(p("폴더.pdf"))
    assert.deepEqual(expandWildcards([p("*.pdf"), p("다.hwp")], "win32"), [p("a+b.pdf"), p("가 (1).PDF"), p("나.pdf"), p("다.hwp")])
    assert.deepEqual(expandWildcards([p("?.pdf")], "win32"), [p("나.pdf")])
    assert.deepEqual(expandWildcards([p("a+*.pdf")], "win32"), [p("a+b.pdf")])
    assert.deepEqual(expandWildcards([p("*.docx"), p("없는폴더/*.pdf")], "win32"), [p("*.docx"), p("없는폴더/*.pdf")], "맞는 파일이 없으면 그대로")
    assert.deepEqual(expandWildcards([p("*.pdf")], "darwin"), [p("*.pdf")], "맥·리눅스는 셸이 이미 풀었다")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
