import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { renderDocumentToScene } from "../src/index.js"

const DOC = join(import.meta.dirname, "..", "bench", "corpus", "rhwp", "[2027] 온새미로 1 본교재.hwp")

describe("render: 바탕쪽에 표·그림이 든 HWP(코퍼스)", { skip: !existsSync(DOC) }, () => {
  it("HWPX 변환본으로 그린다 — 바탕쪽 개체까지 세어 레코드와 맞춘다(한컴 PDF 46쪽, 어댑터는 끝 빈 구역 쪽을 빠뜨려 45쪽)", async () => {
    const { scene } = await renderDocumentToScene(readFileSync(DOC), { pages: [1] })
    assert.equal(scene.pages.length, 46)
  })

  it("표 id 는 레코드 순서 — 구역마다 바탕쪽 표가 본문 표보다 앞(파서·어댑터와 같은 t{순번})", async () => {
    const { scene } = await renderDocumentToScene(readFileSync(DOC), { pages: [1] })
    const ids = new Set(scene.regions.filter(r => r.type === "table").map(r => r.sourceId))
    // 둘째 구역: 바탕쪽 표 t6·t7, 본문 표 t9 (구역 XML 만 세면 본문 표가 t6 부터였다)
    for (const id of ["t6", "t7", "t9"]) assert.ok(ids.has(id), id)
  })
})
