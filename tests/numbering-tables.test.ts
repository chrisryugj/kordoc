/**
 * 번호 글자 표(甲乙丙·갑을병·㊀·子丑寅)는 shared/numbering 한 곳에 두고, 형식마다 두 방식 중 하나로 쓴다:
 * 되풀이(HWP5·HWPX·렌더, DOCX 가나) · 표 뒤 아라비아 숫자(DOCX·ODT 한자류).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import {
  cycleTable, tableOrDigits, CIRCLED_HANJA_DIGITS, GAPEUL_HANGUL, GAPEUL_HANJA, ZODIAC_HANJA,
} from "../src/shared/numbering.js"

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith(".ts") ? [p] : []
  })
}

describe("번호 글자 표 공용", () => {
  it("두 방식: 되풀이 · 표 뒤 아라비아 숫자, 0 이하는 아라비아 숫자", () => {
    assert.deepEqual([1, 10, 11, 0].map(n => cycleTable(n, GAPEUL_HANJA)), ["甲", "癸", "甲", "0"])
    assert.deepEqual([1, 10, 11, 0].map(n => tableOrDigits(n, GAPEUL_HANJA)), ["甲", "癸", "11", "0"])
    assert.deepEqual([1, 12, 13].map(n => tableOrDigits(n, ZODIAC_HANJA)), ["子", "亥", "13"])
    assert.deepEqual([1, 10, 11].map(n => cycleTable(n, CIRCLED_HANJA_DIGITS)), ["㊀", "㊉", "㊀"])
    assert.deepEqual([3, 13].map(n => cycleTable(n, GAPEUL_HANGUL)), ["병", "병"])
  })

  it("표 글자는 src 안 한 파일에만 있다", () => {
    const root = join(import.meta.dirname, "..")
    const files = sourceFiles(join(root, "src"))
    for (const table of [GAPEUL_HANJA, GAPEUL_HANGUL, CIRCLED_HANJA_DIGITS, ZODIAC_HANJA]) {
      const hits = files.filter(f => readFileSync(f, "utf8").includes(table))
      assert.deepEqual(hits.map(f => relative(root, f)), [join("src", "shared", "numbering.ts")], table)
    }
  })
})
