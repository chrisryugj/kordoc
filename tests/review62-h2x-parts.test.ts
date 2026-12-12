/**
 * 62차 리뷰: HWP → HWPX 변환과 렌더 어댑터의 복사·재압축.
 * 렌더(layoutDocument)는 변환본 ZIP 을 압축(generateAsync)하고 곧바로 다시 열어(loadAsync) 표 id 만 바꾼 뒤 또 압축했고,
 * renderHwpxPages 가 그 ZIP 을 세 번째로 열었다. 표·그림 수를 세려고 컨테이너도 한 번 더 열었다(96MB HWP: layoutDocument 6.0초, 최고 RSS 1.2GB).
 * 변환은 파트 Map 을 내고 렌더는 묶지 않은 채 받는다. 묶을 때는 이미 눌린 그림을 STORE, 나머지를 node zlib 으로 누른다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import JSZip from "jszip"
import { hwpxToHwp, hwpToHwpx, parse } from "../src/index.js"
import { layoutDocument } from "../src/render/index.js"
import { buildRenderFixture } from "./fixtures/render-fixture.js"

const sha = (b: Uint8Array) => createHash("sha1").update(b).digest("hex")

async function fixtureHwp(): Promise<Uint8Array> {
  return hwpxToHwp(await buildRenderFixture(), { warnings: [] })
}

test("HWP layoutDocument: 변환본 ZIP 을 묶거나 다시 열지 않는다", async () => {
  const hwp = await fixtureHwp()
  const proto = JSZip.prototype as unknown as { generateAsync: (...a: unknown[]) => Promise<unknown> }
  const origGen = proto.generateAsync
  const origLoad = JSZip.loadAsync
  let gens = 0, loads = 0
  proto.generateAsync = function (this: unknown, ...a: unknown[]) { gens++; return origGen.apply(this, a) }
  ;(JSZip as unknown as { loadAsync: unknown }).loadAsync = function (this: unknown, ...a: unknown[]) { loads++; return (origLoad as (...x: unknown[]) => unknown).apply(this, a) }
  let doc
  try {
    doc = await layoutDocument(Buffer.from(hwp))
  } finally {
    proto.generateAsync = origGen
    ;(JSZip as unknown as { loadAsync: unknown }).loadAsync = origLoad
  }
  assert.equal(doc.scene.format, "hwp")
  assert.ok(doc.scene.pages.length >= 1)
  // 표 id 는 어댑터·파서와 같은 t{문서 순번}
  assert.ok(doc.scene.regions.some(r => r.sourceId === "t1"), JSON.stringify(doc.scene.regions.map(r => r.sourceId)))
  assert.equal(gens, 0, `변환본 ZIP 직렬화 ${gens}번`)
  assert.equal(loads, 0, `변환본 ZIP 다시 열기 ${loads}번`)
})

test("hwpToHwpx: 입력을 고치지 않고, ZIP 항목 차례·폴더·압축 방식이 HWPX 꼴이다", async () => {
  const hwp = await fixtureHwp()
  const before = sha(hwp)
  const out = await hwpToHwpx(hwp)
  assert.equal(sha(hwp), before)
  const zip = await JSZip.loadAsync(out)
  const names = Object.keys(zip.files)
  assert.equal(names[0], "mimetype")
  assert.equal(await zip.file("mimetype")!.async("string"), "application/hwp+zip")
  // 폴더 항목은 그 안 첫 파트 앞에 한 번
  assert.ok(names.indexOf("Contents/") >= 0 && names.indexOf("Contents/") < names.indexOf("Contents/header.xml"))
  assert.equal(names.filter(n => n === "Contents/").length, 1)
  const method = (n: string) => (zip.files[n] as unknown as { _data: { compression: { magic: string } } })._data.compression.magic
  assert.equal(method("mimetype"), "\x00\x00")
  assert.equal(method("Contents/section0.xml"), "\x08\x00")
  assert.ok(names.includes("Preview/PrvImage.png"), names.join(","))
  assert.equal(method("Preview/PrvImage.png"), "\x00\x00", "이미 눌린 그림은 STORE")
  const r = await parse(Buffer.from(out))
  assert.ok(r.success && r.markdown.includes("첫째쪽 문단입니다"), r.success ? r.markdown : r.error)
})
