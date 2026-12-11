/**
 * 60차 리뷰: parse-worker protocol 2 의 transport.images "files"(externalizeImages)가 그림을 모을 때 children·표 칸·캡션 블록만 걷고
 * 각주 속 블록(footnoteBlocks)은 걷지 않았다. 지금 각주 속 블록은 표만 담지만, 그림이 들면 그 바이트는 파일로 빠지지 않고 응답에 남는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { externalizeImages } from "../src/cli/parse-worker-v2.js"
import type { IRBlock, ParseResult } from "../src/types.js"

test("transport.images files: 각주 속 블록(표 칸 안 포함)의 그림도 파일로 빼고 dataRef 로 바꾼다", async () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-r60-fn-"))
  try {
    const img = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const inNote: IRBlock = { type: "image", text: "fn.png", imageData: { data: img, mimeType: "image/png", filename: "fn.png" } }
    const other = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]) // 같은 바이트는 한 파일로 묶이니 다른 바이트로
    const inCell: IRBlock = { type: "image", text: "cell.png", imageData: { data: other, mimeType: "image/png", filename: "cell.png" } }
    const blocks: IRBlock[] = [{
      type: "paragraph", text: "본문1)", footnoteText: "1) 주석",
      footnoteBlocks: [inNote, { type: "table", table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "", colSpan: 1, rowSpan: 1, blocks: [inCell] }]] } }],
    }]
    const result = { success: true, fileType: "hwpx", markdown: "", blocks } as ParseResult
    const dir = await externalizeImages(result, root, 1)
    assert.ok(dir, "그림이 있으니 폴더를 만든다")
    assert.deepEqual(readdirSync(dir).sort(), ["cell.png", "fn.png"])
    for (const b of [inNote, inCell]) {
      const h = b.imageData as { data?: unknown; dataRef?: unknown }
      assert.equal(typeof h.data, "undefined")
      assert.deepEqual(h.dataRef, { path: b.text, byteLength: img.byteLength })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
