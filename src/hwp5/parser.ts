/** HWP 5.x 바이너리 파서 — OLE2 컨테이너 → 섹션 → Markdown */

import writer from "cfb"
import { deflateRawSync } from "node:zlib"
import {
  readRecords, decompressStream, parseFileHeader, parseDocInfo, FLAG_COMPRESSED, FLAG_ENCRYPTED,
  FLAG_DISTRIBUTION, FLAG_DRM, FLAG_TRACK_CHANGES, MAX_RECORDS, TAG_PARA_HEADER, TAG_SHAPE_COMPONENT_OLE,
  type HwpRecord, type HwpDocInfo, type HwpFileHeader, type StreamCheck,
} from "./record.js"
import { extractHwp5Images, extractHwp5ImagesLenient, collectHwp5BinData, collectHwp5BinDataLenient, normalizeBinPayload, type BinBudget } from "./images.js"
import { inlineImagesIntoMarkdown, type PixelBudget } from "../image/transcode.js"
import { decryptViewText } from "./crypto.js"
import { trackHiddenTags, withViewTextLineSegs } from "./track-viewtext.js"
import { CfbReadLimitError, parseLenientCfb, type LenientCfbContainer } from "./cfb-lenient.js"
import { readCfb, findCfb, type ReadCfbContainer } from "./cfb-read.js"
import { blocksToMarkdown, showEmptyColumnTables, flattenLayoutTables, dedupeRunningHeaders, tableBudgetWarning } from "../table/builder.js"
import { liftCellPages, stampCellParaPages, unframeLayoutTables } from "../table/layout-frames.js"
import { tableCacheWarning, tablePageWarning, tableUnsizedWarning } from "../hwp-table-page.js"
import { reflowPageWarning } from "../reflow-notices.js"
import { splitRowPagedTables } from "../hwp-table-page.js"
import type { IRBlock, DocumentMetadata, InternalParseResult, ParseOptions, ParseWarning, OutlineItem } from "../types.js"
import { assertDecryptedDocInfo, assertSupportedEncryptVersion, decryptPasswordStream, readEncryptVersion } from "./pw-crypto.js"
import { KordocError, toArrayBuffer } from "../utils.js"
import { parsePageRange } from "../page-range.js"
import { detectHwp5SectionPages, type Hwp5SectionPageDetect } from "./page-boundary.js"
import { hwp5TailPages } from "../page-trail-break.js"
import { hwp5ProbeSize, hwp5RenderedPages } from "./page-reflow-fallback.js"
import type { PageProbe } from "../render/page-probe.js"
import { indexHwp5Tables } from "./table-ids.js"
import { parseSection, createHwp5DocState } from "./body.js"
import { fillMemoTexts } from "./body-ctrl.js"
import { oleHoldsChart, oleObjectBlocks } from "./ole-chart.js"
import { MAX_SHEET_TEXT, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import { clearSectionOleReferences, hwp5OleAnchorPages, hwp5OleControls, suppressDeletedChartReferences } from "./chart-render-source.js"

export { parseSection, createHwp5DocState, hasRealStrike, hasRealUnderline, type Hwp5DocState } from "./body.js"

import { locateMemoBlocks } from "../memo-notes.js"
import { reportInvisible } from "../invisible-text.js"
import { hiddenComments, type HiddenCommentOptions } from "../shared/hidden-comments.js"
import { extractHwp5Metadata } from "./summary-info.js"
import { detectHwp5Headings } from "./headings.js"
export { summaryInfoMetadata } from "./summary-info.js"

/** 찾기는 컨테이너마다 경로 사전을 한 번 만드는 findCfb(라이브러리 찾기는 부를 때마다 전체 경로를 대문자로 다시 만든다) */
type CfbContainer = ReadCfbContainer

/** 최대 섹션 수 — 비정상 파일에 의한 무한 루프 방지 */
const MAX_SECTIONS = 100
/** 누적 압축 해제 최대 크기 (100MB) */
const MAX_TOTAL_DECOMPRESS = 100 * 1024 * 1024
/** 열기 암호 HWP 를 암호 없이 받았을 때 안내: 패치도 같은 문장으로 거절해 MCP·CLI 가 도구에 맞는 안내로 바꾼다 */
export const HWP5_PASSWORD_REQUIRED = "암호로 보호된 HWP 문서입니다. password 옵션에 열기 암호를 지정하세요."

/**
 * 열린 HWP5 컨테이너 — 파서와 렌더 어댑터(#75 Task 7)가 공유하는 스트림 접근 계층.
 * strict CFB → lenient 폴백, DRM 거부, 암호 문서 복호(findStream 에 내장), 압축·배포용 플래그.
 */
export interface Hwp5Container {
  cfb: CfbContainer | null
  lenientCfb: LenientCfbContainer | null
  header: HwpFileHeader
  compressed: boolean
  distribution: boolean
  encrypted: boolean
  /** 스트림 읽기 — 암호 문서는 복호를 거친다 */
  findStream: (path: string) => Buffer | null
  warnings: ParseWarning[]
}

export function openHwp5Container(buffer: Buffer, options?: Pick<ParseOptions, "password">): Hwp5Container {
  // CFB 파싱: strict 먼저, 실패 시 lenient 폴백
  let cfb: CfbContainer | null = null
  let lenientCfb: LenientCfbContainer | null = null
  const warnings: ParseWarning[] = []

  try {
    // 라이브러리 parse 와 같은 결과를 스트림 사본 없이(컨테이너 전체를 한 번 더 복사하지 않는다)
    cfb = readCfb(buffer)
  } catch {
    try {
      lenientCfb = parseLenientCfb(buffer)
      warnings.push({ message: "손상된 CFB 컨테이너 — lenient 모드로 복구", code: "LENIENT_CFB_RECOVERY" })
    } catch {
      throw new KordocError("CFB 컨테이너 파싱 실패 (strict 및 lenient 모두)")
    }
  }

  // CFB 래퍼: strict/lenient 통합 인터페이스
  const readRawStream = (path: string): Buffer | null => {
    if (cfb) {
      const entry = findCfb(cfb, path)
      return entry?.content ? Buffer.from(entry.content) : null
    }
    return lenientCfb!.findStream(path)
  }

  const headerData = readRawStream("/FileHeader")
  if (!headerData) throw new KordocError("FileHeader 스트림 없음")
  const header = parseFileHeader(headerData)
  if (header.signature !== "HWP Document File") throw new KordocError("HWP 시그니처 불일치")
  if (header.flags & FLAG_DRM) throw new KordocError("DRM 보호된 HWP는 지원하지 않습니다")

  // 비밀번호 암호 문서 — FileHeader 외 모든 스트림이 AES-CFB 로 암호화되어 있다.
  // 복호를 findStream 래퍼에 끼워 넣어 이후 경로가 평문 문서와 같아지게 한다.
  const encrypted = (header.flags & FLAG_ENCRYPTED) !== 0
  if (encrypted) {
    if (!options?.password) {
      throw new KordocError(HWP5_PASSWORD_REQUIRED)
    }
    assertSupportedEncryptVersion(readEncryptVersion(headerData))
  }
  const password = encrypted ? options!.password! : undefined
  const findStream = (path: string): Buffer | null => {
    const raw = readRawStream(path)
    if (!raw || !password) return raw
    return decryptPasswordStream(raw, password)
  }

  const compressed = (header.flags & FLAG_COMPRESSED) !== 0
  const distribution = (header.flags & FLAG_DISTRIBUTION) !== 0

  // 암호 문서는 여기서 비밀번호를 검증한다 — DocInfo·섹션 파싱은 실패를 경고로 흡수해서,
  // 오답으로 나온 난수 데이터가 "성공했는데 내용이 쓰레기"인 결과로 흘러가기 때문이다.
  if (encrypted) {
    const rawDocInfo = findStream("/DocInfo")
    if (!rawDocInfo) throw new KordocError("DocInfo 스트림 없음")
    let docInfoData: Buffer
    try {
      docInfoData = compressed ? decompressStream(rawDocInfo) : rawDocInfo
    } catch {
      throw new KordocError("비밀번호가 일치하지 않거나 암호화 데이터가 손상되었습니다.")
    }
    assertDecryptedDocInfo(docInfoData, readRecords)
  }

  return { cfb, lenientCfb, header, compressed, distribution, encrypted, findStream, warnings }
}

/** 저장된 검사값과 푼 내용이 다른 스트림 경고 (section 0 은 DocInfo). 열기 암호 문서는 꼬리 자리가 다르고 표본이 한 건뿐이라 견주지 않는다 */
const damagedWarning = (section: number): ParseWarning => ({
  ...(section ? { page: section } : {}),
  message: `${section ? `섹션 ${section}` : "문서 정보(DocInfo)"}의 저장된 검사값(CRC32)이 푼 내용과 달라 ${section ? "글이" : "번호·서식이"} 손상됐을 수 있습니다`, code: "PARTIAL_PARSE",
})

/** DocInfo 원시 레코드 (best-effort) — 렌더 어댑터가 FACE_NAME·BORDER_FILL 등 파서가 안 쓰는 레코드를 읽는다 */
export function readHwp5DocInfoRecords(c: Hwp5Container): HwpRecord[] | null {
  try {
    const raw = c.findStream("/DocInfo")
    if (!raw) return null
    const check: StreamCheck = {}
    const records = readRecords(c.compressed ? decompressStream(raw, undefined, c.encrypted ? undefined : check) : raw)
    if (check.damaged) c.warnings.push(damagedWarning(0))
    return records
  } catch {
    return null
  }
}

/** 섹션 원시 스트림: 배포용은 복호+압축해제 완료, 그 외는 readHwp5SectionRecords 가 압축을 푼다. 못 읽은 구역은 null 자리 + PARTIAL_PARSE 경고 */
export function readHwp5SectionStreams(c: Hwp5Container, warnings: ParseWarning[] = c.warnings): Array<Buffer | null> {
  return c.distribution
    ? findViewTextSections(c, warnings)
    : c.encrypted
      ? collectSections(i => c.findStream(`/BodyText/Section${i}`), warnings)
      : (c.cfb ? findSections(c.cfb, warnings) : findSectionsLenient(c.lenientCfb!, warnings))
}

/**
 * 구역 스트림을 번호 차례로 모은다. 사이에 없는 번호(디렉터리 항목이 깨짐)는 null 로 자리를 남기고 경고한 뒤 다음 구역으로 간다.
 * 종전엔 첫 빈 번호에서 멈춰 다섯 구역 문서가 첫 구역만 남고도 경고 없이 성공했다(17,273자가 7,009자).
 * 앞쪽 번호가 없는 것(0번부터 매기지 않은 파일)은 자리를 남기지 않는다: 빠진 구역은 문서 정보의 구역 수로 알린다(sectionLimitWarning)
 */
export function collectSections(read: (i: number) => Buffer | null, warnings: ParseWarning[], limit = MAX_SECTIONS): Array<Buffer | null> {
  const out: Array<Buffer | null> = []
  let first = 0
  for (let i = 0; i < limit; i++) {
    const s = read(i)
    if (!s?.length) {
      // 상한을 더 크게 준 쪽(변경 추적 사본)도 100번 뒤로는 첫 빈 번호에서 멈춘다: 적힌 구역 수(u16)만큼 없는 이름을 찾으면 항목 8,000개
      // 1.5MB 파일의 느슨한 읽기가 7초였다
      if (i >= MAX_SECTIONS) break
      continue
    }
    if (out.length === 0) first = i
    while (first + out.length < i) {
      out.push(null)
      warnings.push({ page: out.length, message: `섹션 ${first + out.length} 스트림을 찾지 못해 그 구역 내용이 빠졌습니다`, code: "PARTIAL_PARSE" })
    }
    out.push(s)
  }
  return out
}

/**
 * 변경 추적으로 구역 끝까지 지워져 앞 구역에 합쳐진 구역 번호. 한컴은 합친 최종본을 합쳐진 구역 자리(BodyText)마다 똑같이 저장한다: 바로 앞 구역과
 * 바이트까지 같고 ViewText 첫 문단이 앞 문단에 합쳐진(문단 머리 @22) 구역이다. 그대로 읽으면 같은 글이 구역 수만큼 되풀이된다
 * (rhwp issue7587 track_change_deleted_sections 한컴 2020 PDF 2쪽: 세 구역에 같은 두 쪽이 있어 [양식1]이 세 번, 6쪽이었다)
 */
export function joinedSections(c: Hwp5Container, sections: Array<Buffer | null>): Set<number> {
  const out = new Set<number>()
  if (c.distribution || c.encrypted || !(c.header.flags & FLAG_TRACK_CHANGES)) return out
  for (let i = 1; i < sections.length; i++) {
    const own = sections[i], prev = sections[i - 1]
    if (!own || !prev || !own.equals(prev)) continue
    try {
      const raw = c.findStream(`/ViewText/Section${i}`)
      const head = raw ? readRecords(c.compressed ? decompressStream(Buffer.from(raw)) : Buffer.from(raw), undefined, 1)[0] : undefined
      if (head?.tagId === TAG_PARA_HEADER && head.data.length >= 24 && head.data.readUInt16LE(22) === 1) out.add(i)
    } catch { /* ViewText 가 깨졌으면 합쳐졌는지 알 수 없다: 구역을 그대로 읽는다 */ }
  }
  return out
}

/** 구역 수 대조: 찾은 구역이 DocInfo 문서 속성의 구역 수(declared)보다 적거나, 상한까지만 읽었는데 넘는 구역이 있으면 PARTIAL_PARSE 경고.
 *  상한을 넘는 구역은 declared, 없으면 상한 다음 구역 스트림이 있는지로 본다 */
export function sectionLimitWarning(c: Hwp5Container, count: number, declared: number): ParseWarning | null {
  if (count !== MAX_SECTIONS) { // 상한보다 많은 것은 상한 없이 찾은 변경 추적 사본
    return declared > count ? { message: `구역 ${declared}개 중 ${count}개만 찾아 나머지 구역 내용이 빠졌습니다`, code: "PARTIAL_PARSE" } : null
  }
  if (declared <= MAX_SECTIONS && !c.findStream(`/${c.distribution ? "ViewText" : "BodyText"}/Section${MAX_SECTIONS}`)) return null
  return { message: `구역 ${declared > MAX_SECTIONS ? `${declared}개` : `${MAX_SECTIONS}개 넘게`} 중 앞 ${MAX_SECTIONS}개만 읽었습니다`, code: "PARTIAL_PARSE" }
}

/** 섹션 스트림 → 레코드 (누적 압축해제 상한). 실패한 섹션은 null + PARTIAL_PARSE 경고(스트림이 없는 null 자리는 이미 경고했다).
 *  레코드 수는 문서 전체로 maxRecords 까지: 넘으면 거기서 멈추고 PARTIAL_PARSE 경고(구역마다 따로 세면 구역 수만큼 메모리가 늘어난다) */
export function readHwp5SectionRecords(c: Hwp5Container, sections: Array<Buffer | null>, warnings: ParseWarning[], maxRecords = MAX_RECORDS): (HwpRecord[] | null)[] {
  return decodeHwp5Sections(c, sections, warnings, maxRecords).map(section => section?.records ?? null)
}

/** records 는 쪽·렌더가 쓰는 레코드(변경 추적 문서는 ViewText 줄 캐시를 옮겨 심은 것). bodyRecords 는 그때의 BodyText 원래 레코드:
 *  차트 조판 사본은 data 바이트 위의 레코드 자리로 구역을 다시 쓰므로 원래 레코드를 써야 한다 */
interface DecodedSection { data: Buffer; records: HwpRecord[]; bodyRecords?: HwpRecord[]; truncated?: boolean }

function decodeHwp5Sections(c: Hwp5Container, sections: Array<Buffer | null>, warnings: ParseWarning[], maxRecords = MAX_RECORDS): (DecodedSection | null)[] {
  const out: (DecodedSection | null)[] = []
  let totalDecompressed = 0
  let recordsLeft = maxRecords
  // 변경 추적 문서는 한컴이 ViewText 로 조판해 줄 캐시도 ViewText 에 있다(track-viewtext.ts). 글은 BodyText 그대로 쓴다
  const track = !c.distribution && !c.encrypted && (c.header.flags & FLAG_TRACK_CHANGES) !== 0
  let isHidden: ((tag: number) => boolean) | undefined
  const viewTextSegs = (si: number, records: HwpRecord[]): HwpRecord[] | null => {
    try {
      const raw = c.findStream(`/ViewText/Section${si}`)
      if (!raw) return null
      const view = c.compressed ? decompressStream(Buffer.from(raw)) : Buffer.from(raw)
      totalDecompressed += view.length
      if (totalDecompressed > MAX_TOTAL_DECOMPRESS) throw new KordocError("총 압축 해제 크기 초과 (decompression bomb 의심)")
      if (!isHidden) {
        const info = c.findStream("/DocInfo")
        isHidden = trackHiddenTags(info ? readRecords(c.compressed ? decompressStream(Buffer.from(info)) : Buffer.from(info)) : [])
      }
      return withViewTextLineSegs(records, readRecords(view, undefined, recordsLeft), isHidden)
    } catch (err) {
      if (err instanceof KordocError) throw err
      return null
    }
  }
  for (let si = 0; si < sections.length; si++) {
    const raw = sections[si]
    if (!raw) { out.push(null); continue }
    try {
      // 배포용 문서는 findViewTextSections에서 이미 복호화+압축해제 완료
      const check: StreamCheck = {}
      const data = (!c.distribution && c.compressed) ? decompressStream(Buffer.from(raw), undefined, c.encrypted ? undefined : check) : Buffer.from(raw)
      if (check.damaged) warnings.push(damagedWarning(si + 1))
      totalDecompressed += data.length
      if (totalDecompressed > MAX_TOTAL_DECOMPRESS) throw new KordocError("총 압축 해제 크기 초과 (decompression bomb 의심)")
      const info: { truncated?: boolean; cut?: boolean } = {}
      const records = readRecords(data, info, recordsLeft)
      recordsLeft -= records.length
      // 손상된 구역(압축 꼬리 CRC·크기 불일치, 잘림)은 BodyText 와 ViewText 의 대응을 믿을 수 없다
      const viewed = track && !info.truncated && !info.cut && !check.damaged ? viewTextSegs(si, records) : null
      out.push(viewed ? { data, records: viewed, bodyRecords: records, truncated: info.truncated } : { data, records, truncated: info.truncated })
      if (info.truncated) {
        warnings.push({ page: si + 1, message: `섹션 ${si + 1}: 문서 레코드 ${maxRecords.toLocaleString("en-US")}개 상한에서 읽기를 멈춰 뒤 내용이 빠졌습니다`, code: "PARTIAL_PARSE" })
      }
      // 비압축 구역의 사슬이 끊기면 해제 실패로도 안 드러난다(코퍼스 구역 1,838개는 모두 레코드 경계에서 끝난다)
      if (info.cut) warnings.push({ page: si + 1, message: `섹션 ${si + 1}: 레코드가 중간에 잘려 뒤 내용이 빠졌습니다`, code: "PARTIAL_PARSE" })
    } catch (secErr) {
      if (secErr instanceof KordocError) throw secErr
      out.push(null)
      warnings.push({ page: si + 1, message: `섹션 ${si + 1} 파싱 실패: ${secErr instanceof Error ? secErr.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
    }
  }
  return out
}

/** BinData 스토리지 — storageId(16진 BIN%04X) → 바이트(항목별 압축 정규화) */
/** releaseRaw: 항목을 푼 뒤 압축 바이트(컨테이너 스트림 포함)를 놓는다. 같은 컨테이너로 BinData 를 다시 읽지 않는 쪽만 */
export function readHwp5BinData(c: Hwp5Container, releaseRaw = false, budget?: BinBudget): Map<number, { data: Buffer; name: string }> {
  const readStream = c.encrypted ? c.findStream : undefined
  return c.cfb
    ? collectHwp5BinData(c.cfb.FileIndex, readStream, c.warnings, releaseRaw, budget)
    : collectHwp5BinDataLenient(c.lenientCfb!, readStream, c.warnings, releaseRaw, budget)
}

/** budget 은 그림 인라인(inlineImages)이 쓰는 문서 그림 화소 예산(parse 가 문서마다 하나).
 *  probe: reflowPages 로 렌더러가 그린 쪽(parseHwp 가 섹션 근사 결과를 보고 다시 읽을 때) */
export function parseHwp5Document(buffer: Buffer, options?: ParseOptions & HiddenCommentOptions, budget?: PixelBudget, probe?: PageProbe): InternalParseResult {
  const c = openHwp5Container(buffer, options)
  const { cfb, lenientCfb, compressed, encrypted, findStream, warnings } = c

  const metadata: DocumentMetadata = {
    version: `${c.header.versionMajor}.x`,
  }
  if (cfb) extractHwp5Metadata(cfb, metadata)

  // DocInfo 파싱 (스타일 정보 추출)
  // 암호 문서는 복호를 거치는 findStream 경로로 — cfb 직접 접근은 암호문을 읽는다
  const docInfo = cfb && !encrypted
    ? parseDocInfoStream(cfb, compressed, warnings)
    : parseDocInfoFromStream(findStream("/DocInfo"), compressed, encrypted ? undefined : warnings)
  if (!docInfo) warnings.push({ message: "문서 정보(DocInfo)를 읽지 못해 문단 번호·글머리표·제목 판정·글자 서식이 빠졌습니다", code: "PARTIAL_PARSE" })

  const streams = readHwp5SectionStreams(c)
  if (streams.length === 0) throw new KordocError("섹션 스트림을 찾을 수 없습니다")
  const sectionCap = sectionLimitWarning(c, streams.length, docInfo?.sectionCount ?? 0)
  // 앞 구역에 합쳐진 구역의 사본은 빼고 읽는다. 구역 번호(렌더 기록의 구역 이름)는 파일에 적힌 차례다
  const joined = joinedSections(c, streams), sectionNo = streams.map((_, i) => i).filter(i => !joined.has(i)), sections = sectionNo.map(i => streams[i])
  if (sectionCap) warnings.push(sectionCap)

  // (#66) 1단계: 섹션 레코드 확보 + 실제 페이지 프리패스 — 조판 캐시(PARA_LINE_SEG)가
  // 전 섹션에서 신뢰 가능하면 layout 모드(실제 페이지), 아니면 종전 섹션 근사.
  const decodedSections = decodeHwp5Sections(c, sections, warnings)
  const sectionRecords = decodedSections.map(section => section?.records ?? null)
  // 글자 모양 id → 글자 크기(기준 크기 @42, 1000 = 10pt). 칸 줄 정보 없는 글 칸의 높이 근거를 따질 때 쓴다(#380)
  const charSize = (id: number): number | undefined => docInfo?.charShapes[id]?.fontSize || undefined
  // 문단 모양 id → 번호 문단(머리 종류 2). 칸 저장 높이를 넘는 낡은 번호 문단 칸 캐시를 가린다(staleNumberCell)
  const numberPara = (id: number): boolean => docInfo?.paraShapes[id]?.headType === 2
  // 옛 HWP 형식(5.1 미만) 저장본은 표 높이(sz)를 넘는 여러 행 칸이 흐름 행 높이를 정하지 않는다(FlowTable.spanCap)
  const spanCap = c.header.versionMajor === 5 && c.header.versionMinor < 1
  // 문단 모양 id → 문단 위 간격(HWPUNIT). 글 없는 앵커 문단의 첫 줄은 위 간격 아래에 저장된다(문단 기준 표는 그 위 문단 자리에서 시작)
  // 저장값은 HWPUNIT 의 2배다. 홀수는 글자 단위 몫 × 5(HWPX 변환 header.ts 의 HwpUnitChar 갈래와 같은 해석)
  const spaceBefore = (id: number): number => {
    const v = docInfo?.paraShapes[id]?.spaceBefore ?? 0
    return v % 2 === 0 ? v / 2 : Math.trunc(v / 2) * 5
  }
  const sectionDetects: (Hwp5SectionPageDetect | null)[] = sectionRecords.map(r => r ? detectHwp5SectionPages(r, charSize, numberPara, spanCap, spaceBefore) : null)
  // 표 순번(sourceId) 프리패스 — 렌더 어댑터(#75)와 같은 규칙(table-ids.ts)
  const sectionTableIds: Map<number, string>[] = []
  {
    let base = 0
    for (const r of sectionRecords) {
      const ix = indexHwp5Tables(r ?? [], base)
      sectionTableIds.push(ix.ids)
      base += ix.count
    }
  }
  // reflowPages 두 번째 읽기: 캐시로 못 센 구역은 렌더러가 다시 짜 그린 쪽으로 센다(page-reflow-fallback.ts)
  if (probe) sectionDetects.forEach((d, i) => { if (d && !d.usable) sectionDetects[i] = hwp5RenderedPages(sectionRecords[i]!, sectionTableIds[i], probe.get(`Contents/section${sectionNo[i]}.xml`)) ?? d })

  const layoutPages = sectionDetects.length > 0 && sectionDetects.every(d => d != null && d.usable)
  const firstReflowed = layoutPages ? sectionDetects.findIndex(d => d?.reflowed) : -1
  const reflowFrom = firstReflowed < 0 ? undefined : sectionDetects.slice(0, firstReflowed).reduce((sum, d) => sum + d!.pages, 0) + 1
  metadata.pageMode = reflowFrom != null ? "reflow" : layoutPages ? "layout" : "section"
  // 문서 끝의 빈 구역(글·개체·바탕쪽 없음)과 마지막 구역 끝 쪽 나누기 빈 문단 쪽은 세지 않는다. 렌더러도 찍지 않는다(page-trail-break.ts)
  const tailBlank = hwp5TailPages(sectionRecords, sectionDetects)
  metadata.pageCount = layoutPages
    ? Math.max(sectionDetects.reduce((sum, d) => sum + (d?.pages ?? 0), 0) - tailBlank, 1)
    : sections.length
  const pageFilter = options?.pages ? parsePageRange(options.pages, metadata.pageCount) : null
  if (pageFilter && !layoutPages) {
    warnings.push({ code: "PAGE_BOUNDARY_APPROXIMATE", message: "조판 캐시가 없어 pages 필터를 섹션 단위 근사로 적용했습니다" })
  }

  // 2단계: 본문 파싱 — layout 모드는 전 섹션 파싱 후 블록 단위 필터,
  // 섹션 근사는 종전(v4.7.2까지)처럼 섹션 스킵
  let bodyBlocks: IRBlock[] = []
  const doc = createHwp5DocState()
  doc.keepTrailingEmptyCols = options?.keepTrailingEmptyCols
  doc.includeFieldPlaceholders = options?.includeFieldPlaceholders
  doc.imageAlt = options?.imageAlt
  const hiddenSink = options?.[hiddenComments]
  if (hiddenSink) doc.hiddenComments = new Map()
  doc.trackChanges = (c.header.flags & FLAG_TRACK_CHANGES) !== 0
  // OLE 개체(차트·엑셀): BinData 는 개체를 처음 만날 때 한 번만 읽는다
  const oleData = new Map<number, Buffer | undefined>()
  const binBudget: BinBudget = { used: 0, warnings }
  let fallbackBins: ReturnType<typeof readHwp5BinData> | undefined
  let oleReadLimited = false
  const readOleStream = (path: string): Buffer | null => {
    if (!cfb || encrypted) return findStream(path)
    const entry = findCfb(cfb, path)
    const data = entry?.type === 2 ? entry.content : undefined
    return data ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null
  }
  let extensions: Map<number, string> | undefined
  const readOle = (storageId: number) => {
    if (!oleReadLimited && !oleData.has(storageId)) {
      extensions ??= new Map(docInfo?.binData.map(item => [item.storageId, item.extension]))
      const extension = extensions.get(storageId)
      const path = `/BinData/BIN${storageId.toString(16).padStart(4, "0")}`
      try {
        const raw = extension
          ? (/^[a-z0-9]+$/i.test(extension) ? readOleStream(`${path}.${extension}`) : null)
          : readOleStream(path + ".OLE") ?? readOleStream(path)
        oleData.set(storageId, raw ? normalizeBinPayload(raw, binBudget, path) : undefined)
      } catch (err) {
        oleReadLimited = err instanceof CfbReadLimitError
        binBudget.warnings?.push({ code: "SKIPPED_IMAGE", message: `${path} 을(를) 읽지 못했습니다: ${err instanceof Error ? err.message : "알 수 없는 오류"}` })
        oleData.set(storageId, undefined)
      }
    }
    return oleData.get(storageId)
  }
  const charts = new Map<number, IRBlock[]>()
  const renderCharts = options?.chartImages && options.images !== false
  // charts 옵션을 켰을 때만(차트·엑셀 개체). 원본 표 구조 모드(layoutTables "keep", 패치·양식)는 내지 않는다 — 표 서수가 원본 표와 어긋난다
  // 엑셀 개체 시트 글자 예산은 문서 하나에 하나(개체마다 새로 잡으면 개체 수만큼 곱해진다)
  const sheetText: SheetTextBudget = { left: MAX_SHEET_TEXT, cells: doc.tableBudget }
  if (options?.charts && options.layoutTables !== "keep") doc.oleBlocks = storageId => {
    if (!charts.has(storageId)) {
      let data = readOle(storageId)
      if (!data && !oleReadLimited) {
        fallbackBins ??= readHwp5BinData(c, false, binBudget)
        data = fallbackBins.get(storageId)?.data
      }
      charts.set(storageId, oleObjectBlocks(data, warnings, doc.tableBudget, sheetText))
    }
    return charts.get(storageId)!
  }
  const oleRefs = new Map<number, Map<string, number>>()
  const chartAnchorPages = new Map<number, Map<number, number>>()
  const chartTableAnchorPages = new Map<number, Map<number, Map<number, number>>>()
  let parsedSections = 0
  let pageBase = 0
  let uncertainFrom: number | undefined, cacheGapFrom: number | undefined, unsizedFrom: number | undefined
  for (let si = 0; si < sections.length; si++) {
    const records = sectionRecords[si]
    if (!records) continue
    const detect = sectionDetects[si]!
    if (layoutPages && detect.uncertainFrom != null) uncertainFrom ??= pageBase + detect.uncertainFrom + 1
    if (layoutPages && detect.cacheGapFrom != null) cacheGapFrom ??= pageBase + detect.cacheGapFrom + 1
    if (layoutPages && detect.unsizedFrom != null) unsizedFrom ??= pageBase + detect.unsizedFrom + 1
    if (!layoutPages && pageFilter && !pageFilter.has(si + 1)) continue
    try {
      const olePages = layoutPages && (renderCharts || doc.oleBlocks)
        ? hwp5OleAnchorPages(records, detect, pageBase) : undefined
      if (renderCharts && (!layoutPages || olePages?.anchors.size)) {
        if (olePages) chartAnchorPages.set(si, olePages.anchors)
        const { refs, tables } = hwp5OleControls(records, pageBase, layoutPages ? detect : undefined)
        if (refs.size) oleRefs.set(si, refs)
        if (tables.size) chartTableAnchorPages.set(si, tables)
      }
      const sectionBlocks = parseSection(records, docInfo, warnings, si + 1, doc,
        layoutPages ? { base: pageBase, pageAtPara: detect.pageAtPara, rowPages: detect.rowPages, rowEnds: detect.rowEnds, cellPages: detect.cellPages, ctrlPages: detect.ctrlPages, oleControlPages: olePages?.controls } : undefined, sectionTableIds[si])
      // 하나씩: push(...) 펼침은 블록 12만 개쯤에서 호출 스택이 넘쳐 구역째 빠졌다
      for (const b of sectionBlocks) bodyBlocks.push(b)
      parsedSections++
      options?.onProgress?.(parsedSections, sections.length)
    } catch (secErr) {
      if (secErr instanceof KordocError) throw secErr
      warnings.push({ page: si + 1, message: `섹션 ${si + 1} 파싱 실패: ${secErr instanceof Error ? secErr.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
    } finally {
      pageBase += detect.pages
    }
  }
  // 문서의 메모 글은 모두 마지막 구역 끝에 있다(HWP 5.0 명세 3.3): 제 구역 목록에 없는 앞 구역 메모를 거기서 채운다
  const lastSection = sectionRecords.at(-1)
  if (doc.unlistedMemos.length && lastSection) fillMemoTexts(lastSection, doc.unlistedMemos)
  if (uncertainFrom != null) warnings.push(tablePageWarning(uncertainFrom))
  if (cacheGapFrom != null) warnings.push(tableCacheWarning(cacheGapFrom))
  if (unsizedFrom != null) warnings.push(tableUnsizedWarning(unsizedFrom))
  if (reflowFrom != null) warnings.push(reflowPageWarning(reflowFrom))
  // 칸 예산으로 표 대신 칸 글을 문단으로 낸 표가 있으면 경고 하나
  const budgetWarning = tableBudgetWarning(doc.tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)

  // layout 모드 페이지 필터 — 실제 페이지 기준 블록 필터링
  if (pageFilter && layoutPages) {
    // 쪽을 넘는 표는 행이 놓인 쪽마다 갈라 그 쪽 행만 남긴다(#369)
    bodyBlocks = splitRowPagedTables(bodyBlocks).filter(b => b.pageNumber != null && pageFilter.has(b.pageNumber))
  }

  // 머리말은 문서 맨 앞, 꼬리말은 맨 뒤에 1회 출력
  const blocks: IRBlock[] = [...doc.headerBlocks, ...bodyBlocks, ...doc.footerBlocks]

  // BinData에서 이미지 추출 — 전체 파싱 시 본문 미참조 BinData 이미지도 스윕.
  // 스윕은 DocInfo BIN_DATA 가 선언한 스토리지만 — 선언 없는 BIN 스트림은 편집으로 지운 그림이 컨테이너에 남은 것이라
  // 문서 끝에 붙이면 지난 판 그림이 섞인다. 선언을 읽지 못했으면(DocInfo 손상) 종전대로 모두 스윕
  // 변경 추적으로 지운 그림의 스토리지도 스윕하지 않는다 — 본문에서 뺀 그림이 문서 끝에 되살아나지 않게 (HWPX deletedImageRefs 대칭)
  const declaredBins = new Set((docInfo?.binData ?? []).filter(b => b.kind !== "link").map(b => b.storageId))
  const sweepAll = declaredBins.size === 0
  for (const id of doc.deletedImageIds ?? []) declaredBins.delete(id)
  const sweep = !pageFilter && (sweepAll ? true : declaredBins)
  const images = cfb
    ? extractHwp5Images(cfb.FileIndex, blocks, warnings, sweep, encrypted ? findStream : undefined)
    : extractHwp5ImagesLenient(lenientCfb!, blocks, warnings, sweep, encrypted ? findStream : undefined)

  // 레이아웃 테이블 해체 (heading 감지 전에 수행하여 해체된 텍스트도 heading 감지 대상). 칸 테두리가 보이는 표는 풀지 않는다 —
  // 종전엔 3행 이하·글 많은 표를 테두리와 상관없이 풀어 같은 문서의 HWPX 표 118개가 사라지고 틀 안 중첩표가 바깥 단부터 풀렸다.
  // 틀 표 풀기보다 먼저 한다: 틀 풀기가 남긴 띠 표(별지 서식 "첨부서류 | 1. … | 수수료" 1×3)를 이 해체가 다시 문단으로 흩지 않게
  // 표로 남는 칸도 칸 안 블록에 놓인 쪽을 단다(칸 문단이 여러 쪽에 놓인 칸)
  stampCellParaPages(blocks)
  let flatBlocks = flattenLayoutTables(blocks)
  // 보이지 않는 틀 표 풀기 (v4.17.0) — 칸 테두리로 선 없는 틀은 글로, 칸으로 조립한 분수는 수식으로
  if (options?.layoutTables !== "keep") {
    flatBlocks = unframeLayoutTables(flatBlocks, !!options?.keepTrailingEmptyCols)
    liftCellPages(flatBlocks)
  }
  if (options?.keepTrailingEmptyCols) showEmptyColumnTables(flatBlocks)
  // 페이지 레이아웃 표의 반복 러닝 헤더 중복 제거 — opt-in (기본 off).
  // 위치 정보가 없는 HWP5 특성상 정당한 번호매김 반복(붙임별 재번호)까지 오삭제할 수
  // 있어 옵션이 켜졌을 때만 수행하고, 실제 제거가 있으면 경고로 가시화한다.
  if (options?.dedupeRunningHeaders) {
    const deduped = dedupeRunningHeaders(flatBlocks)
    const removed = flatBlocks.length - deduped.length
    if (removed > 0) warnings.push({ message: `반복 러닝 헤더 ${removed}개 제거`, code: "HIDDEN_TEXT_FILTERED" })
    flatBlocks = deduped
  }

  // 스타일 기반 헤딩 감지
  if (docInfo) {
    detectHwp5Headings(flatBlocks, docInfo, doc.tocTexts)
  }

  // outline 구축
  const outline: OutlineItem[] = flatBlocks
    .filter(b => b.type === "heading" && b.level && b.text)
    .map(b => ({ level: b.level!, text: b.text!, pageNumber: b.pageNumber }))

  let markdown = blocksToMarkdown(flatBlocks, { tableFormat: options?.tableFormat })
  // 이미지 인라인 옵션 — BMP→PNG 압축 후 base64 data URI 로 치환 (AI 에이전트 자체 완결형 마크다운)
  if (options?.inlineImages && options.images !== false && images.length > 0) {
    try {
      markdown = inlineImagesIntoMarkdown(markdown, images, { compress: true, budget })
    } catch (inlineErr) {
      // 설계 계약상 bmpToPng 는 실패 시 null 을 반환하지만, 극단 입력·Node 버전차로 할당이
      // throw 하면 전체 파싱이 죽지 않도록 원본(비인라인) 마크다운을 유지하고 경고만 남긴다.
      warnings.push({ message: `이미지 인라인 실패 — 원본 파일 참조로 폴백: ${inlineErr instanceof Error ? inlineErr.message : "알 수 없는 오류"}`, code: "SKIPPED_IMAGE" })
    }
  }
  const memos = doc.memos.length ? locateMemoBlocks(flatBlocks, doc.memos, warnings) : undefined
  if (hiddenSink) hiddenSink.texts = [...doc.hiddenComments!.values()]
  reportInvisible(doc.invisible.log, flatBlocks, warnings, { pages: pageFilter ?? undefined })
  let chartSource: ReturnType<typeof prepareChartRenderSource> | undefined
  if (renderCharts) {
    if (sectionCap && sections.length === MAX_SECTIONS) {
      warnings.push({ code: "SKIPPED_IMAGE", message: "본문 구역 수 상한을 넘어 차트 그림을 생략했습니다" })
      chartSource = { chartRenderBuffer: null }
    } else {
      // 차트를 담은 OLE 개체(rhwp 가 차트로 그리는 개체)가 없으면 문서 조판을 부르지 않는다. 읽기 상한에 걸려 모르면 조판한다
      const chartOles = new Map<number, boolean>()
      const holdsChart = (record: HwpRecord): boolean => {
        const id = record.data.length >= 14 ? record.data.readUInt16LE(12) : 0
        if (!chartOles.has(id)) {
          const entry = id ? docInfo?.binData[id - 1] : undefined
          const data = entry && entry.kind !== "link" && entry.storageId ? readOle(entry.storageId) : undefined
          chartOles.set(id, data ? oleHoldsChart(data) : oleReadLimited)
        }
        return chartOles.get(id)!
      }
      chartSource = prepareChartRenderSource(c, sections, decodedSections, chartAnchorPages, chartTableAnchorPages, holdsChart, layoutPages ? sectionDetects : undefined)
      if (chartSource.chartAnchorPages && !chartSource.chartRenderBuffer && metadata.pageMode === "layout" && metadata.pageCount > 1
        && !encrypted && !c.distribution && !warnings.some(w => w.code === "PARTIAL_PARSE") && completeOleRefs(decodedSections, oleRefs)) {
        chartSource.completeChartOleRefs = oleRefs
      }
    }
  }
  const readChartOle: InternalParseResult["readChartOle"] = async (section, paragraph, control, renderWarnings, cell) => {
    const id = oleRefs.get(section)?.get(`${paragraph}:${control}:${cell ?? ""}`)
    const entry = id && docInfo?.binData[id - 1]
    if (entry && entry.kind !== "link" && entry.storageId) {
      binBudget.warnings = renderWarnings
      return readOle(entry.storageId)
    }
  }
  return { markdown, blocks: flatBlocks, metadata, outline: outline.length > 0 ? outline : undefined, warnings: warnings.length > 0 ? warnings : undefined, images: images.length > 0 ? images : undefined, memos, ...chartSource, ...(oleRefs.size ? { readChartOle } : {}), ...(layoutPages ? {} : { probeSize: hwp5ProbeSize(sectionRecords) }) }
}

function completeOleRefs(decoded: (DecodedSection | null)[], refs: Map<number, Map<string, number>>): boolean {
  try {
    return decoded.every((section, index) => {
      const addresses = refs.get(index)
      let count = 0
      for (const record of completeChartSection(section, false).records) {
        if (record.tagId === TAG_SHAPE_COMPONENT_OLE) count++
      }
      if (addresses) for (const id of addresses.values()) if (!id) return false
      return count === (addresses?.size ?? 0)
    })
  } catch {
    return false
  }
}

/** 조판 엔진이 ViewText의 지운 개체를 그리지 않도록 파서가 본 섹션만 담은 사본을 만든다. */
function prepareChartRenderSource(
  c: Hwp5Container,
  sections: Array<Buffer | null>,
  decoded: (DecodedSection | null)[],
  chartAnchorPages: Map<number, Map<number, number>>,
  chartTableAnchorPages: Map<number, Map<number, Map<number, number>>>,
  holdsChart: (oleRecord: HwpRecord) => boolean,
  detects?: (Hwp5SectionPageDetect | null)[],
): Pick<InternalParseResult, "chartRenderBuffer" | "chartAnchorPages" | "chartTableAnchorPages" | "completeChartOleRefs"> {
  const { cfb, lenientCfb, distribution, compressed, encrypted, header, warnings } = c
  const track = Boolean(header.flags & FLAG_TRACK_CHANGES)
  const fullPaths = cfb?.FullPaths
  const root = fullPaths?.[0]
  const hasView = root && fullPaths
    ? fullPaths.some(path => path.slice(root.length).toLowerCase().startsWith("viewtext/"))
    : lenientCfb?.hasStorage("/ViewText")
  const copy = track || (!distribution && !!hasView) || decoded.some(section => section?.truncated)
  const aesPadded = distribution && !compressed
  // 차트를 담은 OLE 개체가 없으면(엑셀 개체 등만 있어도) 조판하지 않는다
  let noOleRecords = false
  try {
    noOleRecords = decoded.every(section => !completeChartSection(section, aesPadded).records
      .some(record => record.tagId === TAG_SHAPE_COMPONENT_OLE && holdsChart(record)))
  } catch { /* 손상된 섹션은 기존 조판 경로에서 처리한다. */ }
  if (noOleRecords && !copy) return { chartRenderBuffer: null }
  if (!copy && !chartAnchorPages.size && !noOleRecords) return {}

  try {
    if (!cfb?.FileIndex || !fullPaths || !root || (distribution && encrypted)) throw new Error("본문 스트림을 확인할 수 없습니다")
    const paths = fullPaths.map(path => path.startsWith(root) ? path.slice(root.length) : "")
    const source = distribution ? "viewtext" : "bodytext"
    const sourcePaths = paths.map(path => path.toLowerCase())
      .filter(path => path.startsWith(source + "/") && /^section\d+$/.test(path.slice(source.length + 1)))
    if (sourcePaths.length !== sections.length || sections.some((_, i) => !sourcePaths.includes(`${source}/section${i}`))) {
      throw new Error("본문 섹션 경로가 일치하지 않습니다")
    }
    if (noOleRecords) return { chartRenderBuffer: null }
    if (!copy) return { chartAnchorPages, ...(chartTableAnchorPages.size ? { chartTableAnchorPages } : {}) }

    const render = writer.utils.cfb_new()
    for (const [i, originalPath] of paths.entries()) {
      const path = originalPath.toLowerCase()
      const entry = cfb.FileIndex[i]
      if (!originalPath || entry?.type !== 2 || path === "\x01sh33tj5" || path.startsWith("viewtext/") || path.startsWith("bodytext/")) continue
      if (!entry.content) continue
      const data = path === "fileheader" || !encrypted ? entry.content : c.findStream("/" + originalPath)
      if (!data) throw new Error("조판 스트림을 읽을 수 없습니다")
      if (path === "fileheader") {
        const plainHeader = Buffer.from(data)
        plainHeader.writeUInt32LE((header.flags & ~(FLAG_TRACK_CHANGES | FLAG_DISTRIBUTION | FLAG_ENCRYPTED)) >>> 0, 36)
        writer.utils.cfb_add(render, "/FileHeader", plainHeader, { unsafe: true })
      } else {
        writer.utils.cfb_add(render, "/" + originalPath, data, { unsafe: true })
      }
    }
    let readableSections = 0
    let pageBase = 0
    for (let i = 0; i < decoded.length; i++) {
      let section: DecodedSection | undefined
      let stream: Buffer
      try {
        section = completeChartSection(decoded[i], aesPadded)
        const final = track ? suppressDeletedChartReferences(section.data, section.records) : section.data
        const original = sections[i]
        stream = !distribution && final === section.data && original ? original : compressed ? deflateRawSync(final) : final
        readableSections++
      } catch {
        chartAnchorPages.delete(i)
        chartTableAnchorPages.delete(i)
        warnings.push({
          code: "SKIPPED_IMAGE", page: detects ? pageBase + 1 : i + 1,
          message: `섹션 ${i + 1}의 최종 본문을 확인할 수 없어 차트 그림을 생략했습니다`,
        })
        const placeholder = chartlessSection(section ?? (aesPadded ? null : decoded[i]))
        stream = compressed ? deflateRawSync(placeholder) : placeholder
      }
      writer.utils.cfb_add(render, `/BodyText/Section${i}`, stream, { unsafe: true })
      pageBase += detects?.[i]?.pages ?? 0
    }
    return readableSections
      ? {
          chartRenderBuffer: toArrayBuffer(writer.write(render, { type: "buffer" })),
          ...(chartAnchorPages.size ? { chartAnchorPages } : {}),
          ...(chartTableAnchorPages.size ? { chartTableAnchorPages } : {}),
        }
      : { chartRenderBuffer: null }
  } catch {
    if (!copy) return {}
    warnings.push({ code: "SKIPPED_IMAGE", message: "조판용 최종 본문을 확인할 수 없어 차트 그림을 생략했습니다" })
    return { chartRenderBuffer: null }
  }
}

function chartlessSection(section: DecodedSection | null): Buffer {
  if (section) {
    const data = section.data, records = section.bodyRecords ?? section.records
    const end = chartSectionEnd(data, records[records.length - 1])
    // 잘린 꼬리를 버리고, 조판을 위해 온전한 레코드의 크기는 유지한다.
    if (end > 0) {
      try { return clearSectionOleReferences(data.subarray(0, end), records) } catch { /* 빈 문단으로 대체 */ }
    }
  }
  // 읽을 수 있는 본문이 없어도 렌더러가 다음 섹션의 서수를 유지할 수 있도록 빈 문단을 둔다.
  const blank = Buffer.alloc(26)
  blank.writeUInt32LE(TAG_PARA_HEADER | (22 << 20))
  blank.writeUInt32LE(0x80000000, 4)
  return blank
}

function chartSectionEnd(data: Buffer, last: HwpRecord | undefined): number {
  return last ? last.data.byteOffset + last.data.length - data.byteOffset : 0
}

function completeChartSection(section: DecodedSection | null, aesPadded: boolean): DecodedSection {
  if (!section || section.truncated) throw new Error("본문 섹션을 읽을 수 없습니다")
  const data = section.data, records = section.bodyRecords ?? section.records
  const canHavePadding = aesPadded && data.length % 16 === 0
  let count = records.length
  // 압축하지 않은 배포용 본문은 AES 블록 끝을 0으로 채운다. readRecords 는 0 네 바이트를 빈 태그 0으로 읽는다.
  while (canHavePadding && count > 0) {
    const { tagId, level, size } = records[count - 1]
    if (tagId !== 0 || level !== 0 || size !== 0) break
    count--
    if (records.length - count === 4) throw new Error("배포용 본문의 AES 패딩이 너무 깁니다")
  }
  const end = chartSectionEnd(data, records[count - 1])
  if (end === data.length) return section.bodyRecords ? { data, records } : section
  const tail = data.subarray(end)
  if (!canHavePadding || tail.length >= 16 || tail.some(byte => byte !== 0)) {
    throw new Error("본문 섹션 레코드가 잘렸습니다")
  }
  return { data: data.subarray(0, end), records: records.slice(0, count) }
}

/** DocInfo 스트림 파싱 (best-effort) */
function parseDocInfoStream(cfb: CfbContainer, compressed: boolean, warnings: ParseWarning[]): HwpDocInfo | null {
  const content = findCfb(cfb, "/DocInfo")?.content
  return content ? parseDocInfoFromStream(Buffer.from(content), compressed, warnings) : null
}

/** DocInfo — Buffer에서 직접 파싱 (lenient용) */
function parseDocInfoFromStream(raw: Buffer | null, compressed: boolean, warnings?: ParseWarning[]): HwpDocInfo | null {
  if (!raw) return null
  try {
    const check: StreamCheck = {}
    const data = compressed ? decompressStream(raw, undefined, warnings && check) : raw
    const info = parseDocInfo(readRecords(data))
    if (check.damaged) warnings?.push(damagedWarning(0))
    return info
  } catch {
    return null
  }
}

/** 메타데이터만 추출 (전체 파싱 없이) — MCP parse_metadata용 */
export function extractHwp5MetadataOnly(buffer: Buffer): DocumentMetadata {
  const cfb = readCfb(buffer)
  const headerEntry = findCfb(cfb, "/FileHeader")
  if (!headerEntry?.content) throw new KordocError("FileHeader 스트림 없음")
  const header = parseFileHeader(Buffer.from(headerEntry.content))
  if (header.signature !== "HWP Document File") throw new KordocError("HWP 시그니처 불일치")

  const metadata: DocumentMetadata = {
    version: `${header.versionMajor}.x`,
  }
  extractHwp5Metadata(cfb, metadata)

  const sections = findSections(cfb)
  metadata.pageCount = sections.length

  return metadata
}

/** 배포용 문서: ViewText/Section{N} 스트림을 복호화하여 반환. 푼 크기를 구역마다 누적해 상한을 넘으면 바로 멈춘다
 *  (종전엔 모든 구역을 다 푼 뒤 readHwp5SectionRecords 가 쟀다: 95MB 구역 10개를 한꺼번에 쥐어 RSS 1.4GB).
 *  복호·해제에 실패한 구역만 빼고 알린다(종전엔 그 구역부터 뒤를 경고 없이 버렸다). 하나도 못 풀면 실패 */
function findViewTextSections(c: Hwp5Container, warnings: ParseWarning[]): Array<Buffer | null> {
  let totalDecompressed = 0
  let broken = 0
  const sections = collectSections(i => {
    const raw = c.cfb
      ? findCfb(c.cfb, `/ViewText/Section${i}`)?.content
      : c.lenientCfb!.findStream(`/ViewText/Section${i}`) ?? c.lenientCfb!.findStream(`Section${i}`)
    if (!raw?.length) return null
    let decrypted: Buffer
    try {
      const check: StreamCheck = { distribution: true }
      decrypted = decryptViewText(Buffer.from(raw), c.compressed, Math.max(1, MAX_TOTAL_DECOMPRESS - totalDecompressed), check)
      if (check.damaged) warnings.push(damagedWarning(i + 1))
    } catch (err) {
      // 압축 폭탄은 실패로: 조용히 멈추면 앞 구역만 읽고 성공으로 나간다
      if (err instanceof KordocError) throw err
      broken++
      warnings.push({ page: i + 1, message: `섹션 ${i + 1} 배포용 복호 실패: ${err instanceof Error ? err.message : "알 수 없는 오류"}`, code: "PARTIAL_PARSE" })
      return BROKEN_SECTION
    }
    totalDecompressed += decrypted.length
    if (totalDecompressed > MAX_TOTAL_DECOMPRESS) throw new KordocError("총 압축 해제 크기 초과 (decompression bomb 의심)")
    return decrypted
  }, warnings).map(s => s === BROKEN_SECTION ? null : s)
  if (broken > 0 && sections.every(s => !s)) throw new KordocError("배포용 문서의 본문 구역을 하나도 복호하지 못했습니다 (파일 손상)")
  return sections
}

/** 스트림은 있는데 복호하지 못한 구역 자리(없는 구역과 따로 이미 경고했다) */
const BROKEN_SECTION = Buffer.from([0])

function findSections(cfb: CfbContainer, warnings: ParseWarning[] = []): Array<Buffer | null> {
  const sections = collectSections(i => {
    const content = findCfb(cfb, `/BodyText/Section${i}`)?.content
    return content ? Buffer.from(content) : null
  }, warnings)
  if (sections.length > 0) return sections

  const named: Array<{ idx: number; content: Buffer }> = []
  for (const entry of cfb.FileIndex ?? []) {
    if (named.length >= MAX_SECTIONS) break
    if (entry.name?.startsWith("Section") && entry.content) {
      const idx = parseInt(entry.name.replace("Section", ""), 10) || 0
      named.push({ idx, content: Buffer.from(entry.content) })
    }
  }
  return named.sort((a, b) => a.idx - b.idx).map(s => s.content)
}

/** Lenient CFB: raw BodyText streams — readHwp5SectionRecords applies decompression once. */
function findSectionsLenient(lcfb: LenientCfbContainer, warnings: ParseWarning[]): Array<Buffer | null> {
  let totalBytes = 0
  const counted = (raw: Buffer | null): Buffer | null => {
    totalBytes += raw?.length ?? 0
    if (totalBytes > MAX_TOTAL_DECOMPRESS) throw new KordocError("총 압축 해제 크기 초과 (decompression bomb 의심)")
    return raw
  }
  const sections = collectSections(i => counted(lcfb.findStream(`/BodyText/Section${i}`) ?? lcfb.findStream(`Section${i}`)), warnings)
  if (sections.length > 0) return sections

  // fallback: 이름에 "Section" 포함된 스트림
  const named: Array<{ idx: number; content: Buffer }> = []
  for (const e of lcfb.entries()) {
    if (named.length >= MAX_SECTIONS) break
    if (!e.name.startsWith("Section")) continue
    const raw = counted(lcfb.findStream(e.name))
    if (raw) named.push({ idx: parseInt(e.name.replace("Section", ""), 10) || 0, content: raw })
  }
  return named.sort((a, b) => a.idx - b.idx).map(s => s.content)
}
