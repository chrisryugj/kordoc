/**
 * 59차 리뷰: MCP convert_to_hwpx 가 일부만 옮긴 변환(convertToHwpx 의 partial: 읽지 못한 구역 등)을 온전한 변환처럼
 * "서식 그대로 HWPX 로 변환했습니다" 로 보고했다(구역 경고 줄만 따로 있었다). 결과에 일부를 옮기지 못했다는 경고를 싣는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { markdownToHwpx, hwpxToHwp } from "../src/index.js"
import { brokenSecondSectionDoc } from "./review52-h2x.js"
import { call, withRoot } from "./review46-mcp.js"

test("convert_to_hwpx: partial 변환은 일부를 옮기지 못했다고 알린다", async () => {
  await withRoot(async root => {
    const src = join(root, "broken.hwp")
    writeFileSync(src, brokenSecondSectionDoc())
    const r = await call("convert_to_hwpx", { file_path: src, output_path: join(root, "o.hwpx") })
    assert.ok(!r.isError, r.text)
    // 고치기 전: 변환 줄과 "섹션 2 파싱 실패" 경고만, 일부만 옮겼다는 줄은 없었다
    assert.match(r.text, /원본 내용 일부를 옮기지 못했습니다/)
    assert.match(r.text, /섹션 2 파싱 실패/)
  })
})

test("convert_to_hwpx: 온전한 변환에는 그 경고가 없다", async () => {
  let hwp: Uint8Array
  try { hwp = await hwpxToHwp(await markdownToHwpx("# 제목\n\n본문")) } catch { return } // @rhwp/core 없으면 건너뜀
  await withRoot(async root => {
    const src = join(root, "ok.hwp")
    writeFileSync(src, hwp)
    const r = await call("convert_to_hwpx", { file_path: src, output_path: join(root, "o.hwpx") })
    assert.ok(!r.isError, r.text)
    assert.doesNotMatch(r.text, /일부를 옮기지 못했습니다/)
  })
})
