/**
 * 53차 리뷰 재현: parse-worker transport.images "files" 의 그림 파일 이름 (src/cli/parse-worker-v2.ts externalizeImages).
 * 이름 겹침을 글자 그대로만 보아 대소문자·NFC/NFD 만 다른 이름("A.png"·"a.png")이 대소문자를 가리지 않는 파일 시스템에서
 * 같은 파일이 되고, 배타 생성(wx)이 실패해 요청 전체가 ASSET_WRITE_FAILED 였다. Windows 예약 이름(CON 등)도 그대로 썼다
 */
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { externalizeImages } from "../src/cli/parse-worker-v2.js"
import type { ParseResult } from "../src/types.js"

const key = (s: string) => s.normalize("NFC").toLowerCase()

describe("워커 그림 파일 이름", () => {
  test("대소문자·NFC/NFD 만 다른 이름은 번호를 붙여 따로 쓰고, Windows 예약 이름은 피한다", async () => {
    const root = mkdtempSync(join(tmpdir(), "kordoc-r53-assets-"))
    try {
      const names = ["A.png", "a.png", "한글.png".normalize("NFC"), "한글.png".normalize("NFD"), "CON.png", "nul", "Com1.jpg", "lpt9"]
      const images = names.map((filename, i) => ({ filename, data: Uint8Array.from([i, i, i]), mimeType: "image/png" }))
      const result: ParseResult = { success: true, fileType: "docx", markdown: "", blocks: [], images }
      const dir = await externalizeImages(result, root, 1)
      const refs = (result as unknown as { images: { dataRef: { path: string; byteLength: number } }[] }).images.map(i => i.dataRef.path)
      assert.equal(new Set(refs.map(key)).size, names.length, `겹치는 이름: ${JSON.stringify(refs)}`)
      for (const r of refs) assert.doesNotMatch(r, /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i, r)
      // 쓴 파일마다 제 바이트
      refs.forEach((r, i) => assert.deepEqual([...readFileSync(join(dir!, r))], [i, i, i], r))
      assert.equal(readdirSync(dir!).length, names.length)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
