/**
 * 63차 리뷰: 62차 입력 훑기(src/pdf/input-guard.ts)는 FlateDecode 하나만 건 내용 스트림의 압축 폭탄만 본다. LZW·필터 여러 개(Flate 두 번,
 * ASCIIHex + Flate)·객체 스트림 폭탄은 엔진이 통째로 풀었다(Flate 는 버퍼를 두 배씩 늘려 담는다). 엔진(rust/hayro-pdf/vendor/hayro-syntax filter·stream)이
 * 필터마다 풀린 크기를 64MB(그림은 그 크기만큼, 512MB 까지)에서 멈추고, 쪽 내용 스트림 여럿을 이어 붙인 것도 64MB 에서 멈춘다. 멈춘 스트림은 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, buildObjStm, lzwRun, partial, stream } from "./review63-pdf-helpers.js"

const BOMB = 80 * 1024 * 1024
const bombWarned = (r: Parameters<typeof partial>[0]) => partial(r, /64MB 를 넘어 읽지 않았습니다/)
/** 쪽 내용 = [글 스트림, 폭탄 스트림] */
const twoStreams = (bomb: Buffer) => build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents [4 0 R 6 0 R] >>",
  stream(Buffer.from(HELLO)), FONT, bomb])

test("Flate 두 번 건 내용 스트림 폭탄: 풀지 않고 알리며 다른 내용 스트림은 읽는다", async () => {
  const inner = deflateSync(Buffer.alloc(BOMB, 0x20))
  const r = await parse(ab(twoStreams(stream(deflateSync(inner), ["FlateDecode", "FlateDecode"]))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(bombWarned(r), JSON.stringify(r.warnings))
})

test("ASCIIHex + Flate 내용 스트림 폭탄", async () => {
  const hex = Buffer.from(deflateSync(Buffer.alloc(BOMB, 0x20)).toString("hex") + ">", "latin1")
  const r = await parse(ab(twoStreams(stream(hex, ["ASCIIHexDecode", "FlateDecode"]))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(bombWarned(r), JSON.stringify(r.warnings))
})

test("LZW 내용 스트림 폭탄", async () => {
  const lzw = lzwRun(0x20, BOMB)
  assert.ok(lzw.length < 64 * 1024, String(lzw.length))
  const r = await parse(ab(twoStreams(stream(lzw, ["LZWDecode"]))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(bombWarned(r), JSON.stringify(r.warnings))
})

test("LZW 는 상한 아래면 그대로 푼다", async () => {
  const r = await parse(ab(twoStreams(stream(lzwRun(0x20, 1024 * 1024), ["LZWDecode"]))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(!bombWarned(r), JSON.stringify(r.warnings))
})

test("같은 큰 내용 스트림을 여러 번 건 쪽: 이어 붙인 내용도 64MB 에서 멈춘다", async () => {
  // 하나는 40MB 라 상한 아래, 셋을 이으면 120MB
  const big = stream(deflateSync(Buffer.alloc(40 * 1024 * 1024, 0x20)), ["FlateDecode"])
  const b = build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents [4 0 R 6 0 R 6 0 R 6 0 R] >>",
    stream(Buffer.from(HELLO)), FONT, big])
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(bombWarned(r), JSON.stringify(r.warnings))
})

test("객체 스트림 폭탄: 그 안 객체(글꼴)를 읽지 않고 알리며 쪽 글은 읽는다", async () => {
  const b = buildObjStm(new Map<number, string | Buffer>([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
    [4, stream(Buffer.from(HELLO))],
  ]), new Map([[5, FONT]]), BOMB)
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(bombWarned(r), JSON.stringify(r.warnings))
})
