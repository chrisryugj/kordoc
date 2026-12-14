/**
 * 65차 리뷰(악성 CFB): 디렉터리 항목 여럿이 같은 섹터 사슬을 가리키면 항목마다 바이트를 새로 이어 붙였다. 2MB 그림 하나를 600개가 가리킨
 * 2.1MB HWP 가 parse 에서 RSS 2.6GB. 스트림 크기 합이 파일의 몇 배를 넘으면 엄격 읽기가 던지고, 느슨한 읽기는 읽는 바이트 누계에서 멈춘다.
 * 본문은 읽고 그림은 SKIPPED_IMAGE 로 알린다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, parse, patchHwp } from "../src/index.js"
import { assertCfbLibraryInput, readCfb } from "../src/hwp5/cfb-read.js"
import { parseLenientCfb } from "../src/hwp5/cfb-lenient.js"
import { CFB, pack, para, wstr } from "./review65-hwp5.js"

const MB = 1 << 20
/** BinData 항목 n 개가 BIN0001 의 2MB 사슬을 같이 가리키는 HWP */
function shared(n: number): Buffer {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2 * MB, 7)])
  const name = (i: number): string => `BIN${(i + 1).toString(16).toUpperCase().padStart(4, "0")}.png`
  const hwp = pack([para(["본문 글"])], { extra: Object.fromEntries(Array.from({ length: n }, (_, i) => [`/BinData/${name(i)}`, i ? Buffer.alloc(0) : png])) })
  const entry = (i: number): number => hwp.indexOf(Buffer.concat([wstr(name(i)), Buffer.alloc(2)]))
  for (let i = 1; i < n; i++) hwp.copy(hwp, entry(i) + 116, entry(0) + 116, entry(0) + 124)
  return hwp
}

test("같은 사슬을 가리키는 항목 600개: 엄격 읽기·라이브러리 검사는 거절, 느슨한 읽기는 누계에서 멈춘다", () => {
  const hwp = shared(600)
  assert.ok(hwp.length < 3 * MB)
  assert.throws(() => readCfb(hwp), /같은 섹터를 가리켜/)
  assert.throws(() => assertCfbLibraryInput(hwp), /같은 섹터를 가리켜/)
  const c = parseLenientCfb(hwp)
  let bytes = 0
  assert.throws(() => { for (const e of c.entries()) bytes += c.findStream(e.name)?.length ?? 0 }, /같은 섹터를 가리켜/)
  assert.ok(bytes < 100 * MB, `${bytes}`)
})

test("parse 는 본문을 내고 알린다, 변환도 끝나고 패치는 거절한다", async () => {
  const hwp = shared(600)
  const r = await parse(hwp)
  assert.ok(r.success && r.markdown.includes("본문 글"))
  assert.ok(r.warnings?.some(w => w.code === "SKIPPED_IMAGE" && /읽지 않았습니다/.test(w.message)), JSON.stringify(r.warnings))
  assert.ok((r.images ?? []).reduce((n, i) => n + i.data.length, 0) < 100 * MB)
  assert.ok((await convertToHwpx(hwp)).data.length < 100 * MB)
  assert.equal((await patchHwp(hwp, "x")).success, false)
})

test("항목 둘이 한 사슬을 같이 가리키는 정도는 라이브러리와 같은 바이트로 읽는다", () => {
  const hwp = shared(2)
  const ours = readCfb(hwp), lib = CFB.parse(hwp) as typeof ours
  ours.FileIndex.forEach((e, i) => assert.ok(Buffer.from(e.content ?? []).equals(Buffer.from(lib.FileIndex[i].content ?? [])), e.name))
})
