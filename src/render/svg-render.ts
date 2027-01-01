/**
 * 레이아웃 보존 렌더 — HWPX 조판 캐시(lineseg·cellAddr·hp:pos)를 SVG 절대배치로 그린다.
 *
 * 조판 엔진 없음: 한컴이 저장 시 기록한 좌표를 그대로 사용한다. 따라서
 * 한컴(또는 조판 캐시를 기록하는 편집기)에서 저장한 파일만 렌더 가능 —
 * markdownToHwpx 산출물엔 linesegarray가 없어 KordocError를 던진다.
 *
 * 좌표 산식(실측 검증 — .claude/plans/render-poc/findings.md):
 * - 단위 HWPUNIT(1/7200in), pt = /100. 최상위 문단 lineseg = 본문영역 로컬,
 *   셀 문단 = 셀 로컬. PARA 밀어내기 개체 anchor = 호스트vp − (omTop+h+omBottom) 역산.
 * - horzsize는 줄 "영역" 폭(텍스트 폭 아님) — 마지막 줄이 아닌 줄은 원본 줄바꿈에
 *   맞춰 textLength로 고정하고, 마지막 줄만 paraPr 정렬(LEFT 자연폭/CENTER/RIGHT/배분)을 적용.
 * - 좌표 속성엔 uint32로 저장된 음수가 섞여 있다(toInt32 필수).
 * - 표 열은 span 제약 경계 전파로, 행은 rs=1 max + 콘텐츠 초과 성장으로 푼다.
 *
 * 페이지: 최상위 lineseg vertpos는 페이지 로컬(페이지마다 0부터 리셋)이므로 역행
 *   지점을 페이지 경계로 감지, 전 페이지를 세로 스택으로 그린다(페이지별 흰 배경 +
 *   클립). 페이지에 걸친 표는 시작 페이지에서 잘린다(조판 캐시에 분할점이 없음).
 *
 * 범위: section0 한정(다중 구역은 첫 구역만), 수식·그리기개체 도형은 미지원(경고 수집).
 *
 * 나눈 모듈: 구역 하나 → 쪽 버퍼는 svg-section.ts, 표·그림 그리기는 svg-objects.ts, 문단·글 그리기는 svg-content.ts.
 * 이 파일은 HWPX 파트 읽기·구역 DOM 준비와 쪽 SVG 조립을 맡는다
 */

import JSZip from "jszip"
import { KordocError, compareSectionPaths, precheckZipSize, stripDtd } from "../utils.js"
import { createXmlParser, MAX_DECOMPRESS_SIZE, MAX_XML_DEPTH, MAX_ZIP_ENTRIES } from "../hwpx/parser-shared.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import { parseRenderStyles, hwpxAppMajor, hwpxAppBuild, hwpxXmlVersion, type RenderStyles } from "./head-styles.js"
import { hasKoPubSubst, kopubSubstituted } from "./font-env.js"
import { RegionCollector, type RenderRegion, type RenderScene } from "./scene.js"
import { ln, elements, findFirst, buildPara } from "./para-model.js"
import { readSectionGeom, sniffMime, splitSectionParts } from "./section-prep.js"
import { pruneDeepElements } from "../shared/xml.js"
import { PageImages, MAX_IMAGE_BYTES, svgDefText, type ImageLimits, type RasterPage } from "./page-images.js"
import type { PackedImage } from "../image/packed.js"
import { inheritMasterParity, masterPageIds } from "../hwpx/running-stories.js"
import { blankSection } from "../hwpx/page-dom.js"
import { packedZipEntry, readZipEntry } from "../hwpx/parser-shared.js"
import { decryptHwpxInPlace, isEncryptedManifest, lockedHwpxError } from "../hwpx/crypto.js"
import { pt, ptNum, MAX_COPY_CHARS, MAX_SVG_CHARS, spendSvg, warnOnce, type Ctx, type RenderImage, type SvgDef } from "./svg-content.js"
import { brushImageRefs, collectRefs, pickDefs, type PaintHost } from "./fill-paint.js"
import { drawTable, drawPic, drawPicFrame } from "./svg-objects.js"
import { CHART_ELEMENT } from "../hwpx/chart-parts.js"
import { ChartPictures } from "./chart-objects.js"
import { renderSectionToPages, type RenderedSection } from "./svg-section.js"
import { pageFieldsIn } from "./page-decor.js"
import { newWmfBudget } from "./wmf-svg.js"
import type { RenderProbe } from "./page-probe.js"
export { escapeXml } from "./svg-content.js"
export { buildPara, measureTableHeight, tabAdvance, type Seg, type ParaChar, type ParaModel, type ExtentMemo } from "./para-model.js"

export interface RenderSvgOptions {
  /** 이미지 1장당 허용 최대 바이트 (푼 크기, 기본 200MB) */
  maxImageBytes?: number
  /** 이미지 1장의 머리에 적힌 화소 수 상한(넘으면 빼고 경고). 기본 없음(SVG·HTML 은 그림을 풀지 않고 싣는다).
   *  renderDocument 는 그림을 화소대로 푸는 PNG·JPEG·PDF 형식에 MAX_PIXELS(3,600만, PDF 그림 경로와 같은 값)를 건다 */
  maxImagePixels?: number
  /** 검색어 형광펜 — 텍스트 조각 내 매치 구간에 배경 rect (대소문자 무시).
   *  charPr(스타일) 경계에 걸친 매치는 칠하지 못한다. */
  highlights?: string[]
  /** Tier-2 reflow — 조판 캐시(linesegarray) 없는 파일도 순수 TS 조판으로 렌더.
   *  캐시가 있으면 무시(한컴본은 캐시 재생). 기본 false(캐시 없으면 KordocError). */
  reflow?: boolean
  /** reflow 줄바꿈 폴백 모드 — 'keep'(어절) / 'charAll'(글자). 문단 paraPr에
   *  breakSetting 선언이 있으면 그 값이 우선하며(BREAK_WORD=어절, KEEP_WORD=글자 —
   *  이름 역전 주의), 이 옵션은 선언 없는 문단에만 적용된다. */
  reflowMode?: WrapMode
  /** 암호로 보호된 HWPX 의 열기 암호 */
  password?: string
  /** 내부용: 파서 reflowPages 가 그린 쪽을 모은다(page-probe.ts) */
  probe?: RenderProbe
}

export interface RenderSvgResult {
  svg: string
  /** 페이지 폭 (pt) */
  width: number
  /** 전체 캔버스 높이 (pt) — 페이지 세로 스택 + 간격 */
  height: number
  /** 렌더된 페이지 수 */
  pageCount: number
  warnings: string[]
  stats: { texts: number; images: number; tables: number; shapes: number }
  /** 개체 region(페이지 로컬 pt bbox·결정적 id) — #75 */
  regions: RenderRegion[]
}

// ─── 엔트리 ───────────────────────────────────────

/** 내부 렌더 산출 — 구역별 페이지 버퍼 + 공유 defs·region. 세로 스택/페이지별 SVG 조립의 공통 입력 */
export interface InternalRender {
  sections: RenderedSection[]
  defs: SvgDef[]
  warnings: string[]
  stats: Ctx["stats"]
  regions: RenderRegion[]
  imageLimits: ImageLimits
}

/** 이미지 참조(binaryItemIDRef) → 압축된 채로 든 그림. 심볼 id 는 렌더 중 발급, 풀기와 data URI 는 쪽 조립 때 */
export type RenderImages = Ctx["images"]

/** 렌더할 구역 DOM — HWPX section*.xml 또는 HWP5 어댑터가 합성한 동형 DOM (hwp5-scene) */
export interface SectionRoot {
  root: Element
  index: number
  masterPages?: Element[]
  /** False only when the source XML proved no deletion markers; custom DOMs default to scanning. */
  hasDeletionMarkers?: boolean
}

export interface SectionRenderInput {
  styles: RenderStyles
  images: RenderImages
  imageLimits: ImageLimits
  /** 로딩 단계 경고를 이어받아 렌더 경고를 누적한다 */
  warnings: string[]
  reflow: boolean
  reflowMode: WrapMode
  highlights?: string[]
  probe?: RenderProbe
}

/**
 * 구역 DOM 들 → 페이지 버퍼 (포맷 무관 공용 단계). 공유 자원(styles/images/defs/warnings/stats/region)은
 * 전 구역에 누적된다 — 이미지 심볼 dataURI 중복 방지·전역 페이지 번호·결정적 region id.
 */
export function renderSectionRoots(sections: SectionRoot[], input: SectionRenderInput, countOnly = false): InternalRender {
  const defs: SvgDef[] = [], paint: PaintHost = { defs, images: input.images, ids: new Map(), spend: n => spendSvg(ctxBase.svgBudget, n), warn: (key, text) => warnOnce(ctxBase, key, text) }
  const ctxBase: Omit<Ctx, "pages" | "page" | "geom" | "pageH" | "paintJobs" | "regionRotations"> = {
    draw: { table: drawTable, pic: drawPic, picFrame: drawPicFrame },
    styles: input.styles, images: input.images, defs, paint,
    highlights: (input.highlights ?? []).map(s => s.trim().toLowerCase()).filter(s => s.length > 0),
    warnings: input.warnings, warned: new Set(), stats: { texts: 0, images: 0, tables: 0, shapes: 0 }, svgBudget: { left: MAX_SVG_CHARS, copies: MAX_COPY_CHARS },
    extentMemo: { cell: new WeakMap(), table: new WeakMap(), paraGeom: input.styles.paraGeom },
    regions: new RegionCollector(), parentStack: [], pageBase: 0, pageNumBase: 0, nums: new Map(),
    ...(input.probe ? { probe: input.probe } : {}),
  }
  const rendered: RenderedSection[] = []
  let pruned = false
  for (const s of sections) for (const r of [s.root, ...(s.masterPages ?? [])]) if (pruneDeepElements(r, MAX_XML_DEPTH)) pruned = true
  if (pruned) input.warnings.push(`요소 깊이 ${MAX_XML_DEPTH} 넘는 개체 생략: 묶음·표·글상자가 너무 깊이 겹친 문서`)
  // 문서 끝의 빈 구역(글·개체 없는 문단만)은 찍지 않는다 — 한컴 PDF: 서식 뒤 빈 구역 둘이 붙은 문서가 서식 2쪽만으로 끝난다.
  // 내용 있는 마지막 구역이 문서의 마지막 구역 역할(끝 빈 쪽 버림)을 한다
  const hasContent = (root: Element): boolean => elements(root).some(p => {
    if (ln(p) !== "p") return false
    const pm = buildPara(p)
    return pm.objs.length > 0 || pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText)
  })
  let lastIdx = sections.length - 1
  // 바탕쪽을 단 빈 구역은 찍는다 — 바탕쪽 머리글이 그 쪽의 내용이다(한컴 PDF: 교재 끝 빈 구역이 다음 장 바탕쪽 머리글만 든 쪽으로 찍힘.
  // 버리는 근거 문서 4건은 모두 masterPageCnt 0). 단 정의 밖 컨트롤(머리말·쪽 감추기 등)이 든 빈 구역도 찍는다 — parse 의 빈 구역 판정(blankSection)과 같다
  // (rhwp issue10045 caption_numbering 한컴 2020 PDF 3쪽: 쪽 감추기·머리말만 든 끝 구역의 빈 쪽)
  while (lastIdx > 0 && !hasContent(sections[lastIdx].root) && blankSection(sections[lastIdx].root) && !sections[lastIdx].masterPages?.length) lastIdx--
  // 머리말·바탕쪽·본문의 전체 쪽 수는 뒤 구역까지 나눠 봐야 안다. 그 필드가 있고 구역이 여럿이면 사본을 먼저 나눠 쪽 수만 구한다
  // (나누기가 줄 좌표를 고쳐 적으므로 사본으로 한다). 쪽만 모으는 탐침은 필드 글을 쓰지 않는다
  if (countOnly) ctxBase.countOnly = true
  else if (!input.probe && lastIdx > 0 && sections.slice(0, lastIdx + 1).some(s => [s.root, ...(s.masterPages ?? [])].some(r => pageFieldsIn(r, true).length > 0))) {
    const copies = sections.slice(0, lastIdx + 1).map(s => ({ ...s, root: s.root.cloneNode(true) as Element, ...(s.masterPages ? { masterPages: s.masterPages.map(m => m.cloneNode(true) as Element) } : {}) }))
    ctxBase.totalPages = renderSectionRoots(copies, { ...input, warnings: [] }, true).sections.reduce((n, s) => n + s.pages.length, 0)
  }
  for (const [k, { root, index, masterPages, hasDeletionMarkers }] of sections.entries()) {
    if (k > lastIdx) break
    const geom = readSectionGeom(root)
    const { pages, pageH } = renderSectionToPages(root, geom, ctxBase, input.reflow, input.reflowMode, masterPages, hasDeletionMarkers, k === lastIdx)
    input.probe?.placed(root, ctxBase.pageBase, pages.length)
    rendered.push({ pages, PW: geom.PW, pageH, clipId: `pgclip${index}` })
    ctxBase.pageBase += pages.length
  }
  if (rendered.length === 0) throw new KordocError("렌더할 구역이 없습니다")
  return { sections: rendered, defs: ctxBase.defs, warnings: input.warnings, stats: ctxBase.stats, regions: ctxBase.regions.regions, imageLimits: input.imageLimits }
}

/**
 * 글자 자리는 커닝 없는 조판 폭이라 브라우저의 커닝을 끈다(Chromium 151 은 폭을 맞춘 글에도 걸어 "EVP," 가 0.08em 밀렸다). 커닝을 켠 글자 모양의
 * 글은 한컴도 커닝을 걸어 찍으므로 글에서 다시 켠다(text-run.ts). font-kerning 을 속성으로 적으면 Chromium 이 듣지 않아 style 로 적는다.
 */
const SVG_ROOT_STYLE = "font-kerning:none"
const SVG_FONT_FAMILY = `'HCR Batang','함초롬바탕','Hancom Batang',AppleMyungjo,'Noto Serif CJK KR',serif`

/** 렌더 옵션 → 그림 상한 */
export const imageLimitsOf = (options?: RenderSvgOptions): ImageLimits => ({ maxBytes: options?.maxImageBytes ?? MAX_IMAGE_BYTES, maxPixels: options?.maxImagePixels })

/**
 * HWPX(한컴 저장본) → 구역별 페이지 버퍼. 조판 캐시(linesegarray)가 없는 구역은 reflow 옵션으로
 * 합성 조판(없으면 그 구역 생략); 렌더 가능한 구역이 하나도 없으면 KordocError.
 */
async function renderHwpxInternal(input: ArrayBuffer | Uint8Array, options?: RenderSvgOptions): Promise<InternalRender> {
  // 압축폭탄 가드 — 파서 진입점과 동일하게 압축해제 전 central directory 선언 크기를 검사한다.
  const ab = input instanceof Uint8Array
    ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer
    : input
  precheckZipSize(ab, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(input)
  } catch {
    throw new KordocError("HWPX(ZIP) 형식이 아닙니다 — 렌더는 HWPX만 지원")
  }
  return renderHwpxZip(zip, options)
}

/**
 * 렌더가 읽는 HWPX 파트 묶음: 연 HWPX ZIP, 또는 묶지 않은 HWP 변환본 파트(상한은 만든 쪽이 건다).
 * 변환본을 ZIP 객체에 넣고 다시 읽으면 구역 글(UTF-8 사본)과 그림(읽을 때 사본)을 한 벌씩 더 쥐었다
 */
export interface HwpxPartReader {
  /** 파트 이름(폴더 항목 빼고, ZIP 항목 차례) */
  names: string[]
  text(name: string): Promise<string>
  /** 그림 파트: 압축된 채로 든다(다 푸는 것은 쪽 SVG 를 조립할 때). 같은 바이트를 가리키는 파트에는 늘 같은 객체를 준다 */
  image(name: string): PackedImage | Promise<PackedImage>
}

export function zipPartReader(zip: JSZip): HwpxPartReader {
  const images = new Map<string, Promise<PackedImage>>()
  return {
    names: Object.keys(zip.files).filter(n => !zip.files[n].dir),
    text: name => readZipEntry(zip.file(name)!, "text"),
    image: name => {
      let img = images.get(name)
      if (!img) images.set(name, img = packedZipEntry(zip.file(name)!))
      return img
    },
  }
}

/** 연 HWPX ZIP → 구역 조판 */
async function renderHwpxZip(zip: JSZip, options?: RenderSvgOptions): Promise<InternalRender> {
  // 암호 HWPX — 구역이 AES 로 암호화돼 있어 그대로 읽으면 XML 파싱 오류가 났다. 암호가 있으면 파서처럼 제자리 복호, 없으면 안내
  const manifestFile = zip.file("META-INF/manifest.xml")
  const manifestXml = manifestFile ? await readZipEntry(manifestFile, "text") : ""
  if (isEncryptedManifest(manifestXml)) {
    if (!options?.password) throw await lockedHwpxError(zip)
    await decryptHwpxInPlace(zip, manifestXml, options.password)
  }
  return renderHwpxParts(zipPartReader(zip), options)
}

/** HWPX 파트 → 구역 조판 */
async function renderHwpxParts(src: HwpxPartReader, options?: RenderSvgOptions): Promise<InternalRender> {
  const exists = new Set(src.names)
  const named = (re: RegExp): string[] => src.names.filter(n => re.test(n))
  // 모든 구역 파일 (section0, section1, … — 파서와 같은 번호 순. 이름 정렬이면 section10 이 section2 앞에 온다)
  const secFiles = named(/Contents\/section\d+\.xml$/i).sort(compareSectionPaths)
  if (secFiles.length === 0) throw new KordocError("Contents/section0.xml 없음 — HWPX가 아니거나 손상됨")

  const warnings: string[] = []
  const headFile = exists.has("Contents/header.xml") ? "Contents/header.xml" : exists.has("Contents/head.xml") ? "Contents/head.xml" : undefined
  const verXml = exists.has("version.xml") ? await src.text("version.xml") : undefined
  const appMajor = hwpxAppMajor(verXml), appBuild = hwpxAppBuild(verXml), xmlVersion = hwpxXmlVersion(verXml)
  // 파서와 같게 UTF-8 BOM·DOCTYPE 을 걷는다(BOM 붙은 header·구역 XML 은 "xml 선언이 1번째 자리" 로 파싱이 죽었다)
  const headXml = headFile ? stripDtd(await src.text(headFile)) : undefined
  let styles: RenderStyles = headXml
    ? parseRenderStyles(headXml, { appMajor, appBuild, xmlVersion })
    : { charPr: new Map(), paraAlign: new Map(), paraGeom: new Map(), borderFill: new Map() }
  if (!headFile) warnings.push("header.xml 없음 — 기본 스타일로 렌더")
  // header 의 구역 수(secCnt)가 구역 파일보다 적으면 한컴은 그 수만큼만 연다(rhwp hwpx-02 한컴 PDF 5쪽: secCnt 1 에 구역 파일 둘, 둘째 구역 글이 PDF 에 없다)
  const secCnt = Number(/<(?:\w+:)?head\b[^>]*?\bsecCnt="(\d+)"/.exec(headXml ?? "")?.[1] ?? 0)
  if (secCnt > 0 && secCnt < secFiles.length) {
    warnings.push(`header 구역 수 ${secCnt} 보다 구역 파일이 많아(${secFiles.length}) 뒤 구역은 그리지 않음`)
    secFiles.length = secCnt
  }

  // 구역 XML 선로딩 + 크기 가드
  const secXmls: string[] = []
  for (const f of secFiles) {
    const xml = stripDtd(await src.text(f))
    if (xml.length > MAX_DECOMPRESS_SIZE) throw new KordocError("섹션 XML이 허용 크기를 초과")
    secXmls.push(xml)
  }

  // version.xml xmlVersion 1.3 미만인데 hp:case 여백이 있는 문서(rhwp 가 HWP 를 바꾼 사본): 한컴은 여백을 옛 표기로 읽어(head-styles) 다시 짠다.
  // 저장 줄은 원본 HWP 의 줄이라 버린다(rhwp issue1891 80168 HWPX 한컴 2020 PDF 156쪽: 저장 줄로 그리면 155쪽·블록 어긋남 144, 다시 짜면 156쪽·0.
  // 같은 꼴 PDF 짝 넷(issue1510·1535·1549·1663)은 어느 쪽이든 어긋남 0)
  // HWP 에서 바꾼 사본 표지(META-INF/rhwp-hwp5-origin)가 있는 문서만: 그 줄 캐시는 원본 HWP 의 줄이다. 표지 없는 같은 꼴 문서(rhwp 시험 문서)는
  // 한컴 PDF 가 없어 저장 줄대로 둔다. (구역 DOM 을 읽은 뒤 줄 캐시를 지운다: 아래 구역 순회)
  const legacyXml = xmlVersion !== undefined && xmlVersion < 1.3 && !!headXml && /<hp:case\b[^>]*>\s*<hh:margin\b/.test(headXml) && exists.has("META-INF/rhwp-hwp5-origin")

  // KoPub 이 없는 PC 에서 대체 글꼴로 조판된 문서: 저장 줄 나눔이 대체 글꼴 폭에 맞으면 그 폭으로 그린다(font-env). 줄 캐시를 버리는 문서는 저장 줄 없이 본다
  if (headXml && hasKoPubSubst(headXml)) {
    const alt = parseRenderStyles(headXml, { appMajor, appBuild, xmlVersion, substKoPub: true })
    if (kopubSubstituted(legacyXml ? secXmls.map(x => x.replace(/<hp:linesegarray\b[\s\S]*?<\/hp:linesegarray>/g, "")) : secXmls, styles, alt)) styles = alt
  }
  // 위 사본은 원본의 대체 글꼴 항목을 뺐다: 저장 줄을 버렸으니 KoPub 폭을 증언하는 줄이 없다(font-env 와 같은 판단). 한컴의 기본 대체 글꼴로
  // 잰다(issue1891 86712 HWPX 한컴 PDF 64쪽: KoPub 자리를 한컴바탕으로 찍었다. KoPub 폭이면 65쪽)
  else if (headXml && legacyXml && /<hh:font\b[^>]*\bface="KoPub[^"]*"[^>]*\btype="TTF"/.test(headXml)) {
    styles = parseRenderStyles(headXml, { appMajor, appBuild, xmlVersion, substKoPub: true, kopubFallback: "한컴바탕" })
  }

  const masterPages = new Map<string, Element>()
  const masterXmls: string[] = []
  for (const file of named(/Contents\/masterpage[^/]*\.xml$/i)) {
    const xml = stripDtd(await src.text(file))
    if (xml.length > MAX_DECOMPRESS_SIZE) throw new KordocError("바탕쪽 XML이 허용 크기를 초과")
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    if (root && ln(root) === "masterPage") {
      masterPages.set(root.getAttribute("id") || file.replace(/^.*\/|\.xml$/g, ""), root)
      masterXmls.push(xml)
    }
  }

  // BinData 매니페스트 (id → href) — content.hpf 우선, 파일명 휴리스틱 폴백
  const binmap = new Map<string, string>()
  const hpf = named(/content\.hpf$/i)[0]
  if (hpf) {
    const man = await src.text(hpf)
    for (const m of man.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhref="(BinData\/[^"]+)"[^>]*>/g)) binmap.set(m[1], m[2])
    for (const m of man.matchAll(/<[^>]*\bhref="(BinData\/[^"]+)"[^>]*\bid="([^"]+)"[^>]*>/g)) binmap.set(m[2], m[1])
  }
  // 참조된 이미지를 압축된 채로 모은다 — 전 구역 ref 합집합 (DOM 워크 전에 async 구간 종료). 푸는 양·내보내는 양의 상한은 조립할 때(page-images.ts)
  const images: Ctx["images"] = new Map(), wmf = newWmfBudget(warnings)
  // 참조 여럿이 같은 그림을 가리키면 하나를 함께 쓴다: 머리도 크기도 한 번만 구하고 심볼 하나로 싣는다(참조 10만 개가 그림 하나를 가리키는
  // 478KB 문서에서 참조마다 머리를 풀면 조판이 20초였다)
  const shared = new Map<PackedImage, RenderImage>()
  const refs = new Set<string>()
  for (const xml of [...secXmls, ...masterXmls]) for (const m of xml.matchAll(/binaryItemIDRef="([^"]+)"/g)) refs.add(m[1])
  // 칸·표·쪽·문단 배경 그림(header 의 borderFill)과 그림 글머리표는 본문이 쓰는 서식 것만, 본문 그림 뒤에
  if ([...styles.borderFill.values()].some(bf => bf.brush?.image) || [...styles.paraGeom.values()].some(g => g.bullet?.image)) {
    const used = new Set<string>()
    for (const xml of [...secXmls, ...masterXmls]) {
      for (const m of xml.matchAll(/\bborderFillIDRef="([^"]+)"/g)) used.add(m[1])
      for (const m of xml.matchAll(/\bparaPrIDRef="([^"]+)"/g)) {
        const g = styles.paraGeom.get(m[1]), ref = g?.bullet?.image?.brush?.image?.ref
        if (g?.border) used.add(g.border.fillId)
        if (ref) refs.add(ref)
      }
    }
    for (const ref of brushImageRefs(styles.borderFill, used)) refs.add(ref)
  }
  // 매니페스트에 없는 참조는 파일 이름으로 찾는다. 찾아보는 참조 수에 한도를 두고, 훑는 BinData 항목 목록은 한 번만 만든다.
  // 찾지 못한 참조 20만 개가 참조마다 정규식을 새로 만들어 ZIP 항목 전체를 훑었다(항목 490개에 8.4초)
  const MAX_NAME_LOOKUPS = 256
  const binNames = named(/BinData\//i)
  let lookups = 0
  for (const ref of refs) {
    let href = binmap.get(ref)
    if (!href && lookups++ < MAX_NAME_LOOKUPS) {
      const re = new RegExp(`BinData/.*${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i")
      href = binNames.find(n => re.test(n))
    }
    if (!href) continue
    const f = exists.has(href) ? href : exists.has("Contents/" + href) ? "Contents/" + href : undefined
    if (!f) continue
    const packed = await src.image(f)
    let image = shared.get(packed)
    if (!image) shared.set(packed, image = { ...packed, name: href, mime: sniffMime(href, packed.head), wmf })
    images.set(ref, image)
  }
  if (lookups > MAX_NAME_LOOKUPS) warnings.push(`이미지 ${refs.size}종 중 ${refs.size - lookups + MAX_NAME_LOOKUPS}종만 로딩: 이름으로 찾는 개수 한도 초과분 생략`)

  const charts = new ChartPictures(images, wmf, warnings, async name => {
    const xml = exists.has(name) ? stripDtd(await src.text(name)) : ""
    return xml.length <= MAX_DECOMPRESS_SIZE ? xml : undefined
  })
  if (masterXmls.some(xml => CHART_ELEMENT.test(xml))) for (const root of masterPages.values()) await charts.prepare(root)

  // 구역 XML → DOM. 조판 캐시 없는 구역은 reflow 옵션이 없으면 생략
  const roots: SectionRoot[] = []
  let noCacheSkipped = false
  /** 앞 구역까지 정의된 짝수·홀수 쪽 바탕쪽 — 한쪽만 정의한 구역은 나머지 한쪽을 이어받는다 */
  const lastParity = new Map<string, Element>()
  for (let si = 0; si < secXmls.length; si++) {
    const secXml = secXmls[si]
    // 태그 마크업만 매치 — 본문 텍스트에 "linesegarray"가 있어도 캐시로 오판하지 않는다
    // (본문의 <는 XML에서 &lt;로 이스케이프되므로 리터럴 <…linesegarray는 태그뿐)
    const hasCache = /<(?:[A-Za-z][\w.-]*:)?linesegarray[\s/>]/.test(secXml)
    if (!hasCache && !options?.reflow) {
      noCacheSkipped = true
      warnings.push(`구역 ${si}: 조판 캐시 없음 — reflow 옵션 필요, 생략`)
      continue
    }
    options?.probe?.sized?.(secFiles[si])
    const doc = createXmlParser().parseFromString(secXml, "text/xml")
    const whole = doc.documentElement as unknown as Element
    if (!whole) { warnings.push(`구역 ${si} XML 파싱 실패 — 생략`); continue }
    options?.probe?.section(secFiles[si], whole)
    if (CHART_ELEMENT.test(secXml)) await charts.prepare(whole)
    if (legacyXml) for (const lsa of Array.from(whole.getElementsByTagName("*") as unknown as Element[]).filter(e => ln(e) === "linesegarray")) lsa.parentNode?.removeChild(lsa)
    // 앞 구역 끝까지 변경 추적으로 지워 첫 문단이 앞 문단에 합쳐진 구역은 앞 구역에서 이어진다(용지·여백도 앞 구역 것). 같은 내용 HWP 는 한컴이 합친
    // 최종본을 앞 구역 용지로 저장한다(rhwp issue7587 track_change_deleted_sections)
    const before = roots[roots.length - 1]
    if (before && elements(whole).find(p => ln(p) === "p")?.getAttribute("merged") === "1") {
      for (const p of elements(whole)) before.root.appendChild(p)
      before.hasDeletionMarkers = true
      continue
    }
    for (const [part, root] of splitSectionParts(whole).entries()) {
      options?.probe?.alias(root, secFiles[si])
      const secPr = findFirst(root, "secPr")
      const referenced = masterPageIds(secPr).map(id => masterPages.get(id)).filter((el): el is Element => !!el)
      inheritMasterParity(referenced, lastParity)
      roots.push({ root, index: part ? secXmls.length + roots.length : si, masterPages: referenced, hasDeletionMarkers: secXml.includes("deleteBegin") || secXml.includes("deleteEnd") })
    }
  }

  if (roots.length === 0) {
    if (noCacheSkipped) {
      throw new KordocError("조판 캐시(linesegarray) 없음 — 한컴에서 저장한 HWPX만 렌더 가능 (reflow 옵션으로 합성 렌더 가능)")
    }
    throw new KordocError("렌더할 구역이 없습니다 — HWPX가 손상되었을 수 있습니다")
  }
  return renderSectionRoots(roots, { styles, images, imageLimits: imageLimitsOf(options), warnings, reflow: !!options?.reflow, reflowMode: options?.reflowMode ?? "keep", highlights: options?.highlights, probe: options?.probe })
}

/**
 * HWPX(한컴 저장본) → 레이아웃 보존 SVG. **전 구역(section*)을 세로 스택으로** 렌더한다.
 * 조판 캐시(linesegarray)가 없는 구역은 reflow 옵션으로 합성 조판(없으면 그 구역 생략);
 * 렌더 가능한 구역이 하나도 없으면 KordocError.
 */
export async function renderHwpxToSvg(input: ArrayBuffer | Uint8Array, options?: RenderSvgOptions): Promise<RenderSvgResult> {
  const { svg, raster: _raster, ...rest } = await layoutHwpxStack(input, options)
  return { svg: svg(), ...rest }
}

/** 1쪽부터 n 쪽까지 */
const pagesTo = (n: number): Set<number> => new Set(Array.from({ length: n }, (_, i) => i + 1))

/** renderHwpxToSvg 의 조판까지. 크기는 바로 알고, 문서 그림을 모두 푸는 조립은 부를 때 한다(쌓은 그림이 너무 길면 쓰지 않는 쪽이 있다) */
export async function layoutHwpxStack(input: ArrayBuffer | Uint8Array, options?: RenderSvgOptions): Promise<Omit<RenderSvgResult, "svg"> & { svg: () => string; raster: () => RasterPage }> {
  const r = await renderHwpxInternal(input, options)
  // 전 구역 페이지를 세로 스택으로 조립 (구역마다 page 크기 상이 가능 → 구역별 clip)
  const GAP = 2400 // 페이지 사이 시각 간격 (24pt)
  const clipDefs: string[] = []
  const groups: string[] = []
  let y = 0
  let maxPW = 0
  let pageNo = 0
  for (const rs of r.sections) {
    maxPW = Math.max(maxPW, rs.PW)
    clipDefs.push(`<clipPath id="${rs.clipId}"><rect x="0" y="0" width="${pt(rs.PW)}" height="${pt(rs.pageH)}"/></clipPath>`)
    for (const buf of rs.pages) {
      pageNo++
      groups.push(
        `<g data-page="${pageNo}" transform="translate(0 ${pt(y)})">` +
        `<rect width="${pt(rs.PW)}" height="${pt(rs.pageH)}" fill="white" stroke="#c9c7c4" stroke-width="0.75"/>` +
        `<g clip-path="url(#${rs.clipId})">\n${buf.join("\n")}\n</g></g>`,
      )
      y += rs.pageH + GAP
    }
  }
  const totalH = Math.max(0, y - GAP)

  // width/height는 pt 단위 명시 — 단위 없는 px로 두면 A4 실물(96dpi 기준)보다 25% 작게 보인다 (v3.10.1)
  const build = (uri: (img: RenderImage) => string | null): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pt(maxPW)} ${pt(totalH)}" width="${pt(maxPW)}pt" height="${pt(totalH)}pt" font-family="${SVG_FONT_FAMILY}" style="${SVG_ROOT_STYLE}" xml:space="preserve">\n` +
    `<defs>${clipDefs.join("")}${r.defs.reduce<string>((s, d) => s + svgDefText(d, uri), "")}</defs>\n` +
    `${groups.join("\n")}\n</svg>`
  const images = new PageImages(r.imageLimits, r.warnings, r.stats), all = pagesTo(pageNo)
  return {
    svg: () => images.output(all, build), raster: () => images.raster(all, build),
    width: Math.round(maxPW) / 100, height: Math.round(totalH) / 100, pageCount: pageNo, warnings: r.warnings, stats: r.stats, regions: r.regions,
  }
}

/** 페이지별 독립 SVG 산출 — RenderScene 과 선택 페이지의 standalone SVG (#75 Task 3) */
export interface HwpxPagesResult {
  scene: RenderScene
  /** 페이지 번호(1-based) → standalone SVG. 선택된 페이지만 조립 */
  pageSvgs: Map<number, string>
  /** pageSvgs 와 같은 쪽을 부를 때마다 새 문자열로 이어 낸다. 받은 글을 다 쓰고 놓으면 그 메모리가 풀린다 */
  freshPageSvg: (page: number) => string | undefined
  /** 아무 쪽(1-based)이나 그때 조립한다 — 조판을 다시 하지 않는다. 없는 쪽은 undefined */
  pageSvg: (page: number) => string | undefined
  /** pageSvg 와 같은 쪽을 래스터용으로: 그림은 글에 싣지 않고 파일로 낸다 */
  rasterPage: (page: number) => RasterPage | undefined
  /** 한 문서에 함께 싣는 쪽 SVG(레이아웃 HTML·PDF). 쪽은 그림 심볼·defs 없이 #binN 참조만, defs 는 그 쪽들이 쓰는 것을 한 번만 */
  sharedPageSvgs: (pages: number[]) => { svgs: Map<number, string>; defs: string }
}

/**
 * 페이지 버퍼 → 페이지별 독립 SVG + RenderScene (포맷 무관 조립 단계). `select` 가 있으면 그 페이지만 조립한다
 * (그리기 자체는 전 페이지 — 조립·래스터가 비싼 단계). 페이지 SVG 는 페이지 로컬 좌표(세로 스택 오프셋 없음),
 * 사용된 이미지 심볼만 defs 에 싣는다.
 */
export function assemblePageSvgs(
  r: InternalRender,
  format: RenderScene["format"],
  select?: Set<number> | ((pageCount: number) => Set<number>),
): HwpxPagesResult {
  const pages: RenderScene["pages"] = []
  const pageSvgs = new Map<number, string>()
  const parts = new Map<number, [string, string]>()
  const located: Array<{ rs: RenderedSection; buf: string[] }> = []
  const pageCount = r.sections.reduce((n, rs) => n + rs.pages.length, 0)
  const chosen = (typeof select === "function" ? select(pageCount) : select) ?? pagesTo(pageCount)
  // 그림은 본문이 쓰는 것만 골라 그때 푼다(장면은 압축된 채로 든다). defs 글은 += 로 잇는다: 여러 쪽이 같은 그림 글을 함께 쓴다
  // (쪽마다 다시 만들거나 join 으로 베끼면 6MB 그림 두 장이 번갈아 나오는 150쪽의 SVG 가 1.2GB 였다)
  const stats: RenderScene["stats"] = { texts: r.stats.texts, tables: r.stats.tables, images: r.stats.images, shapes: r.stats.shapes }
  const images = new PageImages(r.imageLimits, r.warnings, stats)
  const usedDefs = (used: Set<string>, uri: (img: RenderImage) => string | null): string => pickDefs(r.defs, used).reduce<string>((s, d) => s + svgDefText(d, uri), "")
  /** uri 없이 부르면(한 문서에 함께 싣는 쪽) 쓰는 그림 id 를 used 에 모으기만 하고 쪽에는 defs 를 싣지 않는다 */
  const buildParts = ({ rs, buf }: { rs: RenderedSection; buf: string[] }, pageNo: number, uri?: (img: RenderImage) => string | null, used = new Set<string>()): [string, string] => {
    const body = buf.join("\n")
    collectRefs(body, used)
    const clipId = `pgclip${pageNo}`
    return [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pt(rs.PW)} ${pt(rs.pageH)}" width="${pt(rs.PW)}pt" height="${pt(rs.pageH)}pt" font-family="${SVG_FONT_FAMILY}" style="${SVG_ROOT_STYLE}" xml:space="preserve" data-page="${pageNo}">\n` +
      `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${pt(rs.PW)}" height="${pt(rs.pageH)}"/></clipPath>${uri ? usedDefs(used, uri) : ""}</defs>\n`,
      `<rect width="${pt(rs.PW)}" height="${pt(rs.pageH)}" fill="white"/>\n` +
      `<g clip-path="url(#${clipId})">\n${body}\n</g>\n</svg>`]
  }
  const build = (...args: Parameters<typeof buildParts>): string => { const [head, tail] = buildParts(...args); return head + tail }
  images.output(chosen, uri => {
    let pageNo = 0
    for (const rs of r.sections) {
      for (const buf of rs.pages) {
        pageNo++
        located.push({ rs, buf })
        pages.push({ page: pageNo, width: ptNum(rs.PW), height: ptNum(rs.pageH) })
        if (!chosen.has(pageNo)) continue
        const [head, tail] = buildParts({ rs, buf }, pageNo, uri)
        parts.set(pageNo, [head, tail])
        pageSvgs.set(pageNo, head + tail)
      }
    }
  })
  const pageAt = (n: number) => Number.isInteger(n) ? located[n - 1] : undefined
  const pageSvg = (n: number) => {
    const at = pageAt(n)
    return at && images.output(new Set([n]), uri => build(at, n, uri))
  }
  const rasterPage = (n: number): RasterPage | undefined => {
    const at = pageAt(n)
    return at && images.raster(new Set([n]), slot => build(at, n, slot))
  }
  // 쪽마다 그림 data URL 을 다시 실으면 30MB 그림을 20쪽에서 쓰는 문서의 HTML 이 문자열 상한을 넘었다(RangeError)
  const sharedPageSvgs = (nums: number[]) => {
    const used = new Set<string>(), svgs = new Map<number, string>()
    for (const n of nums) { const at = pageAt(n); if (at) svgs.set(n, build(at, n, undefined, used)) }
    return { svgs, defs: images.output(new Set(nums), uri => usedDefs(used, uri)) }
  }
  const scene: RenderScene = { format, pages, regions: r.regions, warnings: r.warnings, stats }
  // 함수는 열거하지 않는다 — 결과를 통째로 견주거나(deepEqual) JSON 으로 내보내는 쪽이 그대로 돈다
  const out = { scene, pageSvgs } as HwpxPagesResult
  Object.defineProperty(out, "freshPageSvg", { value: (n: number) => { const p = parts.get(n); return p && p[0] + p[1] }, enumerable: false })
  Object.defineProperty(out, "pageSvg", { value: pageSvg, enumerable: false })
  Object.defineProperty(out, "rasterPage", { value: rasterPage, enumerable: false })
  Object.defineProperty(out, "sharedPageSvgs", { value: sharedPageSvgs, enumerable: false })
  return out
}

/** HWPX → 페이지별 독립 SVG (#75 Task 3). HWP5 는 hwp5-scene 의 renderHwp5Pages 가 같은 조립 단계를 쓴다 */
export async function renderHwpxPages(
  input: ArrayBuffer | Uint8Array,
  options?: RenderSvgOptions,
  select?: Set<number> | ((pageCount: number) => Set<number>),
): Promise<HwpxPagesResult> {
  const r = await renderHwpxInternal(input, options)
  return assemblePageSvgs(r, "hwpx", select)
}

/** 묶지 않은 HWPX 파트(HWP 변환본)를 renderHwpxPages 처럼 그린다 */
export async function renderHwpxPartsPages(src: HwpxPartReader, options?: RenderSvgOptions, select?: Set<number> | ((pageCount: number) => Set<number>)): Promise<HwpxPagesResult> {
  return assemblePageSvgs(await renderHwpxParts(src, options), "hwpx", select)
}
