/**
 * place_seal — 도장/서명 이미지를 앵커 문구("(인)"·"서명 또는 인" 등) 위에
 * 부유(글 앞) 배치. 표/페이지 불확장 (P6, claw-hwp placeSeal 이식).
 *
 * 원리:
 * - 앵커 문구가 든 문단을 찾아 그 문단에 <hp:pic> 부유 개체를 anchor 한다.
 *   핵심 속성: treatAsChar="0" + flowWithText="0" + allowOverlap="1" +
 *   textWrap="IN_FRONT_OF_TEXT" — flowWithText="1"이면 한컴이 개체 높이만큼
 *   셀/페이지를 키운다 (claw-hwp GT 검증 규칙).
 * - 자리는 미리보기 조판으로 잰다(seal-spot.ts): 앵커가 그려진 자리와 도장 기준점의 차이를 오프셋으로 적는다. 기준점은 그림이 든 줄이고,
 *   칸 안 개체도 flowWithText="0" 이면 표가 든 본문 줄이라 칸 기준으로 적으면 도장이 표 맨 위로 간다.
 * - 앵커가 표가 시작한 쪽이 아닌 쪽에 있으면 그 기준으로는 닿을 수 없다(한글은 시작한 쪽에 그린다). 그때만 flowWithText="1" 로 칸 안에 두고
 *   칸 기준으로 다시 잰다.
 * - 조판하지 못한 문서는 폰트 메트릭으로 어림한다: 전각(한글/CJK)=1em, ASCII·반각=0.5em, em = 앵커 run charPr 높이(1/100pt).
 *   가운데/오른쪽 정렬 문단은 (사용가능폭 − 문단폭)의 정렬 이동분을 x에 더한다.
 *
 * 적용 범위: 본문/표 셀/글상자 문단 (머리말·꼬리말·각주 내 앵커는 제외).
 * ZIP 재조립은 patchZipEntries — 비변경 엔트리는 1바이트도 건드리지 않고,
 * 도장 PNG는 BinData 신규 엔트리 + manifest(opf:item) 등재로 추가한다.
 */

import JSZip from "jszip"
import { KordocError, precheckZipSize } from "../utils.js"
import {
  scanSectionXml, applySplices, paraTCharMap, deletedAt, findElementEnd, tOpenTag, changedLinesegRemovalSplices,
  type ScanParagraph, type ScanCell, type ScanTable, type SectionScan, type SpliceEdit, type TCharMap,
} from "../roundtrip/source-map.js"
import { patchZipEntries } from "../roundtrip/zip-patch.js"
import { parseRenderStyles, type RenderParaGeom } from "../render/head-styles.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { findSealSpots } from "./seal-spot.js"

const HU_PER_MM = 7200 / 25.4
const mm2hu = (mm: number): number => Math.round(mm * HU_PER_MM)
/** 도장 한 변 상한(mm): A4 긴 변보다 조금 크게. 넘으면 hp:sz·hp:pos 정수 속성에 범위 밖 값이 적혔다 */
export const MAX_SEAL_MM = 300
/** dx·dy 미세조정 상한(mm) */
export const MAX_SHIFT_MM = 1000

/** 도장 배치 요청 */
export interface SealOp {
  /** 앵커 문구 (예: "(인)", "서명 또는 인") */
  anchor: string
  /** 같은 앵커가 여럿일 때 0-based 선택 (기본 0) */
  occurrence?: number
  /** 도장/서명 이미지 바이트 (투명 배경 PNG 권장) */
  image: Uint8Array
  /** 이미지 확장자 (기본 png) */
  ext?: "png" | "jpg" | "jpeg" | "bmp" | "gif"
  /** 도장 한 변 크기 mm (기본: 줄높이×1.6, 7~18mm 클램프) */
  sizeMm?: number
  /** overlap=문구 위에 겹침, right=문구 오른쪽 옆, auto=공간 있으면 right (기본 auto) */
  mode?: "overlap" | "right" | "auto"
  /** 미세조정 mm */
  dxMm?: number
  dyMm?: number
}

/** 배치 결과 (도장 1개당 1건) */
export interface SealPlacement {
  anchor: string
  occurrence: number
  sectionIndex: number
  mode: "overlap" | "right"
  /** 도장 왼쪽 위의 오프셋(mm, hp:pos 에 적은 값). 본문 왼쪽과 그림이 든 줄 위에서 재고, 표 칸이면 표가 든 본문 줄, 여러 쪽에 걸친 표의 뒤쪽 칸이면
   *  칸 안쪽 왼쪽과 칸 문단의 줄에서 잰다 */
  posXMm: number
  posYMm: number
  sizeMm: number
  /** ZIP에 추가된 이미지 파트 경로 (BinData/imageN.ext) */
  entry: string
  /** 어긋날 수 있는 자리: 여러 줄 문단, 여러 쪽에 걸친 표, 용지 끝, 조판하지 못한 문서 */
  warnings?: string[]
}

export interface PlaceSealResult {
  buffer: ArrayBuffer
  placed: SealPlacement[]
}

/** 도장 그림을 넣을 자리: insertAt 에 head + 그림 + tail */
interface SealSlot { charPr: string; insertAt: number; head: string; tail: string }

/** 앵커를 찾아 둔 도장 하나. guess 는 조판하지 못할 때 쓸 어림(mm, 칸·본문 안쪽 왼쪽과 그림이 든 줄의 기준점에서) */
interface SealDraft {
  op: SealOp
  si: number
  slot: SealSlot
  /** 넣은 자리 뒤에 글이 더 있는 여러 줄 문단의 줄 배치 캐시(linesegarray): 뒤 줄의 글자 위치가 그림만큼 밀린다 */
  cache?: { start: number; end: number }
  itemId: string
  entry: string
  sizeMm: number
  inCell: boolean
  /** 칸 안에 가둔다(flowWithText="1") */
  flow: boolean
  body: { left: number; width: number; paper: number }
  /** 같은 문단에서 앵커 앞의 글 */
  before: string
  ids: { id: number; instid: number }
  guess: { left: number; right: number; mid: number; line: number; room: number }
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  bmp: "image/bmp",
  gif: "image/gif",
}

/** 이미지 매직바이트가 확장자와 일치하는지 — .png 이름의 비-PNG(HTML 에러페이지·텍스트)가
 *  BinData 에 매장되고 image/png 로 등재되는 것을 차단 */
function imageMagicMatches(buf: Uint8Array, ext: string): boolean {
  switch (ext) {
    case "png": return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    case "jpg": case "jpeg": return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
    case "bmp": return buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d
    case "gif": return buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46
    default: return false
  }
}

/** 코드 유닛 하나의 시각 폭(em) — CJK/한글/전각=1, ASCII·반각(공백 포함)=0.5, 제어=0 */
function glyphEm(code: number): number {
  if (code < 0x20) return 0
  if (code <= 0x7e) return 0.5
  if (code >= 0xff61 && code <= 0xffdc) return 0.5 // 반각 가나/자모
  return 1.0
}

/** 문자열의 폰트 메트릭 폭(mm) */
function measureMm(text: string, emMm: number): number {
  let w = 0
  for (const ch of text) w += glyphEm(ch.codePointAt(0) ?? 0) * emMm
  return w
}

/** 문단이 속한 셀·표 */
export interface ParaSite {
  para: ScanParagraph
  cell?: ScanCell
  table?: ScanTable
}

/** 섹션의 본문+셀+글상자 문단을 문서 순서로 평탄화 (머리말·각주 등 excluded 제외) */
export function collectSites(scan: SectionScan): ParaSite[] {
  const sites: ParaSite[] = []
  for (const p of scan.bodyParagraphs) sites.push({ para: p })
  const walkTables = (tables: ScanTable[], depth: number): void => {
    if (depth > 16) return
    for (const t of tables) {
      for (const row of t.rows) {
        for (const cell of row) {
          for (const p of cell.paragraphs) sites.push({ para: p, cell, table: t })
          walkTables(cell.tables, depth + 1)
        }
      }
    }
  }
  walkTables(scan.tables, 0)
  walkTables(scan.orphanTables, 0)
  sites.sort((a, b) => a.para.start - b.para.start)
  return sites
}

/** 여는 태그 문자열에서 속성값 추출 */
function attrOf(openTag: string, name: string): string | undefined {
  const m = openTag.match(new RegExp(`\\b${name}="([^"]*)"`))
  return m?.[1]
}

/** para.start의 <hp:p ...> 여는 태그 전체 */
function paraOpenTag(xml: string, para: ScanParagraph): string {
  const end = xml.indexOf(">", para.start)
  return end === -1 ? "" : xml.slice(para.start, end + 1)
}

/** hp:t 안에 글자 노릇을 하는 요소 말고 다른 요소(형광펜·제목 표지 등)가 있는가. 있으면 hp:t 를 나누지 않는다 */
const T_MARK_RE = /<(?!\/?(?:[\w-]+:)?(?:tab|lineBreak|nbSpace|fwSpace|hyphen|hypen)\b)/

/**
 * 앵커(글 [at, end)) 도장을 넣을 자리와 글자 모양. 앵커 첫 글자가 든 run 뒤에 새 run 으로 넣는다: 앵커가 run 경계에 걸쳐도(부분 굵게·엔티티 분할)
 * 첫 글자의 run 이 앵커 대표 크기다. 앵커 뒤로 같은 run 의 글이 이어지면 hp:t 를 나눠 앵커 바로 뒤에 넣는다: 도장은 그림이 든 줄에서 재므로
 * 긴 run 뒤에 넣으면 앵커와 다른 줄·다른 쪽이 기준이 된다
 */
function sealSlot(xml: string, para: ScanParagraph, map: TCharMap, at: number, end: number): SealSlot | null {
  const tr = para.tRanges[map.seg[at]]
  if (!tr) return null

  const before = xml.slice(Math.max(0, para.start), tr.contentStart)
  const runOpen = [...before.matchAll(/<([A-Za-z0-9]+):run\b[^>]*>/g)].pop()
  const prefix = runOpen?.[1] ?? tr.prefix ?? "hp"
  const charPr = (runOpen && attrOf(runOpen[0], "charPrIDRef")) || "0"
  const tag = `</${prefix}:run>`, close = xml.indexOf(tag, tr.contentEnd)
  if (close === -1) return null
  // run 끝이 변경 추적으로 지운 구간 안이면 그 구간을 지난 run 뒤에, 문단 끝까지 지웠으면 앵커 run 앞에 넣는다:
  // 지운 구간에 넣은 도장은 변경을 반영할 때 함께 지워진다
  const deleted = deletedAt(xml), head = `<${prefix}:run charPrIDRef="${charPr}">`
  const t = para.tRanges[map.seg[end - 1]]
  let more = false
  for (let i = end; i < map.text.length && map.from[i] < close && !more; i++) more = map.text[i].trim() !== ""
  if (more && map.to[end - 1] <= close && !t.open && !T_MARK_RE.test(xml.slice(t.contentStart, t.contentEnd))) {
    const open = tOpenTag(xml, t)
    return { charPr, insertAt: map.to[end - 1], head: open.replace(/^<([\w:.-]+)[^]*$/, "</$1>"), tail: open }
  }
  if (!deleted(close)) return { charPr, insertAt: close + tag.length, head, tail: tag }
  const paraEnd = findElementEnd(xml, para.start)
  let next = close
  while (next !== -1 && next < paraEnd && deleted(next)) next = xml.indexOf(tag, next + 1)
  const insertAt = next !== -1 && next < paraEnd ? next + tag.length : runOpen ? Math.max(0, para.start) + runOpen.index! : close + tag.length
  return { charPr, insertAt, head, tail: tag }
}

/** 셀 <hp:tc> 안의 cellAddr 근접 창 — cellSz/cellMargin 은 cellAddr 의 형제
 *  (한컴 저장본: addr→span→sz→margin→subList, kordoc 생성본: subList→addr→span→sz→margin) */
function cellAddrWindow(xml: string, cell: ScanCell): string | null {
  if (!cell.addrTagRange) return null
  return xml.slice(cell.addrTagRange.end, cell.addrTagRange.end + 400)
}

/** 셀의 cellSz 폭(hwpunit) */
function cellSzWidthHu(xml: string, cell: ScanCell): number | null {
  const win = cellAddrWindow(xml, cell)
  if (win) {
    const m = win.match(/<[A-Za-z0-9]+:cellSz\b[^>]*\bwidth="(\d+)"/)
    if (m) return Number(m[1])
  }
  // 폴백: 첫 문단 앞 역탐색 (addrTagRange 없는 변형 — 한컴 저장본 배치에서 유효)
  const firstPara = cell.paragraphs[0]
  if (!firstPara) return null
  const upto = xml.slice(0, firstPara.start)
  const szMatch = [...upto.matchAll(/<[A-Za-z0-9]+:cellSz\b[^>]*\bwidth="(\d+)"[^>]*>/g)].pop()
  return szMatch ? Number(szMatch[1]) : null
}

/** 셀의 콘텐츠 폭(mm) — cellSz − cellMargin 좌우 */
function cellContentWidthMm(xml: string, cell: ScanCell): number | null {
  const width = cellSzWidthHu(xml, cell)
  if (width === null) return null
  let content = width
  const win = cellAddrWindow(xml, cell)
  const mg = win?.match(/<[A-Za-z0-9]+:cellMargin\b[^>]*>/)
  if (mg) {
    content -= Number(attrOf(mg[0], "left") ?? 0) + Number(attrOf(mg[0], "right") ?? 0)
  }
  return content > 0 ? content / HU_PER_MM : null
}

/**
 * 본문 왼쪽·폭과 용지 폭(mm): secPr pagePr(용지에서 좌우 여백·제본 여백을 뺀 폭), 실패 시 150mm(용지 폭은 모름 = 무한). 렌더
 * (section-prep readSectionGeom)와 같은 규칙: 용지 치수는 세로 방향으로 저장되고 landscape="NARROWLY" 면 저장 폭이 높이보다 커도 폭·높이를 바꾼다(종전엔
 * 가로 용지에서도 세로 폭을 써 오른쪽 정렬 도장이 87mm 왼쪽에 찍혔다). 제본 여백은 TOP_BOTTOM 이 아니면 왼쪽에 더한다
 */
function bodyColumnMm(xml: string): { left: number; width: number; paper: number } {
  const unknown = { left: 0, width: 150, paper: Infinity }
  const page = /<[A-Za-z0-9]+:pagePr\b[^>]*>/.exec(xml)
  const pw = Number(page && attrOf(page[0], "width"))
  if (!page || !(pw > 0)) return unknown
  const ph = Number(attrOf(page[0], "height"))
  const paperW = attrOf(page[0], "landscape") === "NARROWLY" && ph > 0 ? ph : pw
  const marginRe = /<[A-Za-z0-9]+:margin\b[^>]*>/g
  marginRe.lastIndex = page.index
  const margin = marginRe.exec(xml)?.[0] ?? ""
  const mg = (name: string): number => Number(attrOf(margin, name) ?? 0) || 0
  const gutter = attrOf(page[0], "gutterType") === "TOP_BOTTOM" ? 0 : mg("gutter")
  const left = mg("left") + gutter, w = paperW - left - mg("right")
  return w > 0 ? { left: left / HU_PER_MM, width: w / HU_PER_MM, paper: paperW / HU_PER_MM } : unknown
}

/** 줄 간격(mm): 문단 모양 줄 간격 종류별(글자 크기 대비 %·고정·여백만·최소) */
function linePitchMm(geom: RenderParaGeom | undefined, emMm: number): number {
  const v = geom?.lineSpacingValue ?? 160
  switch (geom?.lineSpacingType) {
    case "FIXED": return v / HU_PER_MM
    case "BETWEEN_LINES": return emMm + v / HU_PER_MM
    case "AT_LEAST": return Math.max(emMm, v / HU_PER_MM)
    default: return (emMm * v) / 100
  }
}

/**
 * 줄 나눔 흉내: 글자 폭을 더해 줄 폭을 넘으면 새 줄. 공백은 줄 끝에 매달리고(넘쳐도 줄을 바꾸지 않는다), 어절 유지(keepWords)면
 * 넘친 어절째 다음 줄로 넘기되 줄보다 긴 어절은 글자 단위로 끊는다. forced 는 강제 줄 나눔 글자 자리. 줄마다 시작 글자 위치(첫 줄 0)
 */
function wrapLineStarts(text: string, emMm: number, widthMm: number, keepWords: boolean, forced: Set<number>): number[] {
  const starts = [0]
  let x = 0, word = 0, wordX = 0
  for (let i = 0; i < text.length; i++) {
    if (forced.has(i)) { starts.push(i + 1); x = 0; word = i + 1; wordX = 0; continue }
    const c = text.charCodeAt(i)
    if (c >= 0xdc00 && c <= 0xdfff) continue // 서로게이트 뒤 단위: 폭은 앞 단위에서 셌다
    const w = glyphEm(c) * emMm
    if (c === 0x20) { x += w; word = i + 1; wordX = x; continue }
    const start = starts[starts.length - 1]
    if (x + w > widthMm + 1e-6 && i > start) {
      if (keepWords && word > start) { starts.push(word); x -= wordX }
      else { starts.push(i); x = 0 }
    }
    x += w
  }
  return starts
}

/** 문단 자신의 줄 배치 캐시(linesegarray) 줄마다 vertpos(HWPUNIT). 마지막 글 뒤에 다른 문단·표가 끼면 찾지 않는다(빈 배열) */
function lineVertPos(xml: string, para: ScanParagraph): number[] {
  const last = para.tRanges[para.tRanges.length - 1]
  if (!last) return []
  const re = /<([A-Za-z0-9]+):(linesegarray|p|tbl|subList)\b|<\/[A-Za-z0-9]+:p>/g
  re.lastIndex = last.contentEnd
  const m = re.exec(xml)
  if (!m || m[2] !== "linesegarray") return []
  const end = xml.indexOf(`</${m[1]}:linesegarray>`, m.index)
  if (end < 0) return []
  return [...xml.slice(m.index, end).matchAll(/<[A-Za-z0-9]+:lineseg\b[^>]*?\bvertpos="(-?\d+)"/g)].map(v => Number(v[1]))
}

/** 부유(글 앞) hp:pic XML — claw-hwp buildPic 폴백 템플릿의 float 변형 */
function buildFloatPicXml(
  itemId: string,
  sizeHu: number,
  posXHu: number,
  posYHu: number,
  ids: { id: number; instid: number },
  /** 칸 안에 가둔다(flowWithText="1"): 오프셋은 칸 안쪽 왼쪽·칸 문단 줄 기준 */
  flow: boolean,
): string {
  const w = sizeHu
  const h = sizeHu
  // xmlns:hc 자체 선언 — kordoc 생성 section0.xml 은 hc 프리픽스를 선언하지 않아
  // (한컴 저장본은 선언), pic 요소에 지역 선언해야 웰폼드가 유지된다 (중복 선언 무해).
  return (
    `<hp:pic xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" id="${ids.id}" zOrder="0" numberingType="PICTURE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${ids.instid}" reverse="0">` +
    `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/>` +
    `<hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(w / 2)}" centerY="${Math.round(h / 2)}" rotateimage="1"/>` +
    `<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>` +
    `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect>` +
    `<hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    `<hp:imgDim dimwidth="${w}" dimheight="${h}"/>` +
    `<hc:img binaryItemIDRef="${itemId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:effects/>` +
    `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
    // horzRelTo=COLUMN: 셀 안에서는 셀 콘텐츠 영역이 원점(한컴 실측 — v3.10 사진대지),
    // 본문에서는 단 왼쪽이 원점이라 PARA와 동일하게 동작한다. PARA를 쓰면 셀 내부
    // 개체의 가로 원점을 한컴이 표를 담은 바깥 문단으로 잡아 도장이 옆 셀로 밀린다
    // (P1 시각검증 실측). 세로는 PARA 유지 — 앵커 줄 기준 배치.
    // 음수 오프셋은 부호 없는 32비트로 적는다: 한글은 "-500" 꼴을 0 으로 읽는다(맥 12.30 화면, 한컴 저장본은 모두 4294966796 꼴)
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="${flow ? 1 : 0}" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${posYHu >>> 0}" horzOffset="${posXHu >>> 0}"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>kordoc seal</hp:shapeComment>` +
    `</hp:pic>`
  )
}

/**
 * HWPX에 도장/서명 이미지를 앵커 문구 기준으로 부유 배치한다.
 *
 * @param hwpxBuffer 원본 HWPX
 * @param ops 도장 배치 요청 (여러 개 가능 — 같은 이미지 재사용 시에도 op마다 파트가 추가됨)
 * @throws KordocError 앵커 미발견 (본문 내 등장 횟수를 메시지에 포함)
 */
export async function placeSealHwpx(hwpxBuffer: ArrayBuffer, ops: SealOp[]): Promise<PlaceSealResult> {
  if (ops.length === 0) throw new KordocError("place_seal: 배치할 도장이 없습니다")
  const u8 = new Uint8Array(hwpxBuffer)
  precheckZipSize(hwpxBuffer) // 파싱 경로와 같은 ZIP bomb 가드
  const zip = await JSZip.loadAsync(hwpxBuffer)

  const sectionPaths = Object.keys(zip.files)
    .filter(name => /[Ss]ection\d+\.xml$/i.test(name))
    // 사전순 대신 숫자순 — section10 이 section2 앞에 오면 occurrence·sectionIndex 가
    // 파서(zip-sections compareSectionPaths)의 문서 순서와 어긋나 엉뚱한 위치에 날인된다.
    .sort((a, b) => (Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0)) - (Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0)))
  if (sectionPaths.length === 0) throw new KordocError("HWPX에서 섹션 파일을 찾을 수 없습니다")

  const manifestPath = Object.keys(zip.files).find(name => /\.hpf$/i.test(name))

  // 스타일 (charPr 높이 = 1/100pt, 문단 정렬)
  const headerPath = Object.keys(zip.files).find(name => /(^|\/)header\.xml$/i.test(name))
  const styles = headerPath ? parseRenderStyles(await readZipEntry(zip.file(headerPath)!, "text")) : null

  const sectionXmls: string[] = []
  const scans: SectionScan[] = []
  for (let si = 0; si < sectionPaths.length; si++) {
    const xml = await readZipEntry(zip.file(sectionPaths[si])!, "text")
    sectionXmls.push(xml)
    scans.push(scanSectionXml(xml, si, true))
  }
  const sitesBySection = scans.map(collectSites)

  // 기존 BinData 번호·manifest id와 충돌하지 않는 시작 번호
  const usedIds = new Set<string>()
  let manifestXml = ""
  if (manifestPath) {
    manifestXml = await readZipEntry(zip.file(manifestPath)!, "text")
    for (const m of manifestXml.matchAll(/<opf:item\b[^>]*\bid="([^"]+)"/g)) usedIds.add(m[1])
  }
  const usedImageNums = new Set<number>()
  for (const name of Object.keys(zip.files)) {
    const m = name.match(/^BinData\/(?:image|img)(\d+)\./i)
    if (m) usedImageNums.add(Number(m[1]))
  }
  const nextImageNum = (): number => {
    let n = 1
    while (usedImageNums.has(n) || usedIds.has(`image${n}`)) n++
    usedImageNums.add(n)
    return n
  }

  // 개체 id — 문서 내 기존 숫자 id 최댓값 다음부터 (충돌 방지·결정적)
  let maxId = 1_000_000
  for (const xml of sectionXmls) {
    for (const m of xml.matchAll(/\b(?:id|instid)="(\d+)"/g)) {
      const v = Number(m[1])
      if (Number.isFinite(v) && v > maxId) maxId = v
    }
  }

  const splicesBySection: SpliceEdit[][] = sectionPaths.map(() => [])
  const additions = new Map<string, Uint8Array>()
  const manifestItems: string[] = []
  const placed: SealPlacement[] = []
  const drafts: SealDraft[] = []

  for (const op of ops) {
    if (!op.anchor) throw new KordocError("place_seal: anchor 문구가 필요합니다")
    if (!op.image || op.image.length === 0) throw new KordocError("place_seal: 도장 이미지가 필요합니다")
    const ext = (op.ext ?? "png").toLowerCase()
    if (!MIME[ext]) throw new KordocError(`place_seal: 지원하지 않는 이미지 확장자 .${ext} (png/jpg/bmp/gif)`)
    if (!imageMagicMatches(op.image, ext)) throw new KordocError(`place_seal: 이미지 내용이 .${ext} 형식이 아닙니다 (매직바이트 불일치)`)
    const wantOcc = op.occurrence ?? 0
    // 큰 값은 hp:sz·hp:pos 정수 속성 범위를 넘는다(1e12mm → width="283464566929134"). NaN·음수 sizeMm 는 아래에서 기본 크기로
    if (op.sizeMm != null && Number.isFinite(op.sizeMm) && op.sizeMm > MAX_SEAL_MM) {
      throw new KordocError(`place_seal: 도장 크기는 ${MAX_SEAL_MM}mm 이하여야 합니다 (${op.sizeMm}mm)`)
    }
    for (const [name, v] of [["dxMm", op.dxMm], ["dyMm", op.dyMm]] as const) {
      if (v != null && !(Number.isFinite(v) && Math.abs(v) <= MAX_SHIFT_MM)) {
        throw new KordocError(`place_seal: ${name} 는 -${MAX_SHIFT_MM}~${MAX_SHIFT_MM}mm 숫자여야 합니다 (${v})`)
      }
    }

    // 앵커 탐색: 전 섹션 문서 순서, 문단 내 다중 등장 포함. 글은 메모·파싱 출력과 같은 표시값(paraTCharMap: 한컴 PUA 기호 "(인)" 을
    // 펴서 본다). 종전엔 기호를 안 푼 글에서 찾아 법령 별지서식의 "(인)" 을 0회 등장으로 실패했다
    let found: { si: number; site: ParaSite; at: number; map: TCharMap } | null = null
    let total = 0
    for (let si = 0; si < scans.length && !found; si++) {
      for (const site of sitesBySection[si]) {
        const map = paraTCharMap(site.para, sectionXmls[si])
        for (let from = 0; ;) {
          const at = map.text.indexOf(op.anchor, from)
          if (at < 0) break
          if (total++ === wantOcc) { found = { si, site, at, map }; break }
          from = at + op.anchor.length
        }
        if (found) break
      }
    }
    if (!found) {
      throw new KordocError(
        `place_seal: 앵커 "${op.anchor}" ${wantOcc}번째 등장을 찾지 못했습니다 ` +
        `(본문 내 ${total}회 등장, occurrence 0..${Math.max(0, total - 1)})`,
      )
    }

    const { si, site, at, map } = found
    const xml = sectionXmls[si]
    const end = at + op.anchor.length, slot = sealSlot(xml, site.para, map, at, end)
    if (!slot) {
      throw new KordocError(`place_seal: 앵커 "${op.anchor}" 문단에서 run을 찾지 못했습니다`)
    }

    // 폰트 메트릭
    const charPrHeight = styles?.charPr.get(slot.charPr)?.height ?? 1000 // 1/100pt
    const fontPt = charPrHeight / 100
    const emMm = (fontPt * 25.4) / 72
    const lineHMm = emMm
    const anchorWMm = measureMm(op.anchor, emMm)
    // NaN·음수 sizeMm(CLI 비숫자·직접 호출)은 기본 크기로 폴백 — hp:sz width="NaN" 등
    // OWPML 정수 속성에 NaN 문자열이 기록되던 것 원천 차단 (seal-4)
    const sizeMm = (op.sizeMm != null && Number.isFinite(op.sizeMm) && op.sizeMm > 0)
      ? op.sizeMm
      : Math.max(7, Math.min(18, lineHMm * 1.6))

    // 조판하지 못할 때 쓸 어림: 사용가능 폭 + 앵커가 놓인 줄 + 정렬 이동
    const body = bodyColumnMm(xml)
    const availMm = (site.cell ? cellContentWidthMm(xml, site.cell) : null) ?? body.width
    const paraPrId = attrOf(paraOpenTag(xml, site.para), "paraPrIDRef") ?? "0"
    const align = styles?.paraAlign.get(paraPrId)
    const geom = styles?.paraGeom.get(paraPrId)
    // 줄이 넘어가는 문단: 폭으로 줄 나눔을 흉내 내 앵커 줄을 찾는다(종전엔 한 줄로 보고 120자 문단 끝 도장을 425mm 에 찍었다).
    // 한글이 남긴 줄 배치 캐시가 한 줄이면 한 줄, 여러 줄이면 그 줄의 세로 위치를 쓴다. 강제 줄 나눔(hp:lineBreak)은 새 줄
    const forced = new Set<number>()
    for (let i = 0; i < map.text.length; i++) {
      if (map.text[i] === " " && /^<[A-Za-z0-9]+:lineBreak\b/.test(xml.slice(map.from[i], map.to[i]))) forced.add(i)
    }
    const vps = lineVertPos(xml, site.para)
    const starts = geom?.squeeze || (vps.length === 1 && !forced.size) ? [0]
      : wrapLineStarts(map.text, emMm, availMm, geom?.wrapMode === "keep", forced)
    const lineOf = (i: number): number => { let k = 0; while (k + 1 < starts.length && starts[k + 1] <= i) k++; return k }
    const li = lineOf(end - 1)
    // 앵커가 줄 경계에 걸리면 앵커째 다음 줄 첫머리로 넘어간다고 본다
    const lineStart = Math.min(starts[li], at)
    const startXMm = measureMm(map.text.slice(lineStart, at), emMm)
    let alignShiftMm = 0
    if (align === "CENTER" || align === "RIGHT") {
      const lineWMm = measureMm(map.text.slice(lineStart, starts[li + 1] ?? map.text.length), emMm)
      alignShiftMm = align === "CENTER" ? (availMm - lineWMm) / 2 : availMm - lineWMm
      if (!Number.isFinite(alignShiftMm) || alignShiftMm < 0) alignShiftMm = 0
    }
    const lineYMm = (k: number): number => k === 0 ? 0
      : k < vps.length ? (vps[k] - vps[0]) / HU_PER_MM
        : k * (vps.length > 1 ? (vps[vps.length - 1] - vps[0]) / HU_PER_MM / (vps.length - 1) : linePitchMm(geom, emMm))
    // 도장의 기준점: 그림이 든 줄 위, 첫 줄이면 문단 위 간격만큼 더 위
    const ahead = map.from.filter(f => f < slot.insertAt).length, sealLine = lineOf(ahead - 1)
    const leftMm = alignShiftMm + startXMm
    const p0 = site.para.start, at0 = slot.insertAt - p0, own = ahead < map.text.length ? xml.slice(p0, findElementEnd(xml, p0)) : ""
    const cache = changedLinesegRemovalSplices(own, [{ start: at0, end: at0, replacement: "" }])
      .filter(c => own.slice(c.start, c.end).split(/<[\w-]+:lineseg\b/).length > 2).map(c => ({ start: p0 + c.start, end: p0 + c.end }))[0]

    // 이미지 파트 + manifest 아이템
    const n = nextImageNum()
    const entry = `BinData/image${n}.${ext}`
    const itemId = `image${n}`
    usedIds.add(itemId)
    additions.set(entry, op.image)
    manifestItems.push(`<opf:item id="${itemId}" href="${entry}" media-type="${MIME[ext]}" isEmbeded="1"/>`)

    drafts.push({
      op, si, slot, cache, itemId, entry, sizeMm, inCell: !!site.cell, flow: false, body, before: map.text.slice(0, at),
      ids: { id: ++maxId, instid: ++maxId },
      guess: {
        left: leftMm, right: leftMm + anchorWMm, line: li, room: availMm - leftMm - anchorWMm,
        mid: lineHMm / 2 + lineYMm(li) - lineYMm(sealLine) + (sealLine === 0 ? (geom?.spaceBefore ?? 0) / HU_PER_MM : 0),
      },
    })
  }

  /** 도장 그림을 넣는 편집 */
  const sealSplice = (d: SealDraft, xMm: number, yMm: number): SpliceEdit => ({
    start: d.slot.insertAt,
    end: d.slot.insertAt,
    replacement: d.slot.head + buildFloatPicXml(d.itemId, mm2hu(d.sizeMm), mm2hu(xMm), mm2hu(yMm), d.ids, d.flow) + d.slot.tail,
  })
  /** 도장을 오프셋 0 으로 넣고 조판해 잰다 */
  const measure = (): ReturnType<typeof findSealSpots> => findSealSpots(
    zip,
    new Map(sectionPaths.map((path, si) => [path, applySplices(sectionXmls[si], drafts.filter(d => d.si === si).map(d => sealSplice(d, 0, 0)))])),
    drafts.map(d => ({ id: String(d.ids.id), anchor: d.op.anchor, before: d.before })),
  )
  const idOf = (d: SealDraft): string => String(d.ids.id)
  const spots = await measure()
  // 칸 안 앵커가 표가 시작한 쪽에 없으면 본문 줄 기준으로는 닿지 못한다: 칸 안에 가두고 칸 기준으로 다시 잰다. 자리를 재지 못한 칸도 칸 안에 둔다
  for (const d of drafts) {
    const s = spots.get(idOf(d))
    d.flow = d.inCell && (!s || s.page !== s.origin.page)
  }
  if (drafts.some(d => d.flow && spots.has(idOf(d)))) {
    const again = await measure()
    for (const d of drafts) {
      const s = again.get(idOf(d))
      if (s) spots.set(idOf(d), s)
      else if (d.flow) spots.delete(idOf(d))
    }
  }

  for (const d of drafts) {
    const { op, sizeMm, flow, body } = d, warnings: string[] = []
    const mm = (hu: number): number => hu / HU_PER_MM
    const s = spots.get(idOf(d)), spot = s && s.page === s.origin.page ? s : undefined
    // 앵커의 자리(mm). 도장 기준점에서 잰다
    const at = spot
      ? { left: mm(spot.left - spot.origin.x), right: mm(spot.right - spot.origin.x), mid: mm(spot.mid - spot.origin.y), line: spot.line, room: mm(spot.room) }
      : d.guess

    const mode = op.mode && op.mode !== "auto" ? op.mode : at.room >= sizeMm + 2 ? "right" : "overlap"
    let xMm = mode === "right" ? at.right + 2 : (at.left + at.right - sizeMm) / 2
    let yMm = at.mid - sizeMm / 2
    /** 도장 기준점에서 용지 오른쪽 끝까지 */
    const paperMm = body.paper - (spot ? mm(spot.origin.x) : body.left)
    if (flow) {
      // 칸 안에 둔 개체는 그 줄 위·칸 왼쪽을 넘지 못한다
      xMm = Math.max(0, xMm)
      yMm = Math.max(0, yMm)
    } else if (xMm + sizeMm > paperMm) {
      // 용지 오른쪽 끝 밖으로는 내보내지 않는다. dx 는 그 뒤에 사용자가 준 값 그대로
      xMm = Math.max(0, paperMm - sizeMm)
      warnings.push("도장이 용지 오른쪽 끝을 넘어 용지 안으로 당겼습니다 (dx 로 보정)")
    }
    if (!spot) warnings.push("문서를 조판해 보지 못해 도장 자리를 어림했습니다 (dx/dy 로 보정)")
    else if (flow) warnings.push("표가 여러 쪽에 걸쳐 앵커가 표 시작과 다른 쪽에 있습니다. 도장을 칸 안에 두어 문구보다 조금 아래에 놓이거나 그 행이 높아질 수 있습니다 (dx/dy 로 보정)")
    if (at.line > 0) warnings.push(`여러 줄 문단: 앵커를 ${at.line + 1}번째 줄로 보고 놓았습니다 (한글에서 줄이 다르게 나뉘면 dx/dy 로 보정)`)
    const posXMm = xMm + (op.dxMm ?? 0), posYMm = yMm + (op.dyMm ?? 0)
    splicesBySection[d.si].push(sealSplice(d, posXMm, posYMm))

    placed.push({
      anchor: op.anchor,
      occurrence: op.occurrence ?? 0,
      sectionIndex: d.si,
      mode,
      posXMm: Math.round(posXMm * 100) / 100,
      posYMm: Math.round(posYMm * 100) / 100,
      sizeMm: Math.round(sizeMm * 100) / 100,
      entry: d.entry,
      ...(warnings.length > 0 ? { warnings } : {}),
    })
  }

  // 재조립 — 변경 섹션 + manifest 교체, 이미지 파트 추가
  const encoder = new TextEncoder()
  const replacements = new Map<string, Uint8Array>()
  for (let si = 0; si < sectionPaths.length; si++) {
    if (splicesBySection[si].length === 0) continue
    // 줄 배치 캐시는 잰 글자 위치로 고쳐 적고, 조판하지 못했으면 비워 한글이 그 문단만 다시 짜게 한다
    const xml = sectionXmls[si], caches = new Map<number, SpliceEdit>()
    for (const d of drafts) {
      if (d.si !== si || !d.cache) continue
      const lines = spots.get(idOf(d))?.lines
      let k = 0
      caches.set(d.cache.start, { ...d.cache, replacement: lines ? xml.slice(d.cache.start, d.cache.end).replace(/(\btextpos=")\d+/g, (_, name) => name + lines[k++]) : "" })
    }
    replacements.set(sectionPaths[si], encoder.encode(applySplices(xml, [...splicesBySection[si], ...caches.values()])))
  }
  if (manifestPath && manifestItems.length > 0) {
    const patched = manifestXml.includes("</opf:manifest>")
      ? manifestXml.replace("</opf:manifest>", `${manifestItems.join("")}</opf:manifest>`)
      : manifestXml
    if (patched !== manifestXml) replacements.set(manifestPath, encoder.encode(patched))
  }

  const out = patchZipEntries(u8, replacements, additions)
  return {
    buffer: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
    placed,
  }
}
