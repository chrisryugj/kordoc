/**
 * reflowPages: 렌더러가 그리지 않은 문서 끝 빈 구역(글·개체 없음)은 쪽을 세지 않는다(렌더 쪽 수와 같게).
 *
 * licbyl2 검찰사건사무규칙 (구속집행정지자, 보석자) 재수용 지휘 서식 HWP·HWPX(한컴 PDF 1쪽): 서식 구역 뒤 빈 구역 하나를 한 쪽으로 세
 * reflowPages 가 2쪽이었다. 렌더는 끝 빈 구역을 찍지 않아 1쪽.
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"

const corpus = (p: string) => fileURLToPath(new URL(`../bench/corpus/${p}`, import.meta.url))

describe("reflowPages: 끝 빈 구역은 쪽을 세지 않는다", () => {
  for (const ext of ["hwp", "hwpx"]) {
    const doc = corpus(`licbyl2/18253323_검찰사건사무규칙_(구속집행정지자, 보석자) 재수용 지휘.${ext}`)
    it(`${ext}: 1쪽`, { skip: !existsSync(doc) }, async () => {
      const r = await parse(readFileSync(doc), { reflowPages: true })
      assert.ok(r.success)
      if (r.success) {
        assert.equal(r.metadata?.pageCount, 1)
        assert.ok(r.blocks.every(b => (b.pageNumber ?? 1) === 1))
      }
    })
  }
})
