/**
 * 60차 리뷰: parse-worker protocol 2 의 transport.images "files"(externalizeImages)가 그림 바이트를 holder 마다 sha256 해,
 * 그림 하나를 블록 1만 6천 개가 가리키는 코퍼스 10MB HWP 에서 21초였다. 같은 버퍼는 한 번만 해시한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { externalizeImages } from "../src/cli/parse-worker-v2.js"
import type { IRBlock, ParseResult } from "../src/types.js"
import { assertGrowth, cpuMs, elapsed } from "./time-budget.js"

test("같은 버퍼를 가리키는 블록 2,000개: 해시 한 번 값의 수십 배 안에 한 파일로", async () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-r60-assets-"))
  try {
    const img = new Uint8Array(4 * 1024 * 1024)
    img.set([0x89, 0x50, 0x4e, 0x47])
    let id = 0
    const externalize = async (): Promise<number> => {
      const blocks: IRBlock[] = Array.from({ length: 2000 }, () => ({ type: "image", text: "image_001.png", imageData: { data: img, mimeType: "image/png", filename: "BIN0001.png" } }))
      const result = { success: true, fileType: "hwp", markdown: "", blocks, images: [{ filename: "image_001.png", data: img, mimeType: "image/png" }] } as ParseResult
      const t = cpuMs()
      const dir = await externalizeImages(result, root, ++id)
      const ms = cpuMs() - t
      assert.ok(dir)
      assert.deepEqual(readdirSync(dir), ["image_001.png"])
      for (const b of blocks) assert.deepEqual((b.imageData as { dataRef?: unknown }).dataRef, { path: "image_001.png", byteLength: img.byteLength })
      rmSync(dir, { recursive: true, force: true }) // 여러 번 실행해도 4MB 그림이 쌓이지 않게
      return ms
    }
    // 종전엔 holder 2,001개를 모두 해시해 해시 한 번의 2,000배 남짓이었다
    await assertGrowth(elapsed(() => createHash("sha256").update(img).digest("hex")), externalize, hash => hash * 50)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
