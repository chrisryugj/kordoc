/**
 * 65차 리뷰: 3수준부터 다른 번호 정의를 쓰다가 2수준으로 돌아오면, HWP 파서는 앞 번호의 위 수준을 이어받아 "나." 인데(한컴 PDF 와 같다) HWPX
 * 파서와 렌더는 정의마다 따로 세어 "가." 였다. 수준 경로 형식 ^n(1.1.1)·^N(1.1.1.)은 세 경로 모두 풀지 않았다(한글 문서 파일 형식 5.0).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, parse, renderDocument } from "../src/index.js"
import { docInfo, pack, para, type Numbering, type Shape } from "./review65-hwp5.js"

/** [글, 문단 모양] 들로 문서를 짜 HWP 파서·HWPX 파서(변환본)·렌더의 줄을 낸다 */
async function three(paras: Array<[string, number]>, shapes: Shape[], numberings: Numbering[]): Promise<{ hwp: string[]; hwpx: string[]; svg: string[] }> {
  const buf = pack([Buffer.concat(paras.map(([t, shape]) => para([t], { shape })))], { info: docInfo({ shapes, numberings }) })
  const lines = (r: Awaited<ReturnType<typeof parse>>): string[] => { assert.ok(r.success); return r.markdown.split("\n").filter(Boolean).map(l => l.replace(/\\/g, "")) }
  const out = JSON.stringify(await renderDocument(buf, { format: "svg" }), (_k, v) => v instanceof Uint8Array ? Buffer.from(v).toString("utf8") : v)
  const svg = [...out.matchAll(/<text[^>]*>(.*?)<\/text>/g)].map(m => m[1].replace(/<[^>]+>/g, "").trim()).filter(Boolean)
  return { hwp: lines(await parse(buf)), hwpx: lines(await parse(Buffer.from((await convertToHwpx(buf)).data))), svg }
}

test("번호 정의가 수준 사이에서 바뀌어도 위 수준을 이어 센다", async () => {
  // 정의 1: "1." · "가.", 정의 2: "가." · "1)"(3수준). 뒤의 "나."·"다." 는 정의 2 의 2수준
  const numberings: Numbering[] = [{ formats: ["^1.", "^2."], codes: [0, 8] }, { formats: ["^1.", "^2.", "^3)"], codes: [0, 8, 0] }]
  const shapes: Shape[] = [{}, { head: 2, level: 0, num: 1 }, { head: 2, level: 1, num: 1 }, { head: 2, level: 2, num: 2 }, { head: 2, level: 1, num: 2 }]
  const r = await three([["보안", 1], ["개요", 2], ["지침", 3], ["준수", 3], ["인력", 4], ["기타", 4]], shapes, numberings)
  const want = ["1. 보안", "가. 개요", "1) 지침", "2) 준수", "나. 인력", "다. 기타"]
  assert.deepEqual(r.hwp, want)
  assert.deepEqual(r.hwpx, want)
  assert.deepEqual(r.svg.filter(t => /^(?:[0-9가-하][.)])$/.test(t)), ["1.", "가.", "1)", "2)", "나.", "다."])
})

test("이어받는 것은 세기다: 새 정의의 시작 번호를 더한다, 먼저 쓴 정의로 돌아가면 제 번호를 잇는다", async () => {
  const numberings: Numbering[] = [{ formats: ["^1."] }, { formats: ["^1.", "^1-^2"], starts: [5, 1] }]
  const shapes: Shape[] = [{}, { head: 2, level: 0, num: 1 }, { head: 2, level: 1, num: 2 }]
  const r = await three([["가", 1], ["나", 1], ["다", 2], ["라", 1], ["마", 2]], shapes, numberings)
  const want = ["1. 가", "2. 나", "6-1 다", "3. 라", "6-2 마"]
  assert.deepEqual(r.hwp, want)
  assert.deepEqual(r.hwpx, want)
})

test("수준 경로 ^n·^N", async () => {
  const shapes: Shape[] = [{}, { head: 2, level: 0, num: 1 }, { head: 2, level: 1, num: 1 }, { head: 2, level: 2, num: 1 }]
  for (const [code, tail] of [["^n", ""], ["^N", "."]]) {
    const r = await three([["사업", 1], ["배경", 2], ["경위", 2], ["세부", 3], ["계획", 1]], shapes, [{ formats: [code, code, code] }])
    const want = [`1${tail}`, `1.1${tail}`, `1.2${tail}`, `1.2.1${tail}`, `2${tail}`]
    assert.deepEqual(r.hwp.map(l => l.split(" ")[0]), want)
    assert.deepEqual(r.hwpx.map(l => l.split(" ")[0]), want)
    assert.deepEqual(r.svg.filter(t => /^[\d.]+$/.test(t)), want)
  }
})
