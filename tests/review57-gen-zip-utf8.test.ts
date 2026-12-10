/**
 * 57차 리뷰 M2: JSZip 에 문자열을 넘기면 16KB 조각마다 따로 UTF-8 로 바꿔 조각 경계에 걸린 대리 쌍(이모지·확장 B 한자)이 U+FFFD 로 깨졌다.
 * 생성·HWP→HWPX 변환·견본 생성이 XML 을 바이트로 넘기는지 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, hwpToHwpx, parse } from "../src/index.js"
import { packHwp5, para, utf16 } from "./review52-h2x.js"

const count = (s: string, ch: string) => s.split(ch).length - 1

async function fffdIn(buf: ArrayBuffer | Uint8Array, name: string): Promise<number> {
  const raw = await (await JSZip.loadAsync(buf)).file(name)!.async("uint8array")
  let n = 0
  for (let i = 0; i + 2 < raw.length; i++) if (raw[i] === 0xef && raw[i + 1] === 0xbf && raw[i + 2] === 0xbd) n++
  return n
}

test("생성: 이모지 2만 개 문단이 섹션 XML 에서 U+FFFD 로 깨지지 않는다", async () => {
  const buf = await markdownToHwpx("😀".repeat(20_000))
  // 고치기 전: 조각 경계에 걸린 대리 쌍 4곳이 EF BF BD
  assert.equal(await fffdIn(buf, "Contents/section0.xml"), 0)
  const r = await parse(buf)
  assert.ok(r.success)
  if (r.success) assert.equal(count(r.markdown, "😀"), 20_000)
})

test("생성(공문서): 확장 B 한자 문단도 그대로다", async () => {
  // 조각 경계가 대리 쌍 사이에 오도록 앞 글자 수를 바꿔 가며 본다
  let fffd = 0
  for (const head of ["", "가"]) fffd += await fffdIn(await markdownToHwpx("# 제목\n\n□ " + head + "𠀀".repeat(12_000), { gongmun: { preset: "report" } }), "Contents/section0.xml")
  assert.equal(fffd, 0)
})

test("견본 생성: 이모지 문단이 견본 짐 싸기(template-zip)에서도 그대로다", async () => {
  const tpl = new Uint8Array(await markdownToHwpx("# 제목\n\n본문", { gongmun: { preset: "report" } }))
  let fffd = 0
  for (const head of ["", "가"]) fffd += await fffdIn(await markdownToHwpx("본문 " + head + "😀".repeat(20_000), { template: tpl }), "Contents/section0.xml")
  assert.equal(fffd, 0)
})

test("HWP→HWPX: 확장 B 한자 2만 자 문단(앞 글자 하나)이 변환 뒤에도 그대로다", async () => {
  const hwp = packHwp5([para(utf16("가" + "𠀀".repeat(20_000)))], { compressed: true })
  const out = await hwpToHwpx(new Uint8Array(hwp))
  const data = out instanceof Uint8Array ? out : (out as { data: Uint8Array }).data
  assert.equal(await fffdIn(data, "Contents/section0.xml"), 0)
  const r = await parse(data)
  assert.ok(r.success)
  // 고치기 전: 19,998 / 20,000
  if (r.success) assert.equal(count(r.markdown, "𠀀"), 20_000)
})
