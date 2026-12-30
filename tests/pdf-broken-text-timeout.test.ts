/** 응답이 없거나 늦은 OCR 함수: 깨진 글자를 채우다 문서 전체가 멎지 않는다. 쪽 제한 시간을 1초로 줄여 돈다 */
import "data:text/javascript,process.env.KORDOC_OCR_PAGE_TIMEOUT_SEC='1'"
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { OcrProvider } from "../src/types.js"
import { BODY, digits, LOST, pdf } from "./helpers/broken-text-pdf.js"

/** 깨진 줄(y 660 부터)과 겹치지 않는 다섯 줄 */
const long = [...BODY, ...BODY.slice(1)]
const strokes = (n: number) => Array.from({ length: n }, (_, k) => `72 ${661 - k * 20} m 144 ${667 - k * 20} l S`).join(" ")

async function told(file: Uint8Array, ocr: OcrProvider) {
  const r = await parse(file, { ocr })
  assert.ok(r.success)
  return r.warnings?.some(w => /설치/.test(w.message)) ? undefined : r.warnings!.filter(w => w.page && w.code !== "HIDDEN_TEXT_FILTERED")
}

it("응답이 없으면 한 쪽만 기다린다. 앞에 OCR 없이 공백으로 정한 줄이 있어도 같다", async t => {
  let calls = 0
  const w = await told(pdf(["till ill", "Whisky 700ml"], { ...digits, " ": LOST }, 280, long, "72 661 m 80 667 l S 72 641 m 144 647 l S", "", { pages: 6 }), () => { calls++; return new Promise<string>(() => {}) })
  if (!w) return t.skip("sharp·pdfium 미설치")
  assert.equal(calls, 1)
  assert.ok(w.some(x => x.code === "OCR_FALLBACK" && x.page === 1 && x.message.includes("타임아웃")), JSON.stringify(w))
})

it("제한 시간을 넘긴 호출이 늦게 실패해도 다음 쪽의 실패로 세지 않는다", async t => {
  const lines = ["Alpha 7 oz", "Bravo 7 oz", "Gamma 7 oz", "Delta 7 oz"], wait = (ms: number) => new Promise(done => setTimeout(done, ms))
  let calls = 0
  const w = await told(pdf(lines, { "7": LOST }, 500, long, strokes(4), "", { pages: 3 }), async () => {
    const k = calls++
    if (k === 1 || k === 2) throw new Error("HTTP 429")
    if (k === 3) { await wait(1100); throw new Error("ECONNRESET") }
    if (k > 3) await wait(k === 4 ? 200 : 20) // 앞 쪽의 호출은 다음 쪽 첫 줄을 읽는 동안 실패한다
    return lines[k % 4]!
  })
  if (!w) return t.skip("sharp·pdfium 미설치")
  assert.equal(calls, 12)
  assert.deepEqual(w.filter(x => x.code === "OCR_FALLBACK").map(x => x.page), [1], JSON.stringify(w))
})
