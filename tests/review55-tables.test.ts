/**
 * 55차 리뷰: extractTables 의 렌더 영역 짝짓기.
 *  - 같은 hp:tbl id 를 여러 표가 쓰는 HWPX(코퍼스 rhwp issue2019, id 모두 "0")에서 모든 표가 첫 영역의 쪽·자리·조각을 받았고,
 *    MCP extract_tables 는 조각 파일 "0_page_NNN.png" 를 덮어썼다. 같은 id 안에서는 나온 차례로 짝짓는다.
 *  - 형식을 머리 바이트로 보아 XLS 를 HWP 로 렌더하려다 "렌더 실패 … FileHeader 스트림 없음" 경고를 냈다. 파서가 정한 형식으로 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile, writeFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import JSZip from "jszip"
import { markdownToHwpx, extractTables } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const MD = [
  "# 표 여럿",
  "| 가 | 나 |\n|---|---|\n| 1 | 2 |",
  "본문 문장입니다.",
  "| 항목 | 값 | 비고 |\n|---|---|---|\n| ㄱ | 10 | 없음 |\n| ㄴ | 20 | 없음 |\n| ㄷ | 30 | 없음 |\n| ㄹ | 40 | 없음 |",
  "다른 문장입니다.",
  "| 하나 |\n|---|\n| 셋 |",
].join("\n\n")

/** 표 id 를 모두 "0" 으로 바꾼 HWPX */
async function sameIds(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx(MD)))
  for (const name of Object.keys(zip.files).filter(n => /^Contents\/section\d+\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name)!.async("string")).replace(/(<hp:tbl\b[^>]*?\sid=")[^"]*"/g, "$10\""))
  }
  return zip.generateAsync({ type: "nodebuffer" })
}

test("extractTables: id 가 겹치는 표들이 표마다 제 영역·조각을 받는다", async () => {
  const ts = await extractTables(await sameIds(), { policy: "all" })
  assert.equal(ts.length, 3)
  assert.deepEqual(ts.map(t => t.id), ["0", "0", "0"])
  const boxes = ts.map(t => JSON.stringify(t.regions[0]))
  assert.equal(new Set(boxes).size, 3, boxes.join(" / "))
  // 나온 차례: 둘째 표(5행)가 가장 높고, 영역은 문서 아래로 내려간다
  const h = ts.map(t => t.regions[0].height)
  assert.ok(h[1] > h[0] && h[1] > h[2], h.join(","))
  assert.ok(ts[0].regions[0].y < ts[1].regions[0].y && ts[1].regions[0].y < ts[2].regions[0].y)
  for (const t of ts) {
    assert.equal(t.crops.length, 1)
    assert.deepEqual(t.warnings, [])
  }
  assert.equal(new Set(ts.map(t => t.crops[0].data.toString("base64"))).size, 3)
})

test("extract_tables(MCP): id 가 겹쳐도 조각 파일을 덮어쓰지 않는다", async () => {
  await withRoot(async root => {
    const src = join(root, "같은id.hwpx")
    await writeFile(src, await sameIds())
    const r = await call("extract_tables", { file_path: src, output_dir: join(root, "표"), visual: "all" })
    assert.ok(!r.isError, r.text.slice(0, 200))
    const pngs = (await readdir(join(root, "표"))).filter(n => n.endsWith(".png"))
    assert.equal(pngs.length, 3, pngs.join(", "))
    const report = JSON.parse(await readFile(join(root, "표", "tables.json"), "utf-8"))
    assert.deepEqual(report.flatMap((t: { crops: { file: string }[] }) => t.crops.map(c => c.file)).sort(), pngs.sort())
  })
})

test("extractTables: XLS 는 렌더를 시도하지 않고 렌더 미지원으로 알린다", async () => {
  const ts = await extractTables(await readFile(join(import.meta.dirname, "fixtures", "xls", "budget.xls")), { policy: "none" })
  assert.ok(ts.length > 0)
  const ws = [...new Set(ts.flatMap(t => t.warnings))]
  assert.deepEqual(ws, ["xls 은 렌더 미지원 — region·crop 없음"])
})
