/**
 * PDF OCR 브릿지 — 대상 페이지를 pdfium 으로 래스터해 내장 엔진 또는
 * 사용자 OcrProvider 로 인식하고, 페이지별 IRBlock[] 을 돌려준다.
 *
 * - 내장 엔진: OcrItem 좌표를 PDF 포인트로 환산해 기존 블록 파이프라인
 *   (extractPageBlocksWithLines — xy-cut 읽기순서·클러스터 표 감지)에 태운다.
 *   스캔 문서도 표 구조 복원이 가능한 이유.
 * - 사용자 프로바이더: 페이지 PNG → 텍스트 → 페이지당 paragraph 블록 (종전 계약).
 *
 * 에러 계약 (v4.1.0 리뷰 F6/F7):
 * - 환경 오류(의존성·모델 미설치, PDF 오픈 실패)는 throw — 호출자가 NEEDS_OCR 폴백.
 * - 페이지 단위 실패는 본문 오염 대신 warnings(OCR_FAILED) 로 기록하고 계속.
 */

import type { IRBlock, OcrPageLines, OcrProvider, ParseWarning } from "../types.js"
import { isBlankRgba } from "../image/blank.js"
import { UNRULED_REGION_TABLES } from "../pdf/ocr-region-merge.js"
import { deskewPage } from "./deskew.js"
import { type OcrEngine, type OcrItem, type OcrPageStats, type OcrTuning, type PageRecognizer } from "./engine.js"
import { tryImport } from "./engine-load.js"
import { WEAK_LINE_SCORE } from "./engine-params.js"
import { SharedClock, withPageTimeout } from "./fetch-gate.js"
import { ocrIrText, ocrItemsToBlocks, type PageOps } from "./ocr-blocks.js"
import type { PageImageSink, PageRaster } from "./page-images.js"
import { aboveMean, type BuiltinOcrConfig, DEFAULT_BUILTIN_OCR, lossWarnings, MAX_OCR_PIXELS, meanConfidence, newModelFetchGate, openOcrEngine, type OcrMode, pageLines, readUpright, settled, stretchFaintCrop, type UprightPage } from "./raster-ocr.js"
import { rulingToPdfLines } from "./ruling-lines.js"
import { ocrPageTimeoutMs } from "./runtime-env.js"
import { copyOcrTextGaps } from "./text-gaps.js"
import { WatermarkFilter } from "./watermark.js"
export * from "./ocr-blocks.js"
export * from "./raster-ocr.js"

/** OCR 렌더 스케일 (72dpi × 3 = 216dpi) — 10pt 본문이 rec 입력 높이(48px)에 근접 */
const OCR_RENDER_SCALE = 3
/** 페이지 하나당 OCR 타임아웃 — det+rec 수십 라인 기준 넉넉히 */
const PAGE_TIMEOUT_MS = ocrPageTimeoutMs(120_000)
/** 함께 읽는 쪽 수 — 앞 쪽이 모델 계산을 기다리는 동안 다음 쪽을 그리고 분석한다. 쪽 배율 래스터의 합은
 *  MAX_OCR_PIXELS 안이다(그림 영역만 읽는 쪽은 두 배로 그린 래스터를 하나씩 더 든다. A4 셋이면 약 220MB) */
const PAGES_AT_ONCE = 3

type Pdfium = typeof import("@hyzyla/pdfium")
/** PDF 좌표(pt, 아래가 0) 의 그림 영역 */
interface Region { x1: number; y1: number; x2: number; y2: number }
interface Raster { rgba: Uint8Array; width: number; height: number }
/** 한 줄로 읽을 영역. glyphs 는 그려졌는지 확인할 글자의 가로 범위 */
export interface LineRegion extends Region { glyphs: Array<[x1: number, x2: number]> }
/** 읽은 글과, glyphs 마다 그 자리에 아무것도 그려지지 않았는지. weak 는 내장 OCR 의 확신도가 낮은 줄, error 는 읽지 못한 이유 */
export interface LineRead { text: string; blank: boolean[]; weak?: boolean; error?: string }
/** 줄 읽기가 잇따라 이만큼 실패하면 남은 줄도 같다고 본다. 요청 한도 같은 한 번의 실패로는 멈추지 않는다 */
const MAX_LINE_FAILURES = 3

const loadPdfium = () => tryImport<Pdfium>("@hyzyla/pdfium", () => import("@hyzyla/pdfium"), "OCR")
const reason = (e: unknown) => e instanceof Error ? e.message : String(e)

/** 연 문서로 일하고 닫는다 */
async function withPdf(lib: Pdfium, buffer: ArrayBuffer, work: (doc: import("@hyzyla/pdfium").PDFiumDocument) => Promise<void>): Promise<void> {
  const pdfium = await lib.PDFiumLibrary.init()
  try {
    const doc = await pdfium.loadDocument(new Uint8Array(buffer))
    try { await work(doc) } finally { doc.destroy() }
  } finally {
    pdfium.destroy()
  }
}

/** 쪽을 그릴 배율 — fit 은 픽셀 상한에 꼭 맞는 배율 */
function renderScale(w: number, h: number): { scale: number; fit: number } {
  const fit = Math.sqrt(MAX_OCR_PIXELS / Math.max(1, w * h))
  return { scale: Math.min(OCR_RENDER_SCALE, fit), fit }
}

/**
 * 대상 페이지들을 OCR 해 페이지별 블록 맵 반환.
 * @param buffer 원본 PDF (pdfjs 가 detach 하기 전에 clone 해 둔 것)
 * @param targets 1-based 페이지 번호 집합
 * @param vectorOps 벡터 글자 쪽(글자를 곡선으로 그린 쪽)의 그래픽(vector-glyphs.ts ocrVectorOps) — 그 쪽은 표 구조를
 *   래스터 괘선 감지 대신 이것(실제 괘선)으로 복원한다. 스캔 쪽은 벡터가 없으니 없다
 * @param linesOut config.lines 일 때 쪽별 OCR 줄을, rastersOut 은 pageImages 옵션일 때 OCR 이 읽은 래스터를 모은다
 */
export async function runPdfOcr(
  buffer: ArrayBuffer, targets: Set<number>, mode: OcrMode, warnings: ParseWarning[], onProgress?: (current: number, total: number) => void,
  detectTables = true, vectorOps?: Map<number, PageOps>, imageRegions?: Map<number, Region[]>,
  config: Readonly<BuiltinOcrConfig> = DEFAULT_BUILTIN_OCR, linesOut?: Map<number, OcrPageLines>, rastersOut?: PageImageSink,
): Promise<Map<number, IRBlock[]>> {
  const result = new Map<number, IRBlock[]>()
  if (targets.size === 0) return result
  // 환경 준비 — 실패는 그대로 throw (호출자가 NEEDS_OCR 폴백)
  const lib = await loadPdfium(), engine = mode === "builtin" ? await openOcrEngine(config) : null
  // 손글씨 rec 받기는 문서에 한 번, 받는 동안은 쪽 제한 시간 밖
  const gate = config.fetchGate ?? newModelFetchGate()
  config = { ...config, fetchGate: gate }
  await withPdf(lib, buffer, async doc => {
    const filter = config.watermark ? new WatermarkFilter() : undefined
    // 사용자 함수는 한 번에 한 쪽씩 부르는 약속이고, 워터마크 거르기는 앞 쪽에서 본 무늬를 뒤 쪽에 쓴다
    const atOnce = engine && !filter ? PAGES_AT_ONCE : 1, clock = new SharedClock(gate)
    /** 읽고 있는 쪽 — 결과와 경고는 쪽 차례로 담는다 */
    const reading: Array<{ pixels: number; settle: () => Promise<void> }> = []
    let done = 0
    // 대상 쪽만 연다 — doc.pages() 는 모든 쪽을 불러오고, 쪽은 render() 가 끝에서만 닫아 대상 밖 쪽이 문서를 닫을 때까지 남았다
    // (changwon 328쪽 문서의 한 쪽 OCR: 6ms·26MB → 전 쪽 순회 970ms·330MB). pdfium 쪽 번호는 0-based — 대외 계약(1-based)으로 환산
    const count = doc.getPageCount()
    for (const pageNo of [...targets].filter(p => p >= 1 && p <= count).sort((a, b) => a - b)) {
      const page = doc.getPage(pageNo - 1)
      let pixels = MAX_OCR_PIXELS
      try {
        const { originalWidth: w, originalHeight: h } = page.getOriginalSize()
        pixels = Math.min(pixels, w * h * OCR_RENDER_SCALE ** 2)
      } catch { /* 크기도 못 읽는 쪽은 ocrOnePage 가 그 쪽만 실패로 낸다 */ }
      while (reading.length && (reading.length >= atOnce || reading.reduce((n, r) => n + r.pixels, pixels) > MAX_OCR_PIXELS)) await reading.shift()!.settle()
      // 취소하면 진행률 함수가 던진다. 함께 읽던 쪽의 모델 계산까지 끝난 뒤에 알린다. 먼저 알리면, 부른 쪽이 곧바로 그 워커 스레드를
      // 끝낼 때 계산 중이던 onnxruntime 이 프로세스를 죽인다(GPU 없이 회의록 스캔을 취소하면 16번 가운데 13번)
      try { onProgress?.(++done, targets.size) } catch (e) {
        for (const r of reading) await r.settle()
        throw e
      }
      const own: ParseWarning[] = []
      let told = own
      const read = clock.count(withPageTimeout(
        ocrOnePage(page, pageNo, mode, engine, own, detectTables, vectorOps?.get(pageNo), imageRegions?.get(pageNo), config, !!rastersOut, filter),
        PAGE_TIMEOUT_MS, `OCR 페이지 ${pageNo} 타임아웃 (${PAGE_TIMEOUT_MS / 1000}초)`, clock,
      ))
      // 결과는 차례가 와서 담을 때 다룬다. 경고는 끝난 때까지의 것만 — 제한 시간을 넘긴 쪽이 그 뒤에 더하는 것은 버린다
      read.finally(() => { told = [...own] }).catch(() => {})
      reading.push({ pixels, settle: async () => {
        try {
          const { blocks, lines, raster } = await read.finally(() => warnings.push(...told))
          result.set(pageNo, blocks)
          // 줄은 블록과 함께 받은 쪽만 — 타임아웃으로 버린 쪽이 뒤늦게 끝나도 섞이지 않는다
          if (lines) linesOut?.set(pageNo, lines)
          if (raster) await rastersOut?.add(pageNo, raster)
        } catch (e) {
          warnings.push({ page: pageNo, message: `페이지 ${pageNo} OCR 실패: ${reason(e)}`, code: "OCR_FAILED" })
        }
      } })
    }
    for (const r of reading) await r.settle()
  })
  return result
}

/** 글줄 상자(PDF 좌표)만 잘라 읽는다. 문서는 한 번만 연다 */
export class RegionReader {
  /** 잇따라 실패했거나 제한 시간 동안 OCR 이 한 번도 답하지 않았다. 뒤 쪽도 읽지 않는다 */
  stopped = false
  private failures = 0
  private answers = 0

  private constructor(
    private readonly lib: { destroy(): void }, private readonly doc: import("@hyzyla/pdfium").PDFiumDocument,
    private readonly mode: OcrMode, private readonly engine: OcrEngine | null, private readonly tuning: Readonly<OcrTuning>,
  ) {}

  /** 환경 오류(의존성·모델)는 그대로 던진다 */
  static async open(buffer: ArrayBuffer, mode: OcrMode, config: Readonly<BuiltinOcrConfig>): Promise<RegionReader> {
    const pdfium = await loadPdfium(), engine = mode === "builtin" ? await openOcrEngine(config) : null
    const lib = await pdfium.PDFiumLibrary.init()
    try { return new RegionReader(lib, await lib.loadDocument(new Uint8Array(buffer)), mode, engine, config.tuning) } catch (e) { lib.destroy(); throw e }
  }

  /** 쪽(1부터)의 상자마다 읽은 글. 못 읽은 상자는 빈 글과 이유를 낸다 */
  async read(pageNo: number, regions: LineRegion[]): Promise<LineRead[]> {
    const late = `OCR 페이지 ${pageNo} 타임아웃 (${PAGE_TIMEOUT_MS / 1000}초)`
    const out = regions.map((): LineRead => ({ text: "", blank: [], error: late })), answers = this.answers
    try { await withPageTimeout(this.readPage(pageNo, regions, out, performance.now() + PAGE_TIMEOUT_MS), PAGE_TIMEOUT_MS, late) } catch (e) {
      for (const r of out) if (r.error) r.error = reason(e)
      this.stopped ||= this.answers === answers
    }
    return [...out]
  }

  /** 읽은 줄을 out 에 담는다. 제한 시간을 넘긴 쪽은 읽던 줄까지만 읽고 멈춘다 */
  private async readPage(pageNo: number, regions: LineRegion[], out: LineRead[], until: number): Promise<void> {
    const page = this.doc.getPage(pageNo - 1), { originalWidth: w, originalHeight: pdfH } = page.getOriginalSize(), { scale } = renderScale(w, pdfH)
    const { data, width, height } = await page.render({ scale, render: retainPdfiumRgba })
    if (this.mode === "builtin") swapRedBlue(data)
    for (const [n, r] of regions.entries()) {
      if (performance.now() >= until) return
      const cut = cropRegion({ rgba: data, width, height }, pdfH, height / pdfH, r)
      // 줄 전체가 비었으면 숨긴 글이거나 폰트를 그리지 못한 것이라 공백이라고 볼 수 없다
      if (!cut || isBlankRgba(cut.rgba)) { out[n] = { text: "", blank: [] }; continue }
      const blank = r.glyphs.map(([x1, x2]) => isBlankSpan(cut, x1 * height / pdfH - cut.x0, x2 * height / pdfH - cut.x0))
      if (blank.every(Boolean)) { out[n] = { text: "", blank }; continue }
      const line = await this.readLine(cut, pageNo).catch((e): Omit<LineRead, "blank"> => ({ text: "", error: reason(e) }))
      if (performance.now() >= until) return // 늦은 답이 다음 쪽의 실패 횟수에 섞이지 않게 버린다
      out[n] = { ...line, blank }
      if (!line.error) { this.answers++; this.failures = 0; continue }
      if (++this.failures < MAX_LINE_FAILURES) continue
      this.stopped = true
      for (const rest of out.slice(n + 1)) rest.error = line.error
      return
    }
  }

  private async readLine(cut: Raster, pageNo: number): Promise<Omit<LineRead, "blank">> {
    if (this.mode !== "builtin") {
      const text: unknown = await this.mode(await rasterPng(cut), pageNo, "image/png", "line")
      if (typeof text !== "string") throw new Error("OCR 함수가 글을 돌려주지 않았습니다")
      return { text }
    }
    const [line] = await this.engine!.recognizeLines(cut.rgba, cut.width, [{ x: 0, y: 0, w: cut.width, h: cut.height }], this.tuning)
    return line && line.confidence >= this.tuning.textScore ? { text: line.text, weak: line.confidence < WEAK_LINE_SCORE } : { text: "" }
  }

  close(): void {
    this.doc.destroy()
    this.lib.destroy()
  }
}

/** 쪽 하나를 그려 읽는다 — wantRaster 면 읽은 래스터도 돌려준다 (pageImages) */
export async function ocrOnePage(
  page: Pick<import("@hyzyla/pdfium").PDFiumPage, "getOriginalSize" | "render">, pageNo: number, mode: OcrMode, engine: PageRecognizer | null, warnings: ParseWarning[],
  detectTables: boolean, vectorOps?: PageOps, regions?: Region[], config: Readonly<BuiltinOcrConfig> = DEFAULT_BUILTIN_OCR, wantRaster = false, filter?: WatermarkFilter,
): Promise<{ blocks: IRBlock[]; lines?: OcrPageLines; raster?: PageRaster }> {
  const { originalWidth: pdfW, originalHeight: pdfH } = page.getOriginalSize(), { scale: drawn, fit } = renderScale(pdfW, pdfH)
  // 같은 자리에 겹쳐 그린 그림(그림과 마스크)은 한 번만 읽는다
  regions = regions && [...new Map(regions.map(r => [[r.x1, r.y1, r.x2, r.y2].join(), r])).values()]
  if (drawn < OCR_RENDER_SCALE) warnings.push({ page: pageNo, code: "PARTIAL_PARSE", message: "OCR 래스터 픽셀 상한으로 렌더 해상도를 축소했습니다 (작은 글자 인식 결손 가능)" })
  // 그림 영역만 읽는 쪽은 두 배로 한 번 그려 영역 다시 읽기(closerReads)에 쓰고, 쪽 배율 래스터는 2×2 평균으로 줄여 만든다
  // (pdfium 은 같은 쪽을 두 번 그리면 wasm 서명 오류가 난다)
  const closer = regions && mode === "builtin" && drawn * 2 <= fit
  const { data, width: fullW, height: fullH } = await page.render({ scale: closer ? drawn * 2 : drawn, render: retainPdfiumRgba })
  const full: Raster = { rgba: data, width: fullW, height: fullH }
  if (mode !== "builtin") {
    const blocks = await readByProvider(mode, full, pageNo, pdfH, regions, vectorOps ? undefined : filter)
    if (!blocks.length) warnings.push({ page: pageNo, message: `페이지 ${pageNo} ${regions ? "그림 영역 " : ""}OCR 결과 없음`, code: "OCR_FAILED" })
    return { blocks, ...(wantRaster && { raster: { data, width: fullW, height: fullH } }) }
  }
  // 내장 OCR 은 채널 순서를 바꿔 써야 회색조 가중치와 인식 결과가 같다
  swapRedBlue(data)
  const { rgba, width, height } = closer ? halve(full) : full
  // 스캔 기울기 보정 — 인식과 괘선 감지가 같은(바로 선) 래스터를 본다. 클린 렌더는 무보정.
  // 벡터 글자·그림 영역 쪽은 PDF 원본 좌표를 유지한다. 회전하면 벡터 괘선·영역 경계 및
  // 원본 래스터를 잘라 읽는 closerReads와 좌표계가 달라져 줄 선택·병합이 어긋난다.
  const straight = vectorOps || regions ? { rgba, angle: 0 } : deskewPage(rgba, width, height)
  const upright = { ...straight, width, height, scale: height / pdfH, turnedScale: width / pdfW, regions: !!regions, vector: !!vectorOps, bgr: true }
  const { read, chosen } = regions ? await readRegions(engine!, config, upright, regions, pdfH, closer ? full : undefined) : { read: await readUpright(engine!, config, upright, filter), chosen: [] }
  const { items, stats, ruling, scale, angle } = read, [w, h] = read.turned ? [pdfH, pdfW] : [pdfW, pdfH]
  warnings.push(...lossWarnings(stats, pageNo, `페이지 ${pageNo}: `))
  const lines = ruling && { ...rulingToPdfLines(ruling, scale, h), ...(!regions && angle === 0 && { unrotated: true as const }) }
  let blocks: IRBlock[], kept = items
  if (regions) {
    // 텍스트층이 있는 쪽의 그림 영역만 읽을 때는 영역마다 그 안 글줄로 따로 블록을 만든다 — 쪽 전체로 묶으면 본문 줄과 그림 글이
    // 한 문단으로 합쳐져 영역 판정(mergeOcrImageRegions)에서 빠진다
    dropRereadLines(chosen, scale)
    kept = chosen.flatMap(c => c.own)
    blocks = chosen.flatMap(({ r, own }) => {
      if (!own.length) return []
      const found = ocrItemsToBlocks(own, pageNo, w, h, scale, lines, detectTables, undefined, true)
      // 영역 안 세로 괘선이 둘 미만이면 그 영역의 OCR 표는 글 정렬만으로 묶은 것이다 — 그림 영역 병합이 표로 받지 않는다
      const x1 = r.x1 * scale - 2, x2 = r.x2 * scale + 2, y1 = (h - r.y2) * scale - 2, y2 = (h - r.y1) * scale + 2
      const rules = ruling?.verticals.filter(s => Math.min(s.x1, s.x2) >= x1 && Math.max(s.x1, s.x2) <= x2 && Math.min(s.y1, s.y2) >= y1 && Math.max(s.y1, s.y2) <= y2) ?? []
      if (rules.length < 2) for (const b of found) if (b.type === "table") UNRULED_REGION_TABLES.add(b)
      return found
    })
    // 버린 줄은 쪽 전체 인식에서 나온 것이라 영역 밖 줄도 섞인다 — 쪽 배율 인식을 쓴 영역 안 것만
    if (stats.dropped) stats.dropped = stats.dropped.filter(it => chosen.some(c => !c.reread && inRegion(it, c.r, scale, h)))
  } else {
    // 벡터 글자 쪽의 표 구조는 그 쪽의 실제 괘선으로 (rhwp cairo 13쌍 46표 exact: 래스터 괘선 14 → 실제 괘선 20), 나머지는 래스터에서 찾은
    // 괘선으로 — 스캔본 병합셀 서식도 선 기반 표 파이프라인을 탄다
    blocks = ocrItemsToBlocks(items, pageNo, w, h, scale, lines, detectTables, vectorOps)
  }
  if (wantRaster) swapRedBlue(read.rgba)
  return {
    blocks,
    ...(config.lines && { lines: pageLines(pageNo, read.width, read.height, scale, angle, kept, stats.dropped, !!regions, read.dewarp, read.filtered, stats.stamps) }),
    ...(wantRaster && { raster: { data: read.rgba, width: read.width, height: read.height, transformed: read.rgba !== rgba } }),
  }
}

/** 겹친 두 영역이 같은 줄을 읽었으면 한 번만 남긴다. 영역 변에 잘린 조각보다 줄을 다 덮은 쪽을, 둘 다 덮으면 넓은 영역의 것을 둔다(도장 그림이 그
 *  아래 표의 칸을 가져가면 행이 끊긴다). 어느 쪽도 다 덮지 못하면 둘 다 둔다 */
function dropRereadLines(chosen: Array<{ r: Region; own: OcrItem[] }>, scale: number): void {
  const area = ({ r }: { r: Region }) => (r.x2 - r.x1) * (r.y2 - r.y1), wide = [...chosen].sort((a, b) => area(b) - area(a))
  const cut = (it: OcrItem, r: Region) => Math.min(it.x - r.x1 * scale, r.x2 * scale - it.x - it.w) < it.h * 0.1
  for (const [k, c] of wide.entries()) for (const p of wide.slice(0, k)) {
    const over = p.r.x1 < c.r.x2 && c.r.x1 < p.r.x2 && p.r.y1 < c.r.y2 && c.r.y1 < p.r.y2
    c.own = c.own.filter(it => !p.own.some(o => o === it || over && covers(o, it) && !(cut(o, p.r) && !cut(it, c.r) && covers(it, o))))
    if (over) p.own = p.own.filter(o => !c.own.some(it => covers(it, o)))
  }
}

type Sharp = (input: Uint8Array, opts: { raw: { width: number; height: number; channels: number } }) => { png(): { toBuffer(): Promise<Buffer> } }

async function rasterPng({ rgba, width, height }: Raster): Promise<Uint8Array> {
  const mod = await tryImport("sharp", () => import("sharp") as unknown as Promise<{ default?: Sharp } & Sharp>, "OCR"), sharp: Sharp = typeof mod === "function" ? mod : (mod as { default?: Sharp }).default ?? mod
  return new Uint8Array(await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer())
}

/** 사용자 프로바이더 — PNG 로 넘기고 받은 글을 문단 하나로. 텍스트층이 멀쩡한 쪽은 그림 영역마다 잘라 넘기고 그 영역 상자를 단다 —
 *  그림 영역 병합은 영역 안 상자가 있는 블록만 받는다(#225) */
async function readByProvider(ocr: OcrProvider, page: Raster, pageNo: number, pdfH: number, regions?: Region[], filter?: WatermarkFilter): Promise<IRBlock[]> {
  const parts: Array<Raster & { bbox?: IRBlock["bbox"] }> = regions
    ? regions.flatMap(r => {
        const cut = cropRegion(page, pdfH, page.height / pdfH, r)
        return cut ? [{ ...cut, bbox: { page: pageNo, x: r.x1, y: r.y1, width: r.x2 - r.x1, height: r.y2 - r.y1 } }] : []
      })
    : [{ ...page, rgba: filter?.apply(page.rgba, page.width, page.height, "provider") ?? page.rgba }]
  const blocks: IRBlock[] = []
  for (const { rgba, width, height, bbox } of parts) {
    const text = (await ocr(await rasterPng({ rgba, width, height }), pageNo, "image/png", regions ? "image" : "page")).trim()
    if (text) blocks.push({ type: "paragraph", text: ocrIrText(text), pageNumber: pageNo, ...(bbox && { bbox }) })
  }
  return blocks
}

/**
 * OCR 하지 않은 페이지의 래스터(pageImages) — OCR 과 같은 배율로 렌더링만 한다. 렌더링하기 전에 페이지 크기로 픽셀 예산을 잡아
 * (PageImageSink.reserve) 상한을 넘긴 뒤로는 렌더링하지 않고, 페이지마다 OCR 과 같은 제한 시간을 건다(pdfium 렌더링·PNG 인코딩은
 * 동기라 도중에 끊지는 못한다). 렌더링하지 못한 페이지는 경고하고 넘어간다
 */
export async function renderPdfPageImages(buffer: ArrayBuffer, pages: number[], out: PageImageSink, warnings: ParseWarning[]): Promise<void> {
  if (!pages.length) return
  await withPdf(await loadPdfium(), buffer, async doc => {
    const count = doc.getPageCount()
    for (const pageNo of pages.filter(p => p >= 1 && p <= count)) {
      try {
        const page = doc.getPage(pageNo - 1), { originalWidth: w, originalHeight: h } = page.getOriginalSize(), { scale } = renderScale(w, h)
        if (!out.reserve(Math.ceil(w * scale) * Math.ceil(h * scale))) continue
        // 받은 뒤에 담는다 — 제한 시간을 넘겨 버린 페이지가 뒤늦게 끝나도 섞이지 않는다 (runPdfOcr 의 줄과 같은 규칙)
        const image = page.render({ scale, render: retainPdfiumRgba }).then(({ data, width, height }) => out.encode(pageNo, { data, width, height }))
        out.push(await withPageTimeout(image, PAGE_TIMEOUT_MS, `pageImages 페이지 ${pageNo} 타임아웃 (${PAGE_TIMEOUT_MS / 1000}초)`))
      } catch (e) {
        warnings.push({ page: pageNo, message: `페이지 ${pageNo} pageImages 생략: ${reason(e)}`, code: "SKIPPED_IMAGE" })
      }
    }
  })
}

/** a 가 같은 높이의 b 를 다 덮는다 — 같은 글줄을 따로 읽은 것. 양 끝 여유는 가장 좁은 숫자 "1" 보다 좁다("2,34" 는 "2,345" 를 덮지 않는다) */
function covers(a: OcrItem, b: OcrItem): boolean {
  const h = Math.min(a.h, b.h), slack = h * 0.2, lap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  return lap * 2 > b.w && a.x <= b.x + slack && a.x + a.w >= b.x + b.w - slack && Math.abs(a.y + a.h / 2 - b.y - b.h / 2) <= h / 2
}

/** 2×2 평균 축소 (RGBA) */
function halve({ rgba: src, width: w, height: h }: Raster): Raster {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = ((2 * y) * w + 2 * x) * 4, b = a + w * 4, o = (y * W + x) * 4
    for (let c = 0; c < 4; c++) out[o + c] = (src[a + c] + src[a + 4 + c] + src[b + c] + src[b + 4 + c] + 2) >> 2
  }
  return { rgba: out, width: W, height: H }
}

/** 쪽 래스터(배율 scale, 위가 0)에서 PDF 좌표(pt, 아래가 0) 영역을 잘라 낸다. 16px 미만이면 null */
function cropRegion({ rgba, width, height }: Raster, pdfH: number, scale: number, r: Region): (Raster & { x0: number; y0: number }) | null {
  const x0 = Math.max(0, Math.floor(r.x1 * scale)), y0 = Math.max(0, Math.floor((pdfH - r.y2) * scale))
  const w = Math.min(width, Math.ceil(r.x2 * scale)) - x0, h = Math.min(height, Math.ceil((pdfH - r.y1) * scale)) - y0
  if (w < 16 || h < 16) return null
  const crop = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) crop.set(rgba.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x0 + w) * 4), y * w * 4)
  return { rgba: crop, width: w, height: h, x0, y0 }
}

/** 가로 x1~x2 의 가운데 5분의 3이 비었는지. 양 끝은 이웃 글자가 걸칠 수 있어 뺀다 */
function isBlankSpan({ rgba, width, height }: Raster, x1: number, x2: number): boolean {
  const from = Math.max(0, Math.ceil(x1 + (x2 - x1) / 5)), to = Math.min(width, Math.floor(x2 - (x2 - x1) / 5)), span = new Uint8Array(Math.max(0, to - from) * height * 4)
  for (let y = 0; y < height && to > from; y++) span.set(rgba.subarray((y * width + from) * 4, (y * width + to) * 4), y * (to - from) * 4)
  return span.length > 0 && isBlankRgba(span)
}

const inRegion = (it: OcrItem, r: Region, scale: number, h: number): boolean => {
  const cx = (it.x + it.w / 2) / scale, cy = h - (it.y + it.h / 2) / scale
  return cx >= r.x1 && cx <= r.x2 && cy >= r.y1 && cy <= r.y2
}

/** 그림 영역만 쓸 쪽을 읽고 영역마다 쓸 글줄을 고른다. 그림 속 글은 작다(차트 눈금·범례 6~8pt) — 영역만 두 배로(twice) 다시 읽어 글자 수로
 *  가중한 평균 신뢰도가 높은 쪽을 쓴다 */
async function readRegions(engine: PageRecognizer, config: Readonly<BuiltinOcrConfig>, page: UprightPage, regions: Region[], pdfH: number, twice?: Raster) {
  return settled(async slack => {
    const read = await readUpright(engine, config, { ...page, slack }), { items, scale, tuning } = read, chosen: Array<{ r: Region; reread: boolean; own: OcrItem[] }> = []
    for (const r of regions) {
      const own = items.filter(it => inRegion(it, r, scale, pdfH)), stats: OcrPageStats = { droppedLowConf: 0 }
      const near = twice ? await settled(limit => closerRead(twice, pdfH, scale * 2, r, engine, { ...tuning, slack: limit }, stats), slack) : []
      const reread = near.length > 0 && aboveMean(meanConfidence(near), meanConfidence(own), { items: near, stats }, { items: own, stats: read.stats })
      chosen.push({ r, reread, own: reread ? near : own })
    }
    return { read, chosen }
  })
}

/** 그림 영역 하나를 두 배 래스터에서 잘라 인식한 글줄 — 좌표는 쪽 배율 래스터 기준으로 되돌린다 */
async function closerRead(page: Raster, pdfH: number, scale: number, r: Region, engine: PageRecognizer, tuning: Readonly<OcrTuning>, stats: OcrPageStats): Promise<OcrItem[]> {
  const cut = cropRegion(page, pdfH, scale, r)
  if (!cut) return []
  const { rgba, width, height, x0, y0 } = cut
  // 글 한 줄 띠(가로가 높이 6배 이상)만 — 큰 그림(손글씨 판서 사진, ODL 106)까지 늘리면 잡음 글이 달라졌다
  if (width >= height * 6) stretchFaintCrop(rgba)
  const half = (b: { x: number; y: number; w: number; h: number }) => ({ x: (b.x + x0) / 2, y: (b.y + y0) / 2, w: b.w / 2, h: b.h / 2 })
  return (await engine.recognizePage(rgba, width, height, stats, tuning)).map(it => {
    const placed = { ...it, ...half(it), ...(it.chars && { chars: it.chars.map(c => ({ ...c, box: half(c.box) })) }) }
    copyOcrTextGaps(it, placed, 0.5, x0 / 2)
    return placed
  })
}

async function retainPdfiumRgba({ data }: { data: Uint8Array }): Promise<Uint8Array> {
  // pdfium 은 RGBA 를 넘긴다. 2.1.12 이전의 WASM 힙 뷰는 렌더 콜백 안에서 복사해야 한다.
  return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : new Uint8Array(data)
}

function swapRedBlue(data: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    const red = data[i]
    data[i] = data[i + 2]
    data[i + 2] = red
  }
}
