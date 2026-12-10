/**
 * 55차 리뷰: render_document(png·jpeg, output_path 없음)가 응답에 8쪽만 담으면서 고른 쪽을 모두 래스터했다
 * (144쪽 문서 pages "1-200": PNG 145장·11.2초, 응답 8장). 파일로 저장하지 않으면 고른 쪽 가운데 앞 8쪽만 렌더한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createRequire } from "node:module"
import { markdownToHwpx } from "../src/index.js"
import { firstPages } from "../src/page-range.js"
import { call, withRoot } from "./review46-mcp.js"

// sharp 인코딩 횟수: 렌더가 PNG 를 몇 장 만들었나
const sharp = createRequire(import.meta.url)("sharp")
const proto = Object.getPrototypeOf(sharp(Buffer.alloc(4), { raw: { width: 1, height: 1, channels: 4 } }))
const png = proto.png
let encodes = 0
proto.png = function (...a: unknown[]) { encodes++; return png.apply(this, a) }

test("firstPages: 쪽 지정에서 작은 번호부터 n 쪽, 큰 범위를 펼치지 않는다", () => {
  assert.deepEqual(firstPages("1-200", 8), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(firstPages("9,3, 5-6 ,0", 8), [3, 5, 6, 9])
  // 59차: 읽지 못한 조각("abc")은 말없이 버리지 않고 거절한다
  assert.throws(() => firstPages("9,3,abc", 8), /"abc" 를 읽지 못했습니다/)
  assert.deepEqual(firstPages("7-9,1-1000000000", 4), [1, 2, 3, 4])
  assert.deepEqual(firstPages([2.4, 0, 11], 8), [2, 11])
})

test("render_document: output_path 없는 PNG 는 응답에 담을 앞 8쪽만 래스터하고 나머지가 있음을 알린다", async () => {
  await withRoot(async root => {
    const para = "본문 문장입니다. 이 문장은 쪽을 채우려고 여러 번 되풀이합니다. ".repeat(6)
    const src = join(root, "긴문서.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx(Array.from({ length: 140 }, (_, i) => `${i + 1}. ${para}`).join("\n\n"))))
    encodes = 0
    const r = await call("render_document", { file_path: src, format: "png", pages: "1-200", max_width_px: 400 })
    assert.ok(!r.isError, r.text)
    const images = r.content.filter((c: { type: string }) => c.type === "image").length
    assert.equal(images, 8)
    assert.ok(encodes <= images, `PNG ${encodes}장을 만들고 ${images}장을 담았다`)
    assert.match(r.text, /문서 (\d+)페이지/)
    assert.ok(Number(/문서 (\d+)페이지/.exec(r.text)![1]) > 8, r.text)
    assert.match(r.text, /앞 8쪽만 응답에 담았습니다/)
  })
})

test("render_document: 고른 쪽이 8쪽 이하면 그 쪽을 그대로, 알림 없이", async () => {
  await withRoot(async root => {
    const para = "본문 문장입니다. 이 문장은 쪽을 채우려고 여러 번 되풀이합니다. ".repeat(6)
    const src = join(root, "긴문서.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx(Array.from({ length: 140 }, (_, i) => `${i + 1}. ${para}`).join("\n\n"))))
    const r = await call("render_document", { file_path: src, format: "png", pages: "2,4", max_width_px: 400 })
    assert.ok(!r.isError, r.text)
    assert.equal(r.content.filter((c: { type: string }) => c.type === "image").length, 2)
    assert.doesNotMatch(r.text, /앞 8쪽만/)
  })
})
