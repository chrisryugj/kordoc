/**
 * 저장 줄이 쪽 절대 좌표라 통째로 다시 짠 구역도 구역 중간 단 영역(다단 설정 나누기)을 쪽 좌표로 옮긴다.
 * 저장 줄이 망가져(degenerate) 다시 짠 구역은 종전대로 옮기지 않는다(단축키 표: 옮기면 글 28개가 용지 밖).
 * 실파일 검증이라 bench/corpus (gitignore) 가 있을 때만.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { layoutDocument } from "../src/render/index.js"

const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus")

/** 쪽 수와 쪽 바닥 아래로 그린 글 조각 수 */
async function measure(rel: string): Promise<{ pages: number; below: number }> {
  const doc = await layoutDocument(readFileSync(join(CORPUS, rel)))
  let below = 0
  for (const p of doc.scene.pages) {
    for (const m of (doc.pageSvg(p.page) ?? "").matchAll(/<text[^>]*\by="(-?[\d.]+)"/g)) if (+m[1] > p.height + 2) below++
  }
  return { pages: doc.scene.pages.length, below }
}

describe("render: 다시 짠 구역의 단 영역", { skip: !existsSync(CORPUS) }, () => {
  it("쪽 절대 좌표 저장 줄 문서(한컴 18쪽)는 단 영역마다 쪽이 늘지 않는다 (65쪽이던 것)", async () => {
    const rel = "rhwp/hwpx/issue2019_floating_form_74312.hwpx"
    if (!existsSync(join(CORPUS, rel))) return
    const { pages } = await measure(rel)
    assert.ok(pages <= 24, `${pages}쪽`)
  })

  it("저장 줄이 망가진 단축키 표는 옮기지 않아 용지 밖 글이 없다", async () => {
    const rel = "rhwp/basic/shortcut.hwp"
    if (!existsSync(join(CORPUS, rel))) return
    const { pages, below } = await measure(rel)
    assert.equal(below, 0)
    assert.equal(pages, 14)
  })
})
