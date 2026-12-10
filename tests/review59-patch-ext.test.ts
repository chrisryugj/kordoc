/**
 * 59차 리뷰: MCP patch_document 가 입력 형식과 다른 확장자로 써도(HWPX 결과를 .hwp 로, HWP 결과를 .hwpx 로) 그대로 저장했다.
 * 결과는 원본 형식이라 확장자가 내용과 어긋나 한글이 못 연다. 입력 형식과 같은 확장자만 받는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { markdownToHwpx, hwpxToHwp, detectFormat } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const MD = "# 제목\n\n본문 문장입니다."
const formatOf = (path: string) => { const b = readFileSync(path); return detectFormat(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) }
const EDITED = "# 제목\n\n고친 문장입니다."

test("patch_document: HWPX 원본을 .hwp 로 저장하려 하면 오류, .hwpx 는 그대로", async () => {
  await withRoot(async root => {
    const src = join(root, "a.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx(MD)))
    const bad = await call("patch_document", { file_path: src, edited_markdown: EDITED, output_path: join(root, "b.hwp") })
    // 고치기 전: HWPX 내용이 b.hwp 로 저장됐다
    assert.equal(bad.isError, true, bad.text)
    assert.match(bad.text, /확장자\(\.hwp\)가 원본 형식\(HWPX\)과 다릅니다.*\.hwpx 로 저장/)
    assert.equal(existsSync(join(root, "b.hwp")), false)
    const ok = await call("patch_document", { file_path: src, edited_markdown: EDITED, output_path: join(root, "b.HWPX") })
    assert.ok(!ok.isError, ok.text)
    assert.equal(formatOf(join(root, "b.HWPX")), "hwpx")
  })
})

test("patch_document: HWP 원본을 .hwpx 로 저장하려 하면 오류", async () => {
  let hwp: Uint8Array
  try { hwp = await hwpxToHwp(await markdownToHwpx(MD)) } catch { return } // @rhwp/core 없으면 건너뜀
  await withRoot(async root => {
    const src = join(root, "a.hwp")
    writeFileSync(src, hwp)
    const bad = await call("patch_document", { file_path: src, edited_markdown: EDITED, output_path: join(root, "b.hwpx") })
    // 고치기 전: HWP 내용이 b.hwpx 로 저장됐다
    assert.equal(bad.isError, true, bad.text)
    assert.match(bad.text, /원본 형식\(HWP\)과 다릅니다.*\.hwp 로 저장/)
    assert.equal(existsSync(join(root, "b.hwpx")), false)
    const ok = await call("patch_document", { file_path: src, edited_markdown: EDITED, output_path: join(root, "b.hwp") })
    assert.ok(!ok.isError, ok.text)
    assert.equal(formatOf(join(root, "b.hwp")), "hwp")
  })
})
