/**
 * 60차 리뷰: CLI `compare --json` 이 결과를 JSON.stringify(result, null, 2) 로 그대로 써서 블록 imageData.data(Uint8Array)가
 * 바이트마다 "0": 137 꼴 키로 펼쳐졌다(바이트당 약 20자). 같은 그림을 가리키는 블록마다, before·after 둘 다.
 * 실측: 생성 HWPX 6KB(256KB 그림 × 블록 20개) → stdout 2억 5,772만 바이트·RSS 2.3GB,
 *       코퍼스 소식지 서식 2MB → 198MB, 10MB 편람은 RSS 2.8GB 뒤 실패.
 * 고친 뒤: 블록 그림 바이트는 싣지 않는다(mimeType·filename 은 남는다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { markdownToHwpx } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64")

test("CLI compare --json: 블록 그림 바이트를 싣지 않는다(64KB 그림 문서의 결과가 64KB 안)", async () => {
  const img = Buffer.concat([RED, Buffer.alloc(64 * 1024 - RED.length, 7)])
  const hwpx = Buffer.from(await markdownToHwpx("앞 문단\n\n![그림](a.png)\n\n뒤 문단", { images: { "a.png": img } }))
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-cmp-"))
  try {
    const f = join(dir, "a.hwpx")
    writeFileSync(f, hwpx)
    const r = spawnSync(process.execPath, ["--import", "tsx", CLI, "compare", "--json", f, f], { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024, timeout: 120000 })
    assert.equal(r.status, 0, r.stderr)
    const j = JSON.parse(r.stdout)
    const withImg = j.diffs.find((d: { before?: { imageData?: unknown } }) => d.before?.imageData)
    assert.ok(withImg, "그림 블록이 있어야(시험 전제)")
    // 큰 값을 assert 의 actual 로 넘기지 않는다(실패 때 바이트 키 6만 개 객체의 차이 글을 만들며 메모리가 수 GB 로 는다)
    for (const side of [withImg.before, withImg.after]) {
      assert.equal(typeof side.imageData.data, "undefined")
      assert.match(side.imageData.mimeType, /^image\//)
    }
    assert.equal(j.stats.unchanged, j.diffs.length)
    assert.ok(r.stdout.length < 64 * 1024, `compare --json 출력 ${r.stdout.length}자`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
