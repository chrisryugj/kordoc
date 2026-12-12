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
import { renderHwpxPages } from "./svg-render.js"
import { renderHwp5Pages } from "./hwp5-scene.js"
import { hwpToHwpxWithWarnings } from "../hwp5/to-hwpx/index.js"
import { openHwp5Container, readHwp5SectionRecords, readHwp5SectionStreams } from "../hwp5/parser.js"
import { isHwp5TableCtrl } from "../hwp5/table-ids.js"
import { TAG_SHAPE_COMPONENT_PICTURE } from "../hwp5/record.js"
import JSZip from "jszip"
import type { HwpxPagesResult } from "./svg-render.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import type { RenderScene, RenderSourceFormat } from "./scene.js"
import { renderSceneToHtml } from "./html.js"
import { rasterizePageSvg } from "./rasterize.js"
import { renderHtmlToPdf } from "./pdf.js"
import { MAX_PIXELS } from "../image/transcode.js"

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
  let conv: { hwpx: Uint8Array; warnings: string[] } | null = null
  try { conv = await hwpxLikeAdapter(buffer, options?.password) } catch { conv = null }
  if (conv) {
    try {
      const r = await renderHwpxPages(conv.hwpx, { ...options, password: undefined }, select)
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
 * HWP → HWPX 사본과 변환 경고. 표·그림 수가 레코드와 같을 때만 쓴다(변환이 빠뜨린 개체가 있으면 null → 어댑터).
 * 표 id 는 어댑터·파서와 같은 `t{문서 순번}` 으로 바꾼다 — 표 영역 sourceId 로 파서 IRTable 과 맞추는 쪽(extractTables)이 그대로 돈다
 */
async function hwpxLikeAdapter(buffer: ArrayBuffer, password?: string): Promise<{ hwpx: Uint8Array; warnings: string[] } | null> {
  const c = openHwp5Container(Buffer.from(new Uint8Array(buffer)), password ? { password } : undefined)
  const secs = readHwp5SectionRecords(c, readHwp5SectionStreams(c), [])
  let tables = 0, pics = 0
  for (const recs of secs) for (const r of recs ?? []) { if (isHwp5TableCtrl(r)) tables++; else if (r.tagId === TAG_SHAPE_COMPONENT_PICTURE) pics++ }
  const conv = await hwpToHwpxWithWarnings(new Uint8Array(buffer), password ? { password } : undefined)
  const zip = await JSZip.loadAsync(conv.data)
  const names = Object.keys(zip.files).filter(n => /^Contents\/section\d+\.xml$/.test(n)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
  const xmls = await Promise.all(names.map(n => zip.file(n)!.async("string")))
  // 레코드에는 구역 정의 안 바탕쪽 개체도 들었다 — 변환본은 바탕쪽을 masterpageN.xml 로 따로 두므로 함께 센다
  // (바탕쪽에 그림·표가 있는 문서 둘이 구역 XML 만 세어 모자라 어댑터로 빠졌다: 편람 389쪽·교재 끝 빈 구역 쪽 빠짐, 한컴 PDF 384·46쪽)
  const masterNames = Object.keys(zip.files).filter(n => /^Contents\/masterpage\d+\.xml$/.test(n))
  const masters = new Map(await Promise.all(masterNames.map(async n => [n.replace(/^Contents\/|\.xml$/g, ""), await zip.file(n)!.async("string")] as const)))
  const count = (re: RegExp) => [...xmls, ...masters.values()].reduce((n, x) => n + (x.match(re)?.length ?? 0), 0)
  if (count(/<hp:tbl\b/g) !== tables || count(/<hp:pic\b/g) < pics) return null
  // 레코드 순서대로 번호 — 구역마다 그 구역 정의의 바탕쪽 표가 먼저, 본문 표가 뒤(파서·어댑터 indexHwp5Tables 와 같다)
  let k = 0
  const renumber = (xml: string): string => xml.replace(/<hp:tbl\b([^>]*)>/g, (_m, a: string) => `<hp:tbl${a.replace(/\sid="[^"]*"/, "")} id="t${++k}">`)
  const done = new Set<string>()
  names.forEach((n, i) => {
    for (const m of xmls[i].matchAll(/<hp:masterPage idRef="([^"]+)"/g)) {
      const mx = masters.get(m[1])
      if (mx === undefined || done.has(m[1])) continue
      done.add(m[1])
      zip.file(`Contents/${m[1]}.xml`, Buffer.from(renumber(mx), "utf8"))
    }
    // 바이트로 넘긴다: JSZip 은 문자열을 16KB 조각마다 따로 UTF-8 로 바꿔 경계의 대리 쌍이 U+FFFD 로 깨졌다
    zip.file(n, Buffer.from(renumber(xmls[i]), "utf8"))
  })
  return { hwpx: new Uint8Array(await zip.generateAsync({ type: "uint8array" })), warnings: conv.warnings.map(w => w.message) }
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

/**
 * 한 문서(레이아웃 HTML·PDF)에 함께 싣는 선택 쪽 SVG. 쪽은 그림 심볼 없이 #binN 참조만 두고 심볼·defs 는 defs 로 한 번만 싣는다.
 * 쪽마다 독립 SVG 를 차례로 넣으면 그림 data URL 을 쪽 수만큼 되실어 30MB 그림을 20쪽에서 쓰는 문서가 RangeError(문자열 상한)였다
 */
async function renderSharedPages(input: RenderInput, options: SceneRenderOptions): Promise<SceneRenderResult & { defs: string }> {
  const select = pageSelect(options)
  let chosen: Set<number> | undefined
  // 선택만 받아 두고 독립 쪽 SVG 는 만들지 않는다(조립은 아래에서 한 번에)
  const r = await renderPages(input, options, pageCount => { chosen = select?.(pageCount); return new Set() })
  const { svgs, defs } = r.sharedPageSvgs(chosen ? [...chosen].sort((a, b) => a - b) : r.scene.pages.map(p => p.page))
  return { scene: r.scene, pageSvgs: svgs, defs }
}

/** 한 번 조판한 문서 — 쪽 SVG 는 부를 때 조립한다(미리보기처럼 쪽을 차례로 넘기는 쓰임) */
export interface LaidOutDocument {
  scene: RenderScene
  /** 1-based 쪽의 standalone SVG. 없는 쪽은 undefined */
  pageSvg(page: number): string | undefined
}

/**
 * 문서를 한 번 조판해 두고 쪽 SVG 를 그때그때 꺼낸다. renderDocumentToScene 은 부를 때마다 문서 전체를 다시 조판하므로
 * 쪽을 몇 장씩 나눠 그리는 미리보기는 이것을 들고 있는다(쪽 버퍼·그림 원본은 이미 메모리에 있어 조립만 한다. 그림 data URI 는
 * 꺼내는 쪽이 쓰는 그림만 그때 만든다).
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
  const shared = options.format === "html" || options.format === "pdf" ? await renderSharedPages(input, options) : undefined
  const { scene, pageSvgs } = shared ?? await renderDocumentToScene(input, options)
  const pageNos = [...pageSvgs.keys()].sort((a, b) => a - b)
  const sizeOf = (n: number) => scene.pages.find(p => p.page === n)!
  const assets: RenderAsset[] = []
  switch (options.format) {
    case "svg":
      for (const n of pageNos) { const p = sizeOf(n); assets.push({ format: "svg", page: n, data: pageSvgs.get(n)!, width: p.width, height: p.height, mimeType: "image/svg+xml" }) }
      break
    case "html":
      assets.push({ format: "html", data: renderSceneToHtml(scene, pageSvgs, { title: options.title, defs: shared?.defs }), mimeType: "text/html" })
      break
    case "png":
    case "jpeg":
      for (const n of pageNos) {
        const p = sizeOf(n)
        const r = await rasterizePageSvg(pageSvgs.get(n)!, p.width, p.height, { format: options.format, maxWidthPx: options.maxWidthPx, quality: options.quality })
        assets.push({ format: options.format, page: n, data: r.data, width: r.widthPx, height: r.heightPx, scale: r.scale, mimeType: r.mimeType })
      }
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
