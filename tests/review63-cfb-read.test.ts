/**
 * 63차: HWP 컨테이너 읽기가 cfb 라이브러리 parse 로 섹터 사슬마다 바이트를 이어 붙여 컨테이너 전체를 한 번 복사했다(96MB HWP 에 약 96MB).
 * readCfb 는 같은 FileIndex·FullPaths 를 만들고 항목 바이트는 읽을 때, 섹터가 이어진 스트림은 입력의 보기로 준다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readCfb } from "../src/hwp5/cfb-read.js"
import { parse } from "../src/index.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")

/** 큰 스트림(FAT)·작은 스트림(mini) 이 든 컨테이너 */
function container(): Buffer {
  const cfb = CFB.utils.cfb_new()
  const big = Buffer.alloc(9000)
  for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 0xff
  CFB.utils.cfb_add(cfb, "/BodyText/Section0", big)
  CFB.utils.cfb_add(cfb, "/FileHeader", Buffer.from("small stream"))
  CFB.utils.cfb_add(cfb, "/BinData/BIN0001.png", Buffer.alloc(5000, 3))
  return Buffer.from(CFB.write(cfb, { type: "buffer" }))
}

function sameAsLibrary(buf: Buffer): void {
  const a = CFB.parse(buf), b = readCfb(buf)
  assert.deepEqual(b.FullPaths, a.FullPaths)
  assert.equal(b.FileIndex.length, a.FileIndex.length)
  for (let i = 0; i < a.FileIndex.length; i++) {
    const ea = a.FileIndex[i], eb = b.FileIndex[i]
    for (const k of ["name", "type", "start", "size", "storage", "L", "R", "C", "clsid"]) assert.equal(eb[k as keyof typeof eb], ea[k], `${i} ${k}`)
    assert.equal(Buffer.compare(Buffer.from(eb.content ?? []), Buffer.from(ea.content ?? [])), 0, `${i} content`)
  }
}

test("readCfb: 라이브러리 parse 와 같은 항목·경로·바이트, 이어진 FAT 스트림은 입력의 보기", () => {
  const buf = container()
  sameAsLibrary(buf)
  const c = readCfb(buf)
  const e = CFB.find(c, "/BodyText/Section0")
  assert.equal(e.content.length, 9000)
  assert.equal(e.content.buffer, buf.buffer, "사본이 아니라 입력의 보기")
  // 항목을 놓을 수 있다(그림 항목을 푼 뒤 놓는 경로)
  e.content = undefined
  assert.equal(CFB.find(c, "/BodyText/Section0").content, undefined)
})

test("readCfb: 떨어진 섹터 사슬도 라이브러리와 같은 바이트", () => {
  const buf = container()
  const lib = CFB.parse(buf)
  const entry = CFB.find(lib, "/BodyText/Section0")
  const start: number = entry.start
  const fat0 = buf.readInt32LE(76)
  const fatAt = (j: number) => (fat0 + 1) * 512 + j * 4
  // 둘째 섹터를 파일 끝 새 섹터로 옮기고 FAT 을 고친다
  const second = buf.readInt32LE(fatAt(start))
  const third = buf.readInt32LE(fatAt(second))
  const moved = Buffer.concat([buf, buf.subarray((second + 1) * 512, (second + 2) * 512)])
  const newIdx = moved.length / 512 - 2
  moved.writeInt32LE(newIdx, fatAt(start))
  moved.writeInt32LE(third, fatAt(newIdx))
  moved.writeInt32LE(-1, fatAt(second))
  moved.fill(0, (second + 1) * 512, (second + 2) * 512)
  sameAsLibrary(moved)
  const e = CFB.find(readCfb(moved), "/BodyText/Section0")
  assert.equal(Buffer.compare(e.content, CFB.find(lib, "/BodyText/Section0").content), 0)
})

test("readCfb: 깨진 머리는 라이브러리와 같은 오류", () => {
  const buf = container()
  buf[30] = 7 // 섹터 크기
  assert.throws(() => readCfb(buf), (e: Error) => { assert.throws(() => CFB.parse(buf), { message: e.message }); return true })
  assert.throws(() => readCfb(Buffer.alloc(100)), { message: "CFB file size 100 < 512" })
})

test("readCfb: HWP parse 결과는 그대로(합성 HWP 왕복)", async () => {
  const { markdownToHwpx, hwpxToHwp } = await import("../src/index.js")
  const hwpx = await markdownToHwpx("# 제목\n\n본문 한 줄\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n")
  const hwp = Buffer.from(await hwpxToHwp(hwpx, { warnings: [] }))
  const r = await parse(hwp.buffer.slice(hwp.byteOffset, hwp.byteOffset + hwp.byteLength))
  assert.ok(r.success)
  assert.match(r.markdown, /본문 한 줄/)
  sameAsLibrary(hwp)
})
