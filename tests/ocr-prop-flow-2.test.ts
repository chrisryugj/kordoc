/** OCR 옵션·모델 고르기와 쪽 그림의 약속 — 옵션 검증, 모델 캐시와 폐쇄망, 쪽 그림 담기, 내장 엔진 결과, CLI·워커 전송 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { prop } from "./helpers/prop.js"
import { linkOrCopy } from "./symlink.js"
import { SCAN_SVG, figurePdf, scanFixtures, textPdf, tinyBmp } from "./fixtures/sdk-docs.js"
import { cliOcrEngineOptions } from "../src/cli/convert.js"
import { parse, parseImage } from "../src/index.js"
import { deskewPage } from "../src/ocr/deskew.js"
import { DEFAULT_OCR_TUNING } from "../src/ocr/engine.js"
import { decodeToRgba } from "../src/ocr/image-ocr.js"
import {
  ALL_OCR_MODELS, DEFAULT_OCR_MODELS, OCR_DET_MODEL, OCR_HANDWRITING_FALLBACK_REC_MODEL, OCR_HANDWRITING_REC_DICT, OCR_HANDWRITING_REC_MODEL, OCR_REC_DICT, OCR_REC_MODEL,
  OCR_SERVER_DET_MODEL, OCR_V6_MEDIUM_DET_MODEL, getOcrModelStatus, ocrModelPath, ocrSelectionKey, parseCharacterDict, resolveOcrModels,
} from "../src/ocr/models.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { PageImageSink } from "../src/ocr/page-images.js"
import { DEFAULT_BUILTIN_OCR, builtinOcrConfig, recognizeOcrPage } from "../src/ocr/pdf-ocr.js"
import { MODEL_GROUPS } from "../src/shared/model-bundle.js"
import type { PageImage, ParseOptions, ParseResult, ParseWarning } from "../src/types.js"

const HEX = "a".repeat(64)
const at = (name: string, sha256 = HEX) => ({ path: resolve("/m", name), sha256 })
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
const failure = (r: ParseResult) => r.success ? "" : r.error
const codes = (r: ParseResult) => (r.success && r.warnings || []).map(w => w.code)
const pixels = async (image: PageImage) => new Uint8Array(await sharp(image.data).ensureAlpha().raw().toBuffer())

// ── 옵션

it("OCR 옵션은 적힌 값만 받고, 틀린 값은 그 옵션을 댄 사유로 어느 입구에서든 거부한다", async () => {
  const good: Record<string, unknown[]> = {
    ocrLines: [true, false, "all"], ocrDet: ["mobile", "server", "medium", at("det.onnx", HEX.toUpperCase())], ocrDetLongSide: [32, 4096],
    ocrRec: ["handwriting", "auto", "printed", at("rec.onnx")],
    ocrRecDict: [at("rec.yml")], pageImages: [true, false, "png", "webp", "watermark-reduced"],
  }
  const bad: Record<string, unknown[]> = {
    ocrLines: ["dropped"], ocrDet: ["large", 1, { ...at("det.onnx"), url: "x" }], ocrDetLongSide: [0, 31, 4097, 960.5, "960"],
    ocrRec: ["Handwriting", "Auto", "/m/rec.onnx", { path: "rec.onnx", sha256: HEX }, at("rec.onnx", "abc")],
    ocrRecDict: ["handwriting", { path: "/m/d.yml" }], pageImages: ["gif", "PNG", 1, {}],
  }
  for (const [key, values] of Object.entries(good)) for (const value of values) assert.equal(validateOcrOptions({ [key]: value }), null, key)
  for (const [key, values] of Object.entries(bad)) for (const value of values) {
    const options = { [key]: value } as ParseOptions, reason = validateOcrOptions(options) ?? ""
    assert.ok(reason.startsWith(key), `${key} ${JSON.stringify(value)}: ${reason}`)
    // 문서를 읽기 전에 거른다
    for (const read of [parse, parseImage]) assert.equal(failure(await read(buffer(Buffer.from("깨진 문서")), options)), reason)
  }
  assert.throws(() => new PageImageSink("gif" as never), /pageImages/)
})

it("CLI 플래그는 같은 뜻의 옵션이 되고, 파일 이름은 절대 경로로, 틀린 값은 받은 그대로 넘긴다", () => {
  const cases: Array<[Record<string, unknown>, ParseOptions]> = [
    [{}, {}], [{ ocrLines: true }, { ocrLines: true }], [{ ocrLines: true, ocrLinesAll: true }, { ocrLines: "all" }],
    [{ ocrDet: "server", ocrDetSha256: HEX, ocrDetLongSide: "1920" }, { ocrDet: "server", ocrDetLongSide: 1920 }],
    [{ ocrDetLongSide: "abc" }, { ocrDetLongSide: "abc" as never }],
    [{ ocrDet: "m/det.onnx", ocrDetSha256: HEX }, { ocrDet: { path: resolve("m/det.onnx"), sha256: HEX } }],
    [{ ocrRec: "/m/rec.onnx" }, { ocrRec: at("rec.onnx", "") }],
    [{ ocrRec: "handwriting", ocrRecSha256: HEX }, { ocrRec: "handwriting" }], [{ ocrRec: "auto" }, { ocrRec: "auto" }],
    [{ ocrRec: "./handwriting", ocrRecSha256: HEX }, { ocrRec: { path: resolve("handwriting"), sha256: HEX } }],
    [{ ocrRecDict: "d.yml", ocrRecDictSha256: HEX }, { ocrRecDict: { path: resolve("d.yml"), sha256: HEX } }],
    [{ pageImages: "webp" }, { pageImages: "webp" }], [{ pageImages: "gif" }, { pageImages: "gif" as never }],
  ]
  for (const [flags, options] of cases) assert.deepEqual(cliOcrEngineOptions(flags), options)
})

it("고르지 않으면 기본 설정 그대로이고, 고른 모델은 고정한 파일이며 저마다 다른 세션을 쓴다", () => {
  const { autoRec, handwriting, models } = DEFAULT_BUILTIN_OCR
  assert.equal(builtinOcrConfig(undefined), DEFAULT_BUILTIN_OCR)
  assert.deepEqual(DEFAULT_BUILTIN_OCR, {
    models: DEFAULT_OCR_MODELS, tuning: DEFAULT_OCR_TUNING, handwriting,
    autoRec: { pageConf: 0.9, gain: 0.08, altConf: 0.95, sureGain: 0.1, minDiff: 0.08, minChars: 80, lazy: true },
  })
  // OCR 을 켜면 손글씨 모델 받기만 더 허락한다
  assert.deepEqual(builtinOcrConfig({ ocr: true, ocrLines: false }), { ...DEFAULT_BUILTIN_OCR, autoRec: { ...autoRec, fetch: true } })
  assert.deepEqual(builtinOcrConfig({ ocrRec: "auto", ocrRecDict: at("d.yml") }), {
    ...DEFAULT_BUILTIN_OCR, models: { ...models, dict: { file: at("d.yml") } }, handwriting: { ...handwriting, dict: { file: at("d.yml") } },
    autoRec: { pageConf: 0.9, gain: 0.06 }, lines: undefined,
  })
  assert.deepEqual(builtinOcrConfig({ ocrRec: "printed", ocrDetLongSide: 1920, ocrLines: "all" }), { models, tuning: { ...DEFAULT_OCR_TUNING, detLongSide: 1920 }, lines: "all" })
  const hand = { rec: { spec: OCR_HANDWRITING_REC_MODEL }, dict: { spec: OCR_HANDWRITING_REC_DICT } }
  const picks: Array<[ParseOptions, object]> = [
    [{ ocrDet: "mobile" }, {}], [{ ocrDet: "server" }, { det: { spec: OCR_SERVER_DET_MODEL } }],
    [{ ocrDet: "medium" }, { det: { spec: OCR_V6_MEDIUM_DET_MODEL } }], [{ ocrRec: "handwriting" }, hand],
    [{ ocrRec: "handwriting", ocrRecDict: at("d.yml") }, { ...hand, dict: { file: at("d.yml") } }],
    [{ ocrRec: at("hw.onnx", OCR_HANDWRITING_REC_MODEL.sha256.toUpperCase()) }, { rec: { file: at("hw.onnx", OCR_HANDWRITING_REC_MODEL.sha256) } }],
  ]
  for (const [options, change] of picks) assert.deepEqual(resolveOcrModels(options), { ...models, ...change })
  assert.equal(new Set(picks.map(([options]) => ocrSelectionKey(resolveOcrModels(options)))).size, picks.length)
  assert.equal(ocrSelectionKey(models), ocrSelectionKey(resolveOcrModels({ ocrDet: "mobile" })))
  assert.deepEqual(handwriting, { ...models, rec: { spec: OCR_HANDWRITING_FALLBACK_REC_MODEL } })
  // 내려받는 파일은 주소의 판과 SHA-256 을 고정하고, 고른 때만 받는 모델은 기본 내려받기와 묶음에 들지 않는다
  const pins: Array<[typeof OCR_REC_MODEL, string, string]> = [
    [OCR_HANDWRITING_REC_MODEL, "resolve/e28b61b77df91aa024f9bbf5af962289ad0a8fa8/model/rec_korean_hw.onnx", "30b50029ba534c22ee34b4a250f7cd79b6a74ff1439e6487835520710fbb314b"],
    [OCR_HANDWRITING_REC_DICT, "resolve/e28b61b77df91aa024f9bbf5af962289ad0a8fa8/model/ppocrv5_korean_dict.yml", "65a89ddc425eecb0e5495e6533edbb5531ba52112db80f423624f3a7c9076bee"],
    [OCR_HANDWRITING_FALLBACK_REC_MODEL, "resolve/bb4c2714cf6b05e5d13bfe22199d0e6d30866597/model/rec_korean_hw.onnx", "1655d6abd17989f1922855dd77922e532e74275fe237e5f07174b623993fef81"],
    [OCR_V6_MEDIUM_DET_MODEL, "", "eb13b44b25bb36f89528b68720af8a61d9cf381176107f465db1757b65d086e1"],
  ]
  const bundled = MODEL_GROUPS.flatMap(group => group.specs.map(spec => spec.filename))
  for (const [spec, url, digest] of pins) assert.deepEqual([spec.url.endsWith(url), spec.sha256, bundled.includes(spec.filename)], [true, digest, false])
  assert.deepEqual(ALL_OCR_MODELS, [OCR_DET_MODEL, OCR_REC_MODEL, OCR_REC_DICT])
  assert.equal(new Set([...ALL_OCR_MODELS, OCR_SERVER_DET_MODEL, ...pins.map(([spec]) => spec)].map(spec => spec.filename)).size, 8)
})

prop("사용자 사전은 줄 끝이 CRLF 여도 같은 글자 목록이다", 5, g => {
  const chars = g.shuffle(["가", "#", "나", "'", "A", "-"])
  const yml = `PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n${chars.map(c => `  - ${c === "'" ? "''''" : `'${c}'`}\n`).join("")}next: 1\n`
  for (const text of [yml, yml.replace(/\n/g, "\r\n")]) assert.deepEqual(parseCharacterDict(text), chars)
})

// ── 쪽 그림

const blank = (width: number, height: number) => ({ data: new Uint8Array(width * height * 4).fill(255), width, height })

prop("쪽 그림은 픽셀이나 바이트 상한에 닿기 전에 들어온 쪽만 번호 차례로 담고, 뺀 쪽은 수를 세어 한 번 경고한다", 30, async g => {
  const order = g.shuffle(g.times(g.int(1, 6), i => i + 1)), room = g.int(0, 6)
  const size = (await new PageImageSink("png").encode(1, blank(4, 4))).data.length, warnings: ParseWarning[] = []
  // 작은 쪽도 100만 픽셀로 센다
  const sink = g.chance(0.5) ? new PageImageSink("png", size * room + g.int(0, size - 1)) : new PageImageSink("png", undefined, room * 1e6 + g.int(0, 999_999))
  for (const page of order) await sink.add(page, blank(4, 4))
  const over = order.length > room
  assert.deepEqual([sink.full, ...order.map(p => sink.has(p)), sink.has(7)], [over, ...order.map(() => true), false])
  if (over) sink.skip(7)
  assert.deepEqual(sink.finish(warnings).map(i => [i.pageNumber, i.filename]), order.slice(0, room).sort().map(p => [p, `page_00${p}.png`]))
  assert.deepEqual(warnings.map(w => [w.code, w.message.match(/pageImages (\d+)페이지 생략/)?.[1]]), over ? [["SKIPPED_IMAGE", `${order.length - room + 1}`]] : [])
})

it("쪽 그림은 기본으로 천 쪽·10억 픽셀까지이고, WebP 한 변 한도를 넘는 쪽만 PNG 로 내며 알린다", async () => {
  const pages = new PageImageSink("png"), warnings: ParseWarning[] = [], webp = new PageImageSink("webp")
  assert.equal(Array.from({ length: 1001 }, () => pages.reserve(1)).lastIndexOf(true), 999)
  assert.deepEqual([24e6, 976e6, 1].map(n => new PageImageSink("png").reserve(n)), [true, true, true])
  assert.equal(new PageImageSink("png").reserve(1e9 + 1), false)
  await webp.add(1, blank(16_384, 1))
  await webp.add(2, blank(8, 8))
  const images = webp.finish(warnings).map(i => [i.filename, i.mimeType, String.fromCharCode(...i.data.subarray(1, 4))])
  assert.deepEqual(images, [["page_001.png", "image/png", "PNG"], ["page_002.webp", "image/webp", "IFF"]])
  assert.deepEqual(warnings.map(w => [w.code, /1페이지는 WebP/.test(w.message)]), [["SKIPPED_IMAGE", true]])
})

it("OCR 을 꺼도 고른 쪽마다 바로 선 화소가 무손실로 실리고, 쪽 그림을 켜고 끄는 것은 나머지 결과를 바꾸지 않는다", async () => {
  // 왼쪽 절반이 검은 80×40 그림을 눕혀 저장하고 방향을 적은 사진
  const upright = Uint8Array.from({ length: 80 * 40 * 3 }, (_, i) => i / 3 % 80 < 40 ? 0 : 255)
  const photo = await sharp(await sharp(upright, { raw: { width: 80, height: 40, channels: 3 } }).rotate(-90).png().toBuffer()).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const pdf = textPdf([[100, 100], [200, 50]]), tiff = fixture("image-3page-g4.tif")
  const inputs: Array<[Uint8Array, number[][], ParseOptions?]> = [
    [tinyBmp(), [[1, 5, 3]]], [photo, [[1, 80, 40]]], [tiff, [[1, 64, 48], [2, 64, 48], [3, 64, 48]]], [tiff, [[2, 64, 48]], { pages: "2" }],
    [pdf, [[1, 300, 300], [2, 600, 150]]], [pdf, [[2, 600, 150]], { pages: "2" }],
  ]
  if (await import("libheif-js").catch(() => null)) inputs.push([fixture("image-red-blue.heic"), [[1, 64, 48]]])
  for (const [input, want, options] of inputs) {
    const off = await parse(buffer(input), { ...options, ocr: false }), seen: Uint8Array[][] = []
    for (const pageImages of [true, "png", "webp"] as const) {
      const { pageImages: images, ...rest } = await parse(buffer(input), { ...options, ocr: false, pageImages }) as ParseResult & { pageImages: PageImage[] }
      assert.deepEqual(rest, off)
      assert.deepEqual(images.map(i => [i.pageNumber, i.width, i.height, i.mimeType]), want.map(p => [...p, pageImages === "webp" ? "image/webp" : "image/png"]))
      seen.push(await Promise.all(images.map(pixels)))
    }
    assert.deepEqual(seen, [seen[0], seen[0], seen[0]])
    if (input !== pdf) assert.deepEqual(seen[0], await Promise.all(want.map(async ([page]) => (await decodeToRgba(buffer(input), page - 1)).data)))
  }
})

it("디코딩하지 못하는 이미지는 쪽 그림만 빼고 경고하며, 프로바이더로 읽은 글은 글자 그대로 담고 그림도 낸다", async () => {
  const broken = tinyBmp()
  broken.writeUInt32LE(4, 30) // 압축 방식 BI_JPEG
  const off = await parse(buffer(broken), { ocr: false }), on = await parse(buffer(broken), { ocr: false, pageImages: true })
  assert.ok(on.success && off.success)
  assert.deepEqual([on.pageImages, on.blocks, on.images?.length], [[], off.blocks, off.images?.length])
  assert.deepEqual(on.warnings!.filter(w => w.message.includes("pageImages")).map(w => [w.page, w.code, /pageImages 생략.*BMP/.test(w.message)]), [[1, "SKIPPED_IMAGE", true]])
  const read = await parse(buffer(tinyBmp()), { ocr: async () => "값 $10 과 $20 <sub>x</sub>", pageImages: true })
  assert.ok(read.success && read.markdown.includes("값 \\$10 과 \\$20 \\<sub>x\\</sub>"), failure(read))
  assert.deepEqual(read.pageImages!.map(p => [p.pageNumber, p.width, p.height]), [[1, 5, 3]])
})

// ── 모델 캐시와 폐쇄망

const BASE = [OCR_DET_MODEL, OCR_REC_MODEL, OCR_REC_DICT]
const cached = (specs = BASE) => specs.every(spec => existsSync(ocrModelPath(spec)))
/** 받은 모델만 든 캐시로 fn 을 돌며 네트워크를 막고 부른 주소를 모은다 */
async function withCache(specs: typeof BASE, offline: boolean, fn: (asked: string[], ppocr: string) => Promise<void>): Promise<void> {
  const cache = mkdtempSync(join(tmpdir(), "kordoc-flow-")), ppocr = join(cache, "ppocr"), { env } = process, asked: string[] = [], { fetch } = globalThis
  mkdirSync(ppocr)
  for (const spec of specs) if (cached([spec])) linkOrCopy(ocrModelPath(spec), join(ppocr, spec.filename))
  process.env = { ...env, KORDOC_MODEL_CACHE: cache, KORDOC_OFFLINE: offline ? "1" : "" }
  globalThis.fetch = (async (url: unknown) => { asked.push(String(url)); throw new Error("네트워크 차단") }) as typeof fetch
  try { await fn(asked, ppocr) } finally {
    Object.assign(globalThis, { fetch })
    process.env = env
    rmSync(cache, { recursive: true, force: true })
  }
}

it("캐시에 없거나 깨진 모델은 폐쇄망에서 받지 않고 반입할 자리를 알리며, 자동 OCR 과 끈 OCR 은 온라인이어도 받지 않는다", async () => {
  const { png, pdf } = (await scanFixtures())!
  const missing: Array<[ParseOptions, RegExp]> = [[{ ocrDet: "server" }, /차단됨: PP-OCRv5 server det.*ppocr\/det_server\.onnx/s]]
  if (cached()) missing.push([{ ocrRec: "handwriting" }, /차단됨: Korean handwriting rec.*ppocr\/rec_korean_hw_v1\.2\.onnx.*ocrRec 에 로컬 파일/s])
  for (const [options, reason] of missing) for (const broken of [false, true]) await withCache(BASE, true, async (asked, ppocr) => {
    if (broken) for (const spec of [OCR_SERVER_DET_MODEL, OCR_HANDWRITING_REC_MODEL]) writeFileSync(join(ppocr, spec.filename), "모델이 아님")
    const image = failure(await parse(png, options)), scan = await parse(pdf, { ...options, ocr: true })
    assert.match(image, reason)
    assert.doesNotMatch(image, /models --export/)
    // 고른 모델이 없다고 기본 모델로 조용히 바꿔 읽지 않는다
    assert.ok(scan.success && !scan.markdown.includes("대한민국") && scan.warnings!.some(w => w.code === "OCR_FAILED" && reason.test(w.message)), JSON.stringify(scan))
    assert.deepEqual(asked, [])
  })
  await withCache([], false, async asked => {
    for (const options of [{ ocrRec: "handwriting" }, { ocrDet: "server", ocrLines: true }, { ocrRec: "handwriting", ocr: false }] as ParseOptions[]) {
      const r = await parse(pdf, options)
      assert.deepEqual([r.success, codes(r).includes("OCR_FAILED"), codes(r).includes("NEEDS_OCR")], [true, false, true], JSON.stringify(options))
      assert.deepEqual(r.success && r.ocrLines, options.ocrLines ? [] : undefined)
    }
    assert.deepEqual(asked, [])
  })
})

// ── 내장 엔진 (모델이 캐시에 있을 때만)

/** 문서를 열 때마다 달라지는 글꼴 번호를 걷고 바이트를 견줄 수 있게 편 결과 */
const wire = (r: unknown) => JSON.parse(JSON.stringify(r, (key, v) => key === "fontName" && /^g_d\d+_/.test(v) ? "g_d_" : v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v))
const installed = async (t: { skip(why: string): void }) => (await getOcrModelStatus()).every(s => s.verified) || t.skip("OCR 모델 미설치")

it("줄과 쪽 그림을 함께 내보내도 나머지 결과는 같고, 둘은 OCR 이 읽은 같은 래스터를 가리킨다", async t => {
  if (!await installed(t)) return
  const { png, pdf } = (await scanFixtures())!, figure = figurePdf(await sharp(Buffer.from(SCAN_SVG)).jpeg().toBuffer())
  // 글줄이 셋 이상이어야 기울기를 편다
  const more = '<text x="40" y="40" font-size="32">공공 문서 첫 줄 예시</text><text x="40" y="245" font-size="32">마지막 줄 끝 예시 문장</text></svg>'
  const tilted = await sharp(Buffer.from(SCAN_SVG.replace("</svg>", more))).rotate(2, { background: "white" }).png().toBuffer()
  const inputs: Array<[Buffer, object]> = [
    [png, { width: 840, height: 260 }], [pdf, { width: 1260, height: 390, scale: 3 }], [figure, { width: 1260, height: 900, scale: 3, regionsOnly: true }],
    [tilted, {}],
  ]
  for (const [input, want] of inputs) {
    const options: ParseOptions = { ocr: true, ocrRec: "printed" }
    const off = await parse(input, options), on = await parse(input, { ...options, ocrLines: "all", pageImages: true })
    assert.ok(on.success && off.success)
    const { ocrLines, pageImages, ...rest } = on, [page] = ocrLines!, kept = page.lines.filter(l => !l.dropped), all = off.markdown.replace(/\s/g, "")
    assert.deepEqual(wire(rest), wire(off))
    assert.deepEqual({ ...page, ...want }, page)
    assert.deepEqual([ocrLines!.length, pageImages!.map(i => [i.pageNumber, i.width, i.height])], [1, [[1, page.width, page.height]]])
    assert.match(kept.map(l => l.text).join(""), /대한민국/)
    for (const { text, box: b, confidence } of kept) {
      assert.ok(all.includes(text.replace(/\s/g, "")) && confidence >= 0.5, text)
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= page.width && b.y + b.h <= page.height, text)
    }
    // 그림 영역만 읽은 쪽은 텍스트층 줄 없이 쪽 아래 20~150pt 의 그림 글만 한 번씩 싣는다
    if (input === figure) {
      assert.ok(off.markdown.includes("Native text layer line") && kept.every(l => l.box.y >= 148 * 3 && l.box.y + l.box.h <= 282 * 3))
      assert.equal(new Set(kept.map(l => l.box.y)).size, kept.length)
    }
    // 또렷한 쪽은 기본 설정으로 읽어도 같다
    if (input === png) assert.deepEqual(wire(await parse(png, { ocrDet: "mobile", ocrDetLongSide: 960 })), wire(off))
    if (input !== tilted) continue
    const { data, width, height } = await decodeToRgba(buffer(tilted))
    assert.ok(Math.abs(page.deskewAngle) > 1)
    assert.deepEqual(await pixels(pageImages![0]), deskewPage(data, width, height).rgba)
  }
})

it("로컬 모델은 SHA-256 이 맞으면 캐시 없는 폐쇄망에서도 내장과 같은 결과를 내고, 아니면 파일과 까닭을 대고 거부한다", async t => {
  if (!await installed(t)) return
  const { png, pdf } = (await scanFixtures())!, plain = wire(await parse(png)), dir = mkdtempSync(join(tmpdir(), "kordoc-flow-")), dict = join(dir, "dict.yml")
  writeFileSync(dict, "PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n  - 가\n  - 나\n")
  const local = (spec: typeof OCR_REC_MODEL) => ({ path: linkOrCopy(ocrModelPath(spec), join(dir, spec.filename)), sha256: sha(readFileSync(ocrModelPath(spec))) })
  const [ocrDet, ocrRec, ocrRecDict] = BASE.map(local)
  const refused: Array<[ParseOptions, RegExp]> = [
    [{ ocrRec: { ...ocrRec, sha256: "0".repeat(64) } }, /SHA256 mismatch/], [{ ocrRecDict: { path: dict, sha256: sha(readFileSync(dict)) } }, /출력 클래스/],
    [{ ocrRec: { path: join(dir, "없는.onnx"), sha256: HEX } }, /읽지 못했습니다: 없는\.onnx \(파일이 없음\)/],
    [{ ocrRec: { path: dir, sha256: HEX } }, /읽지 못했습니다: .* \(일반 파일이 아님\)/], [{ ocrRec: ocrRecDict }, /OCR 모델을 열지 못했습니다: rec_korean\.yml/],
  ]
  try {
    await withCache([], true, async () => {
      // 캐시 자리가 파일 아래라 폴더를 만들 수도 없다
      process.env.KORDOC_MODEL_CACHE = join(dict, "cache")
      assert.deepEqual(wire(await parse(png, { ocrDet, ocrRec, ocrRecDict })), plain)
      assert.equal((await parse(png, { ocrRec })).success, false)
    })
    for (const [options, reason] of refused) {
      const image = await parse(png, options), scan = await parse(pdf, { ...options, ocr: true })
      assert.match(failure(image), reason)
      assert.notEqual(image.success || image.code, "FILE_NOT_FOUND")
      assert.ok(scan.success && !scan.markdown.includes("대한민국") && scan.warnings!.some(w => w.code === "OCR_FAILED" && reason.test(w.message)), JSON.stringify(scan))
      assert.ok(scan.warnings!.every(w => !w.message.includes(dir)), JSON.stringify(scan))
    }
    // 이름으로 고른 모델은 같은 파일을 직접 준 것과 같다
    const presets: Array<[ParseOptions, () => ParseOptions, typeof BASE]> = [
      [{}, () => ({ ocrRec }), []], [{ ocrDet: "server" }, () => ({ ocrDet: local(OCR_SERVER_DET_MODEL) }), [OCR_SERVER_DET_MODEL]],
      [{ ocrRec: "handwriting" }, () => ({ ocrRec: local(OCR_HANDWRITING_REC_MODEL), ocrRecDict: local(OCR_HANDWRITING_REC_DICT) }), [OCR_HANDWRITING_REC_MODEL, OCR_HANDWRITING_REC_DICT]],
      [{ ocrRec: "auto" }, () => ({}), [OCR_HANDWRITING_FALLBACK_REC_MODEL]],
    ]
    for (const [preset, files, needs] of presets) if (cached(needs)) {
      assert.deepEqual(wire(await parse(png, { ...preset, ocrLines: "all" })), wire(await parse(png, { ...files(), ocrLines: "all" })), JSON.stringify(preset))
    }
    // 흐리게 읽힌 쪽은 손글씨 모델이 다시 읽은 글로 바뀐다
    if (cached([OCR_HANDWRITING_FALLBACK_REC_MODEL])) {
      const { data, width, height } = await decodeToRgba(buffer(png)), config = builtinOcrConfig({ ocrRec: "auto" })
      const vague = { recognizePage: async () => [{ text: "가짜", x: 0, y: 0, w: 10, h: 10, confidence: 0.5 }] } as never
      assert.match((await recognizeOcrPage(vague, config, config.tuning, data, width, height, { droppedLowConf: 0 })).map(it => it.text).join(""), /대한민국/)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  await withCache([OCR_DET_MODEL, OCR_REC_DICT], false, async asked => {
    await parse(png, { ocrRec: "handwriting" })
    assert.deepEqual(asked, [OCR_HANDWRITING_REC_MODEL.url])
  })
})

// ── 전송

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
/** CLI 를 띄워 끝난 코드와 표준 출력의 JSON 줄을 모은다 */
const run = (args: string[], input = "") => new Promise<{ code: number | null; json: any[] }>(done => {
  const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], { stdio: ["pipe", "pipe", "ignore"] }), chunks: Buffer[] = []
  child.stdout.on("data", chunk => chunks.push(chunk))
  child.on("close", code => {
    const text = Buffer.concat(chunks).toString()
    done({ code, json: args[0] === "parse-worker" ? text.split("\n").filter(Boolean).map(line => JSON.parse(line)) : [JSON.parse(text)] })
  })
  child.stdin.end(input)
})

it("CLI --format json 과 parse-worker 는 parse() 와 같은 결과를 내고, 파일 전송은 쪽 그림을 파일로 쓴다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-flow-")), file = join(dir, "쪽 그림.pdf"), quiet = [file, "--format", "json", "--silent"], models = cached()
  // 모델이 있으면 스캔 쪽을 로컬 모델까지 지정해 읽는다
  const rec = models ? { path: ocrModelPath(OCR_REC_MODEL), sha256: sha(readFileSync(ocrModelPath(OCR_REC_MODEL))) } : undefined
  const options: ParseOptions = { pageImages: "webp", ...(rec && { ocr: true, ocrLines: "all", ocrDet: "mobile", ocrDetLongSide: 1280, ocrRec: rec }) }
  const flags = ["--page-images", "webp"]
  if (rec) flags.push("--ocr-mode", "on", "--ocr-lines-all", "--ocr-det", "mobile", "--ocr-det-long-side", "1280", "--ocr-rec", rec.path, "--ocr-rec-sha256", rec.sha256)
  writeFileSync(file, rec ? (await scanFixtures())!.pdf : textPdf([[300, 300], [200, 100]]))
  const asks = [{ options }, { options, transport: { images: "files", assetsDir: dir } }, { options: { pageImages: "gif" } }]
  const requests = asks.map((r, id) => JSON.stringify({ id: id + 1, cmd: "parse", file, ...r })).join("\n") + "\n"
  try {
    const [want, cli, bad, worker] = await Promise.all([
      parse(file, options), run([...quiet, ...flags]), run([...quiet, "--ocr-det", "large"]), run(["parse-worker", "--protocol", "2"], requests),
    ])
    assert.deepEqual([cli.code, cli.json[0]], [0, wire(want)])
    assert.deepEqual([bad.code, bad.json[0].error], [1, validateOcrOptions(cliOcrEngineOptions({ ocrDet: "large" }))])
    const [, plain, files, refused] = worker.json, images = (want as { pageImages: PageImage[] }).pageImages
    assert.deepEqual([plain.result, refused.error.code], [wire(want), "INVALID_OPTIONS"])
    assert.deepEqual(files.result.pageImages.map((p: any) => [p.filename, p.data, p.dataRef.path, p.dataRef.byteLength]), images.map(i => [i.filename, undefined, i.filename, i.data.length]))
    for (const i of images) assert.ok(readFileSync(join(files.assetsDir, i.filename)).equals(i.data))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
