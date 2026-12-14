// 65차: render_document 기본 호출(png, pages 없음)이 여러 쪽 HWPX 를 세로로 쌓은 뒤 높이 8,000px 에 맞춰 줄여, 25쪽이면 쪽 폭 220px·74쪽이면
// 74px 인 읽을 수 없는 그림 한 장을 알리지 않고 냈다. HWP 는 같은 호출에서 앞 8쪽을 쪽마다 한 장씩 준다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { call, withRoot, type ToolResult } from "./review46-mcp.js"

/** PNG 머리의 폭·높이 */
const sizes = (r: ToolResult) => r.content.filter(c => c.type === "image").map(c => {
  const b = Buffer.from(c.data, "base64")
  return [b.readUInt32BE(16), b.readUInt32BE(20)]
})
const doc = async (pages: number) => Buffer.from(await markdownToHwpx(Array.from({ length: pages * 41 }, (_, i) => `문단 ${i} 가나다라마바사아자차카타파하 가나다라마바사아자차카타파하 가나다라마바사`).join("\n\n")))

test("render_document: 쌓으면 글자를 볼 수 없게 줄어드는 HWPX 는 앞 8쪽을 쪽마다 한 장씩 내고 알린다", { timeout: 120_000 }, async () => {
  await withRoot(async root => {
    const f = join(root, "긴문서.hwpx")
    await writeFile(f, await doc(12))
    const r = await call("render_document", { file_path: f })
    assert.ok(!r.isError, r.text)
    const got = sizes(r)
    assert.equal(got.length, 8)
    for (const [w] of got) assert.ok(w >= 1_000, `쪽 폭 ${w}px`)
    assert.match(r.text, /쪽마다 한 장씩/)
    assert.match(r.text, /앞 8쪽만 응답에 담았습니다/)

    // 폭을 정해 줘도 높이 상한 때문에 그보다 더 줄지 않는다
    const narrow = sizes(await call("render_document", { file_path: f, max_width_px: 500 }))
    assert.equal(narrow.length, 8)
    for (const [w] of narrow) assert.ok(Math.abs(w - 500) <= 2, `쪽 폭 ${w}px`)

    // 파일로 저장하면 HWP 처럼 쪽마다 한 파일(응답은 8장)
    const saved = await call("render_document", { file_path: f, output_path: join(root, "out", "r.png"), max_width_px: 800 })
    assert.ok(!saved.isError, saved.text)
    const total = Number(/문서 (\d+)페이지/.exec(saved.text)![1])
    assert.ok(total > 8)
    assert.deepEqual((await readdir(join(root, "out"))).sort(), Array.from({ length: total }, (_, i) => `r_page_${String(i + 1).padStart(3, "0")}.png`))
    assert.equal(sizes(saved).length, 8)
  })
})

test("render_document: 쌓아도 글자가 보이는 짧은 HWPX 는 종전처럼 한 장", { timeout: 60_000 }, async () => {
  await withRoot(async root => {
    const f = join(root, "짧은문서.hwpx")
    await writeFile(f, await doc(3))
    const r = await call("render_document", { file_path: f })
    assert.ok(!r.isError, r.text)
    const got = sizes(r)
    assert.equal(got.length, 1)
    assert.ok(got[0][0] >= 700 && got[0][1] > got[0][0] * 2, String(got[0]))
    assert.doesNotMatch(r.text, /쪽마다 한 장씩/)
    // svg 는 벡터라 길어도 한 파일에 쌓는다
    await writeFile(f, await doc(12))
    const svg = await call("render_document", { file_path: f, format: "svg", output_path: join(root, "a.svg") })
    assert.ok(!svg.isError, svg.text)
    assert.deepEqual((await readdir(root)).filter(n => n.endsWith(".svg")), ["a.svg"])
  })
})
