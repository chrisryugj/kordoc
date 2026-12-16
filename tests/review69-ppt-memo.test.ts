/** 69회차 .ppt 슬라이드 메모 검토: 겹친 슬라이드가 큰 메모 꼬리표 하나를 함께 가리키는 파일 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { box, rec, utf16, overlapped } from "./review65-ppt-build.js"
import { budget } from "./time-budget.js"

/** 슬라이드 꼬리표 "___PPT10" 안의 메모들 */
const pp10Tags = (records: Buffer[]) => box(0x1388, [box(0x138a, [rec(0x0fba, utf16("___PPT10")), rec(0x138b, Buffer.concat(records))])])
const comment = (s: string) => box(0x2ee0, [rec(0x0fba, utf16(s), 0, 1), rec(0x2ee1, Buffer.alloc(28))])

describe("PPT 메모 상한", () => {
  it("겹친 슬라이드 2,000장이 공백뿐인 큰 메모 하나를 함께 가리켜도 메모 글을 장마다 다시 풀지 않는다", async () => {
    const t0 = performance.now()
    const r = await parse(overlapped(2000, pp10Tags([comment(" ".repeat(1_000_000)), comment("메모")])))
    const ms = performance.now() - t0
    assert.ok(r.success, r.success ? "" : r.error)
    // 앞 장들에서 메모 글 예산(1,600만 자)을 다 쓰면 뒤 장 메모는 읽지 않고 경고한다
    const n = r.memos?.length ?? 0
    assert.ok(n >= 1 && n < 2000, String(n))
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("메모 글")), JSON.stringify(r.warnings?.slice(-2)))
    assert.ok(ms < budget(2_000), `${Math.round(ms)}ms`)
  })
})
