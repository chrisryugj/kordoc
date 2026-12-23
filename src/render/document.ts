/**
 * 통합 문서 렌더 API (#75 Task 3·8) — 입력(경로/버퍼) → 포맷 감지 → 어댑터 → RenderScene + 페이지 SVG
 * → SVG/HTML/PNG/JPEG/PDF 자산. 다운스트림은 RenderScene 만 알면 된다.
 *
 *   hwpx → HWPX 어댑터(svg-render, 조판 캐시 재생·reflow 폴백)
 *   hwp  → HWP5 어댑터(hwp5-scene: 레코드 → 동형 section DOM → 같은 렌더러)
 *   기타 → 미지원
 */

import { readInputFile } from "../shared/input-file.js"
import { detectFormat, detectZipFormat } from "../detect.js"
import { KordocError, toArrayBuffer } from "../utils.js"
import { parsePageRange, pageRangeError } from "../page-range.js"
import { renderHwpxPages, renderHwpxPartsPages } from "./svg-render.js"
import { renderHwp5Pages } from "./hwp5-scene.js"
import { PageProbe, type ProbeSize } from "./page-probe.js"
import { hwpToHwpxParts } from "../hwp5/to-hwpx/index.js"
import type { HwpxPart } from "../hwp5/to-hwpx/zip-out.js"
import { MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES } from "../hwpx/parser-shared.js"
import type { HwpxPagesResult, HwpxPartReader } from "./svg-render.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import type { RenderScene, RenderSourceFormat } from "./scene.js"
import { renderSceneToHtml } from "./html.js"
import { rasterizePageSvg } from "./rasterize.js"
import type { SvgImageCache } from "./raster-images.js"
import { renderHtmlToPdf } from "./pdf.js"
import { MAX_PIXELS } from "../image/transcode.js"
import { plainImage } from "../image/packed.js"

export type RenderFormat = "svg" | "html" | "png" | "jpeg" | "pdf"

export interface SceneRenderOptions {
  /** 1-based 페이지 선택 — [2,3] 또는 "1-3,7". 미지정이면 전 페이지 */
  pages?: number[] | string
  /** 조판 캐시 없는 HWPX 를 순수 TS 조판으로 렌더 (기본 true — 캐시가 있으면 무시) */
  reflow?: boolean
  /** 암호로 보호된 HWP5·HWPX 열기 암호 */
  password?: string
  reflowMode?: WrapMode
  highlights?: string[]
  maxImageBytes?: number
  /** 이미지 1장의 머리에 적힌 화소 수 상한(넘으면 빼고 경고). renderDocument 의 PNG·JPEG·PDF 는 기본 MAX_PIXELS(3,600만) */
  maxImagePixels?: number
}

export interface SceneRenderResult {
  scene: RenderScene
  /** 선택된 페이지의 standalone SVG (페이지 로컬 좌표) */
  pageSvgs: Map<number, string>
}

export interface RenderDocumentOptions extends SceneRenderOptions {
  format: RenderFormat
  /** 래스터 출력 최대 폭 px */
  maxWidthPx?: number
  /** JPEG 품질 */
  quality?: number
  /** PDF 용 Chromium 실행 파일 */
  browserExecutablePath?: string
  /** HTML/PDF 문서 제목 */
  title?: string
}

export interface RenderAsset {
  format: RenderFormat
  /** 페이지 단위 산출은 page, 문서 단위(HTML/PDF)는 없음 */
  page?: number
  data: string | Buffer
  /** 픽셀(래스터) 또는 pt(SVG) */
  width?: number
  height?: number
  /** 래스터 pt→px 실배율 */
  scale?: number
  mimeType?: string
}

export interface RenderDocumentResult {
  scene: RenderScene
  assets: RenderAsset[]
}

export type RenderInput = string | ArrayBuffer | Buffer | Uint8Array

async function loadBuffer(input: RenderInput): Promise<ArrayBuffer> {
  if (typeof input === "string") {
    try {
      return toArrayBuffer(await readInputFile(input))
    } catch (err) {
      const code = err instanceof Error && "code" in err ? (err as NodeJS.ErrnoException).code : undefined
      throw new KordocError(code === "ENOENT" ? `파일을 찾을 수 없습니다: ${input}` : err instanceof KordocError ? `파일 읽기 실패: ${input} (${err.message})` : `파일 읽기 실패: ${input}`)
    }
  }
  if (Buffer.isBuffer(input)) return toArrayBuffer(input)
  if (input instanceof Uint8Array) return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer
  return input
}

/** 입력 포맷 → 렌더 어댑터 종류 (hwpx | hwp). OLE2 는 HWP5 로 본다 — 세부 판정(HWP3·암호)은 어댑터가 */
async function sourceFormatOf(buffer: ArrayBuffer): Promise<RenderSourceFormat> {
  const format = detectFormat(buffer)
  if (format === "hwpx") {
    const zip = await detectZipFormat(buffer)
    if (zip === "hwpx" || zip === "unknown") return "hwpx"
    throw new KordocError(`렌더 미지원 형식(${zip}) — 레이아웃 렌더는 HWPX·HWP 만 지원합니다`)
  }
  if (format === "hwp") return "hwp"
  throw new KordocError(`렌더 미지원 형식(${format}) — 레이아웃 렌더는 HWPX·HWP 만 지원합니다`)
}

type PageSelect = (pageCount: number) => Set<number>

/**
 * HWP5 는 HWPX 로 바꿔(hwpToHwpx) HWPX 조판으로 그린다 — 레코드 어댑터(renderHwp5Pages)보다 한컴 PDF 쪽 수에 가깝다
 * (한컴 PDF 짝 HWP 1,172개: HWPX 로 1,158 · 어댑터 1,145. 2단 시험지 5개는 어댑터가 오른쪽 단을 새 쪽으로 못 세 절반 쪽이었다).
 * 바꾸지 못하는 문서(손상·변환 미지원)는 어댑터로 그린다. 장면 형식은 "hwp" 그대로
 */
async function renderHwp(buffer: ArrayBuffer, options: Parameters<typeof renderHwp5Pages>[1], select?: PageSelect): Promise<HwpxPagesResult> {
  let conv: { src: HwpxPartReader; warnings: string[] } | null = null
  try { conv = await hwpxLikeAdapter(buffer, options?.password) } catch { conv = null }
  if (conv) {
    try {
      const r = await renderHwpxPartsPages(conv.src, { ...options, password: undefined }, select)
      r.scene.format = "hwp"
      // 변환에서 빠진 내용(읽지 못한 구역 등)도 렌더 경고로 알린다
      r.scene.warnings.unshift(...conv.warnings)
      return r
    } catch (err) {
      // 고른 쪽이 없다는 오류는 어댑터로도 같다 — 그대로
      // SVG 그리기 상한도 어댑터로 다시 그리면 같은 양을 또 쌓는다
      if (err instanceof KordocError && /선택한 페이지가 없습니다|SVG 그리기 총량/.test(err.message)) throw err
    }
  }
  return renderHwp5Pages(buffer, options, select)
}

/**
 * 파서 reflowPages: 문서를 렌더러로 다시 짜 그리며 문단 줄·개체를 그린 쪽을 모은다(page-probe.ts, 쪽 SVG 는 조립하지 않는다).
 * HWP 는 renderHwp 와 같은 길(HWPX 로 바꿔 그리고, 못 바꾸거나 못 그리면 레코드 어댑터)이다. adapter 면 바로 레코드 어댑터로 그린다
 * (변환본이 문단 하나를 둘로 나눠 레코드 자리로 되돌릴 수 없을 때). 그리지 못하면 null, 쪽 상한(MAX_PROBE_PAGES)·시각 deadline(performance.now
 * 기준)에 닿으면 stopped 인 기록. maxSize 는 HWPX 만 본다(HWP 는 파서가 HWPX 로 바꾸기 전에 잰다, hwp5ProbeSize).
 * knownSizes 는 파서가 제 DOM 으로 센 구역 크기(파트 이름별): 그 구역은 렌더러가 DOM 을 짓기 전에 maxSize 를 본다
 */
export async function probeRenderedPages(buffer: ArrayBuffer, source: "hwp" | "hwpx", password?: string, adapter = false, deadline = Number.POSITIVE_INFINITY, maxSize?: ProbeSize, knownSizes?: ReadonlyMap<string, ProbeSize>): Promise<PageProbe | null> {
  const none = (): Set<number> => new Set()
  try {
    if (source === "hwpx") {
      const probe = new PageProbe(false, deadline, maxSize, knownSizes)
      try {
        await renderHwpxPages(buffer, { reflow: true, password, probe }, none)
      } catch (err) {
        if (!probe.stopped) throw err
      }
      return probe
    }
    let conv: { src: HwpxPartReader } | null = null
    if (!adapter) try { conv = await hwpxLikeAdapter(buffer, password) } catch { conv = null }
    if (conv) {
      const probe = new PageProbe(true, deadline)
      try {
        await renderHwpxPartsPages(conv.src, { reflow: true, probe }, none)
        return probe
      } catch {
        // 상한에 닿았으면 어댑터로 그려도 같다
        if (probe.stopped) return probe
      }
    }
    const probe = new PageProbe(true, deadline)
    probe.viaAdapter = true
    try {
      renderHwp5Pages(buffer, { reflow: true, password, probe }, none)
    } catch (err) {
      if (!probe.stopped) throw err
    }
    return probe
  } catch {
    return null
  }
}

/**
 * 표 태그마다 새 id 를 준다. tracked 면 변경 추적으로 지운 구간의 표는 그대로 둔다: 최종본(BodyText)에 없어 파서 표 순번에 들지 않는다.
 * 지움 깊이는 이야기(subList)마다 따로 구하고, 지운 개체 안은 모두 지운 것이다(para-model.ts prepareDeletedRanges 와 같다)
 */
function numberTables(xml: string, tracked: boolean, next: () => number): string {
  const id = (attrs: string): string => `<hp:tbl${attrs.replace(/\sid="[^"]*"/, "")} id="t${next()}">`
  if (!tracked) return xml.replace(/<hp:tbl\b([^>]*)>/g, (_m, a: string) => id(a))
  const depth = [0]
  return xml.replace(/<(\/?)hp:(subList|deleteBegin|deleteEnd|tbl)\b([^>]*)>/g, (m, close: string, tag: string, a: string) => {
    const now = depth[depth.length - 1]
    if (tag === "tbl") return close || now ? m : id(a)
    if (tag === "deleteBegin") depth[depth.length - 1]++
    else if (tag === "deleteEnd") depth[depth.length - 1] = Math.max(0, now - 1)
    else if (close) depth.pop()
    else if (!a.endsWith("/")) depth.push(now ? Infinity : 0)
    return m
  })
}

/** 변환본 구역 XML 의 첫 문단이 변경 추적으로 앞 구역에 합쳐진 문단(merged="1")이면 그 구역 문단을 앞 구역 XML 끝으로 옮긴다. 파서가 읽는 최종본(BodyText)도 한 구역이다 */
function joinSections(names: string[], xmls: string[]): void {
  for (let i = 1; i < xmls.length;) {
    const at = xmls[i].indexOf("<hp:p "), end = xmls[i].lastIndexOf("</hs:sec>"), prevEnd = xmls[i - 1].lastIndexOf("</hs:sec>")
    if (at < 0 || end < at || prevEnd < 0 || !/^<hp:p [^>]*\bmerged="1"/.test(xmls[i].slice(at, at + 400))) { i++; continue }
    xmls[i - 1] = xmls[i - 1].slice(0, prevEnd) + xmls[i].slice(at, end) + "</hs:sec>"
    names.splice(i, 1)
    xmls.splice(i, 1)
  }
}

/**
 * HWP → HWPX 사본과 변환 경고. 표·그림 수가 레코드와 같을 때만 쓴다(변환이 빠뜨린 개체가 있으면 null → 어댑터).
 * 표 id 는 어댑터·파서와 같은 `t{문서 순번}` 으로 바꾼다 — 표 영역 sourceId 로 파서 IRTable 과 맞추는 쪽(extractTables)이 그대로 돈다
 */
async function hwpxLikeAdapter(buffer: ArrayBuffer, password?: string): Promise<{ src: HwpxPartReader; warnings: string[] } | null> {
  // 변환본은 ZIP 으로 묶지 않고 파트로 받는다. 레코드의 표·그림 수도 변환이 센다(컨테이너를 한 번 더 열지 않는다)
  // 그림 파트는 렌더가 읽을 때 푼다(쓰지 않는 그림은 풀지 않는다)
  const conv = hwpToHwpxParts(new Uint8Array(buffer), password ? { password } : undefined, true, true)
  const { tables, pictures: pics } = conv.objects!
  const xmlOf = (n: string): string => conv.parts.get(n)!.data as string
  const names = [...conv.parts.keys()].filter(n => /^Contents\/section\d+\.xml$/.test(n)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
  const xmls = names.map(xmlOf), tracked = !!conv.tracked
  if (tracked) {
    const all = [...names]
    joinSections(names, xmls)
    for (const n of all) if (!names.includes(n)) conv.parts.delete(n)
  }
  // 레코드에는 구역 정의 안 바탕쪽 개체도 들었다 — 변환본은 바탕쪽을 masterpageN.xml 로 따로 두므로 함께 센다
  // (바탕쪽에 그림·표가 있는 문서 둘이 구역 XML 만 세어 모자라 어댑터로 빠졌다: 편람 389쪽·교재 끝 빈 구역 쪽 빠짐, 한컴 PDF 384·46쪽)
  const masterNames = [...conv.parts.keys()].filter(n => /^Contents\/masterpage\d+\.xml$/.test(n))
  const masters = new Map(masterNames.map(n => [n.replace(/^Contents\/|\.xml$/g, ""), xmlOf(n)] as const))
  const count = (re: RegExp) => [...xmls, ...masters.values()].reduce((n, x) => n + (x.match(re)?.length ?? 0), 0)
  let live = 0
  if (tracked) for (const x of [...xmls, ...masters.values()]) numberTables(x, true, () => ++live)
  else live = count(/<hp:tbl\b/g)
  if (live !== tables || count(/<hp:pic\b/g) < pics) return null
  // 레코드 순서대로 번호 — 구역마다 그 구역 정의의 바탕쪽 표가 먼저, 본문 표가 뒤(파서·어댑터 indexHwp5Tables 와 같다)
  let k = 0
  const renumber = (xml: string): string => numberTables(xml, tracked, () => ++k)
  const done = new Set<string>()
  names.forEach((n, i) => {
    for (const m of xmls[i].matchAll(/<hp:masterPage idRef="([^"]+)"/g)) {
      const mx = masters.get(m[1])
      if (mx === undefined || done.has(m[1])) continue
      done.add(m[1])
      conv.parts.set(`Contents/${m[1]}.xml`, { data: renumber(mx) })
    }
    conv.parts.set(n, { data: renumber(xmls[i]) })
  })
  // 파트를 ZIP 객체에 넣지 않고 그대로 렌더에 넘긴다. 묶은 사본을 렌더가 열 때 걸던 ZIP 상한(항목 수: 폴더 항목 포함·크기)을 건다:
  // 넘으면 레코드 어댑터로. 그림 파트는 렌더가 쓰는 것만 푸므로 압축 크기로 센다(렌더가 그림마다·합계 상한을 따로 건다)
  const folders = new Set<string>()
  let total = 0
  for (const [name, p] of conv.parts) {
    for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) folders.add(name.slice(0, at + 1))
    total += p.packed ?? (typeof p.data === "string" ? Buffer.byteLength(p.data, "utf8") : p.data.length)
  }
  if (conv.parts.size + folders.size > MAX_ZIP_ENTRIES || total > MAX_DECOMPRESS_SIZE) return null
  return { src: partsReader(conv.parts), warnings: conv.warnings.map(w => w.message) }
}

/**
 * HWP 변환본 파트 → 렌더 파트 읽기. 글은 문자열 그대로, 그림은 압축된 채로 준다(ZIP 객체에 넣고 다시 읽으면 한 벌씩 더 쥐었다)
 */
function partsReader(parts: Map<string, HwpxPart>): HwpxPartReader {
  return {
    names: [...parts.keys()],
    // 묶은 사본은 글을 UTF-8 로 담았다 읽어 짝 없는 대리 문자가 U+FFFD 였다: 같게
    text: async name => {
      const d = parts.get(name)!.data
      return typeof d === "string" ? (d as string & { toWellFormed(): string }).toWellFormed() : Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString("utf8")
    },
    image: name => {
      const p = parts.get(name)!
      return p.image ?? plainImage(typeof p.data === "string" ? Buffer.from(p.data, "utf8") : p.data)
    },
  }
}

/**
 * 문서 → RenderScene + 선택 페이지 SVG. 페이지 선택은 조립 단계에서 걸러 비선택 페이지의 SVG 문자열을 만들지 않는다.
 * 선택 결과가 비면(범위 밖) KordocError.
 */
export async function renderDocumentToScene(input: RenderInput, options: SceneRenderOptions = {}): Promise<SceneRenderResult> {
  const { scene, pageSvgs } = await renderPages(input, options, pageSelect(options))
  return { scene, pageSvgs }
}

/** options.pages → 쪽 선택(선택 결과가 비면 KordocError). 없으면 전 쪽(undefined) */
function pageSelect(options: SceneRenderOptions): PageSelect | undefined {
  // 읽지 못한 쪽 범위 조각은 렌더 전에 거절한다
  const bad = pageRangeError(options.pages)
  if (bad) throw new KordocError(bad)
  return options.pages !== undefined
    ? (pageCount: number) => {
      const set = parsePageRange(options.pages!, pageCount)
      if (set.size === 0) throw new KordocError(`선택한 페이지가 없습니다 — 문서는 ${pageCount}쪽 (pages: ${JSON.stringify(options.pages)})`)
      return set
    }
    : undefined
}

async function renderPages(input: RenderInput, options: SceneRenderOptions, select?: PageSelect): Promise<HwpxPagesResult> {
  const buffer = await loadBuffer(input)
  const source = await sourceFormatOf(buffer)
  const renderOptions = { reflow: options.reflow ?? true, reflowMode: options.reflowMode, highlights: options.highlights, maxImageBytes: options.maxImageBytes, maxImagePixels: options.maxImagePixels }
  return source === "hwp"
    ? await renderHwp(buffer, { ...renderOptions, password: options.password }, select)
    : await renderHwpxPages(buffer, { ...renderOptions, password: options.password }, select)
}

/** 조판만 하고 고른 쪽 번호를 낸다. 쪽 SVG 는 부르는 쪽이 한 장씩(래스터) 또는 한 번에(HTML·PDF) 조립한다 */
export async function layoutPages(input: RenderInput, options: SceneRenderOptions): Promise<{ r: HwpxPagesResult; pages: number[] }> {
  const select = pageSelect(options)
  let chosen: Set<number> | undefined
  const r = await renderPages(input, options, pageCount => { chosen = select?.(pageCount); return new Set() })
  return { r, pages: chosen ? [...chosen].sort((a, b) => a - b) : r.scene.pages.map(p => p.page) }
}

/**
 * 한 문서(레이아웃 HTML·PDF)에 함께 싣는 선택 쪽 SVG. 쪽은 그림 심볼 없이 #binN 참조만 두고 심볼·defs 는 defs 로 한 번만 싣는다.
 * 쪽마다 독립 SVG 를 차례로 넣으면 그림 data URL 을 쪽 수만큼 되실어 30MB 그림을 20쪽에서 쓰는 문서가 RangeError(문자열 상한)였다
 */
async function renderSharedPages(input: RenderInput, options: SceneRenderOptions): Promise<SceneRenderResult & { defs: string }> {
  const { r, pages } = await layoutPages(input, options)
  const { svgs, defs } = r.sharedPageSvgs(pages)
  return { scene: r.scene, pageSvgs: svgs, defs }
}

/** 고른 쪽을 한 장씩 조립해 그리고 놓는다. 쪽 SVG 를 다 만들어 두면 고른 쪽 그림의 base64 를 한꺼번에 들고, 내보내는 양의 상한도 함께 썼다 */
async function rasterizePages(input: RenderInput, options: RenderDocumentOptions & { format: "png" | "jpeg" }): Promise<RenderDocumentResult> {
  const { r: { scene, rasterPage }, pages } = await layoutPages(input, options)
  const assets: RenderAsset[] = []
  // 쪽 안 SVG 그림은 문서에 한 번 미리 래스터한다(못 그린 그림은 빼고 장면 경고로)
  const svgImages: SvgImageCache = new Map()
  for (const n of pages) {
    const p = scene.pages[n - 1]
    const r = await rasterizePageSvg(rasterPage(n)!, p.width, p.height, { format: options.format, maxWidthPx: options.maxWidthPx, quality: options.quality, svgImages })
    if (r.warnings) scene.warnings.push(...r.warnings.map(w => `${n}쪽: ${w}`))
    assets.push({ format: options.format, page: n, data: r.data, width: r.widthPx, height: r.heightPx, scale: r.scale, mimeType: r.mimeType })
  }
  return { scene, assets }
}

/**
 * 쪽 SVG 자산. data 는 읽을 때마다 새로 이은 문자열이다. 문자열은 파일에 쓰거나 훑으면 펴진 채로 남아 쪽마다 그림 글을 따로 들고, assets 배열이 그것을
 * 끝까지 붙잡는다: 4MB 머리말 그림이 16,384쪽에 나오는 HWP(10MB)는 힙 3GB 에서 600쪽을 못 넘기고 죽었다
 */
function svgAsset(page: number, width: number, height: number, text: () => string): RenderAsset {
  return {
    format: "svg", page,
    get data() { return text() },
    set data(value) { Object.defineProperty(this, "data", { value, writable: true, enumerable: true, configurable: true }) },
    width, height, mimeType: "image/svg+xml",
  }
}

/** 한 번에 파일로 쓰는 쪽 SVG 글의 합 상한. 코퍼스의 실제 문서는 많아야 145MB(384쪽)다 */
export const MAX_SVG_FILES_LENGTH = 4_000_000_000

/** 쪽 SVG 를 파일로 쓰기 전에 합을 본다: 그림을 쪽마다 되풀이하는 10MB HWP 하나의 합이 85GB 다 */
export function assertSvgFilesSize(assets: RenderAsset[]): void {
  const total = assets.reduce((n, a) => n + (a.format === "svg" ? a.data.length : 0), 0)
  if (total > MAX_SVG_FILES_LENGTH) throw new KordocError(`쪽 SVG ${assets.length}장의 합이 ${(total / 1e9).toFixed(1)}GB 라 쓰지 않았습니다(상한 ${MAX_SVG_FILES_LENGTH / 1e9}GB). 같은 그림이 쪽마다 되풀이되는 문서입니다. 쪽을 나눠 고르거나 그림을 한 번만 싣는 html 로 내세요`)
}

/** 한 번 조판한 문서 — 쪽 SVG 는 부를 때 조립한다(미리보기처럼 쪽을 차례로 넘기는 쓰임) */
export interface LaidOutDocument {
  scene: RenderScene
  /** 1-based 쪽의 standalone SVG. 없는 쪽은 undefined */
  pageSvg(page: number): string | undefined
}

/**
 * 문서를 한 번 조판해 두고 쪽 SVG 를 그때그때 꺼낸다. renderDocumentToScene 은 부를 때마다 문서 전체를 다시 조판하므로
 * 쪽을 몇 장씩 나눠 그리는 미리보기는 이것을 들고 있는다(쪽 버퍼는 이미 메모리에 있어 조립만 한다. 그림은 압축된 채로 들고 있다가
 * 꺼내는 쪽이 쓰는 그림만 그때 푼다).
 */
export async function layoutDocument(input: RenderInput, options: Omit<SceneRenderOptions, "pages"> = {}): Promise<LaidOutDocument> {
  const buffer = await loadBuffer(input)
  const source = await sourceFormatOf(buffer)
  const renderOptions = { reflow: options.reflow ?? true, reflowMode: options.reflowMode, highlights: options.highlights, maxImageBytes: options.maxImageBytes, password: options.password }
  const none = () => new Set<number>()
  const r = source === "hwp" ? await renderHwp(buffer, renderOptions, none) : await renderHwpxPages(buffer, renderOptions, none)
  return { scene: r.scene, pageSvg: r.pageSvg }
}

/** 통합 렌더 — 포맷별 자산. 래스터·PDF 는 선택 페이지만 처리한다 */
export async function renderDocument(input: RenderInput, options: RenderDocumentOptions): Promise<RenderDocumentResult> {
  // PNG·JPEG·PDF 는 그림을 화소대로 푼다(래스터는 이 프로세스, PDF 는 Chromium). 머리에 적힌 화소 수가 PDF 그림 경로와 같은 상한을 넘는 그림은 빼고 경고한다.
  // 20000×20000 1비트 PNG(48KB) 하나로 PNG 렌더 RSS 가 3.6GB 였다. SVG·HTML 은 그림을 풀지 않고 그대로 싣는다
  if ((options.format === "png" || options.format === "jpeg" || options.format === "pdf") && options.maxImagePixels === undefined) options = { ...options, maxImagePixels: MAX_PIXELS }
  if (options.format === "png" || options.format === "jpeg") return rasterizePages(input, { ...options, format: options.format })
  if (options.format === "svg") {
    const { scene, pageSvgs, freshPageSvg } = await renderPages(input, options, pageSelect(options))
    const pageNos = [...pageSvgs.keys()].sort((a, b) => a - b)
    return { scene, assets: pageNos.map(n => svgAsset(n, scene.pages[n - 1].width, scene.pages[n - 1].height, () => freshPageSvg(n)!)) }
  }
  const shared = options.format === "html" || options.format === "pdf" ? await renderSharedPages(input, options) : undefined
  const { scene, pageSvgs } = shared ?? await renderDocumentToScene(input, options)
  const assets: RenderAsset[] = []
  switch (options.format) {
    case "html":
      assets.push({ format: "html", data: renderSceneToHtml(scene, pageSvgs, { title: options.title, defs: shared?.defs }), mimeType: "text/html" })
      break
    case "pdf": {
      const html = renderSceneToHtml(scene, pageSvgs, { title: options.title, defs: shared?.defs })
      assets.push({ format: "pdf", data: await renderHtmlToPdf(html, { browserExecutablePath: options.browserExecutablePath }), mimeType: "application/pdf" })
      break
    }
    default:
      throw new KordocError(`알 수 없는 렌더 포맷: ${String(options.format)} (svg|html|png|jpeg|pdf)`)
  }
  return { scene, assets }
}
