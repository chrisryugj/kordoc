/**
 * 59차 리뷰: MCP place_seal 스키마가 빈 앵커("")를 받고, size_mm·dx_mm·dy_mm 상한이 없어 라이브러리 상한(도장 300mm·이동 ±1000mm)과
 * 어긋났다(스키마가 알리는 범위와 실제로 받는 범위가 달라, 문서를 다 읽은 뒤 라이브러리에서야 거절됐다). 스키마를 라이브러리 값에 맞춘다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { call } from "./review46-mcp.js"
import { MAX_SEAL_MM, MAX_SHIFT_MM } from "../src/form/seal.js"

const base = { file_path: "/x/a.hwpx", image_path: "/x/s.png", output_path: "/x/o.hwpx" }

test("place_seal: 빈 앵커와 라이브러리 상한 밖 크기·이동은 스키마에서 거절", async () => {
  assert.equal(MAX_SEAL_MM, 300)
  assert.equal(MAX_SHIFT_MM, 1000)
  for (const bad of [{ anchor: "" }, { size_mm: 301 }, { dx_mm: 1000.5 }, { dy_mm: -1001 }]) {
    // 고치기 전: 스키마를 지나 문서·그림을 읽은 뒤 라이브러리 오류로 거절됐다
    await assert.rejects(call("place_seal", { ...base, ...bad }), (err: Error) => err.name === "ZodError", JSON.stringify(bad))
  }
})

test("place_seal: 상한 안 값은 스키마를 지난다 (파일이 없어 그다음 단계에서 실패)", async () => {
  for (const ok of [{ anchor: "(인)" }, { size_mm: 300 }, { dx_mm: -1000, dy_mm: 1000 }]) {
    const r = await call("place_seal", { ...base, ...ok })
    assert.equal(r.isError, true)
    assert.doesNotMatch(r.text, /ZodError/)
  }
})
