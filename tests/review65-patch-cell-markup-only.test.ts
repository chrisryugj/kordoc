/**
 * 65차 리뷰: 표 칸의 강조·첨자 표지만 바꾼 편집("30m2" → "30m<sup>2</sup>")을 적용도 건너뜀도 없이 버리던 것. 본문 문단의 같은 편집은
 * "텍스트 외 변경"으로 알린다. HWP 의 GFM 표는 글과 함께 바꾼 강조를 못 맞춘 것도 알리지 않았다(HWPX 는 부분 적용으로 알린다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { HwpxSession, hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx } from "../src/index.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const SRC = "본문\n\n| 가 | 나 | 다 |\n| --- | --- | --- |\n| 30m2 이하 | 첫 줄<br>둘째 줄 |  |\n| 라 | **가 제목** 글<br>나 글 | 마 |\n\n<table><tr><td colspan=\"2\">병합</td></tr><tr><td>면적 이하</td><td>40m2</td></tr></table>\n"

const hwpx = new Uint8Array(await markdownToHwpx(SRC))
for (const [name, doc, patch] of [["HWPX", hwpx, patchHwpx], ["HWP", await hwpxToHwp(hwpx), patchHwp]] as const) {
  const keepMd = async (b: Uint8Array): Promise<string> => {
    const r = await parse(ab(b), { layoutTables: "keep" })
    assert.ok(r.success)
    return r.success ? r.markdown : ""
  }
  const run = async (from: string, to: string) => {
    const md = await keepMd(doc)
    assert.ok(md.includes(from), md)
    const r = await patch(doc, md.replace(from, () => to))
    assert.ok(r.success, r.error)
    return { r, md, out: await keepMd(r.data!) }
  }
  for (const [from, to] of [["30m2 이하", "30m<sup>2</sup> 이하"], ["첫 줄<br>둘째 줄", "첫 **줄**<br>둘째 줄"], ["면적 이하", "**면적** 이하"], ["40m2", "40m<sup>2</sup>"]]) {
    test(`${name}: 표지만 바꾼 칸 편집은 건너뜀으로 알린다 (${from} → ${to})`, async () => {
      const { r, md, out } = await run(from, to)
      assert.equal(r.applied, 0)
      assert.equal(r.skipped.length, 1, JSON.stringify(r.skipped))
      assert.match(r.skipped[0].reason, /텍스트 외 변경/)
      assert.ok(!r.skipped[0].partial)
      assert.equal(out, md)
    })
  }
  for (const [from, to, got] of [["30m2 이하", "31m2 **이하**", "31m2 이하"], ["첫 줄<br>둘째 줄", "첫 **줄**<br>둘째 행", "첫 줄<br>둘째 행"]]) {
    test(`${name}: 글과 함께 바꾼 강조를 못 맞추면 부분 적용으로 알린다 (${from} → ${to})`, async () => {
      const { r, md, out } = await run(from, to)
      assert.equal(r.applied, 1)
      assert.ok(r.skipped.length === 1 && r.skipped[0].partial && /강조/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
      assert.equal(out, md.replace(from, got))
    })
  }
  // 줄 수가 함께 바뀐 편집은 줄 단위 경로로 간다
  for (const [to, got] of [["**가 제목** 글<br>나 **글**<br>새 줄", "**가 제목** 글<br>나 글<br>새 줄"], ["가 제목 글<br>나 글<br>새 줄", "**가 제목** 글<br>나 글<br>새 줄"]]) {
    test(`${name}: 줄을 더하면서 남은 줄의 강조를 바꾸면 부분 적용으로 알린다 (${to})`, async () => {
      const { r, md, out } = await run("**가 제목** 글<br>나 글", to)
      assert.equal(r.applied, 1)
      assert.ok(r.skipped.length === 1 && r.skipped[0].partial && /강조/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
      assert.equal(out, md.replace("**가 제목** 글<br>나 글", got))
    })
  }
  test(`${name}: 줄을 더하거나 빼면서 굵은 줄의 글을 고친 편집은 그대로 들어가고 알리지 않는다`, async () => {
    for (const to of ["**다 제목** 글<br>나 글<br>새 줄", "**가 제목** 글<br>나 글<br>새 줄", "**다 제목** 글"]) {
      const { r, md, out } = await run("**가 제목** 글<br>나 글", to)
      assert.equal(out, md.replace("**가 제목** 글<br>나 글", to))
      assert.deepEqual(r.skipped, [], to)
    }
  })
  test(`${name}: 글만 고친 칸·빈칸 채우기·표기만 다른 칸은 알리지 않는다`, async () => {
    for (const [from, to] of [["30m2 이하", "31m2 이하"], ["첫 줄<br>둘째 줄", "첫 줄<br>둘째 행"], ["둘째 줄 |  |", "둘째 줄 | 새 글 |"], ["40m2", "41m2"], ["첫 줄<br>둘째 줄", "첫 줄<br/>둘째 줄"]]) {
      const { r, out, md } = await run(from, to)
      assert.deepEqual(r.skipped, [], `${from} → ${to}`)
      assert.equal(out, md.replace(from, to.replace("<br/>", "<br>")))
    }
  })
}

test("HwpxSession: 첨자 표지만 바꾼 칸·문단 편집은 건너뜀으로 알리고, 표지 없는 같은 평문은 무변경", async () => {
  const s = await HwpxSession.open(new Uint8Array(await markdownToHwpx("넓이 10m2 이하\n\n| 가 | 나 |\n| --- | --- |\n| 30m2 | 40m<sup>2</sup> |\n")))
  const bi = s.blocks.findIndex(b => b.type === "table"), pi = s.blocks.findIndex(b => b.text === "넓이 10m2 이하")
  const r = await s.patchBlocks([
    { blockIndex: pi, newText: "넓이 10m<sup>2</sup> 이하" },
    { blockIndex: bi, cells: [{ row: 1, col: 0, text: "30m<sup>2</sup>" }, { row: 1, col: 1, text: "40m<sub>2</sub>" }] },
  ])
  assert.equal(r.applied, 0)
  assert.equal(r.skipped.length, 3, JSON.stringify(r.skipped))
  const same = await s.patchBlocks([{ blockIndex: pi, newText: "넓이 10m2 이하" }, { blockIndex: bi, cells: [{ row: 1, col: 1, text: "40m2" }] }])
  assert.deepEqual([same.applied, same.skipped], [0, []])
})
