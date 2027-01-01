/** PDF 열기와 문서 정보(parser.ts 에서 나눔): 엔진으로 열기(`loadPdf`), 정보 사전 → 메타데이터, 한컴·정밀 공백 제작기 판정, 메타데이터만 읽기 */

import type { DocumentMetadata } from "../types.js"
import { KordocError } from "../utils.js"
import { openHayro, HayroOpenError, type HayroDoc } from "./hayro.js"
import { pdfInfo } from "./hayro-meta.js"

/** PDF 를 연다 — 읽을 수 없거나 암호가 걸린 PDF 는 KordocError */
export async function loadPdf(buffer: ArrayBuffer): Promise<HayroDoc> {
  try {
    return await openHayro(new Uint8Array(buffer))
  } catch (e) {
    if (!(e instanceof HayroOpenError)) throw e
    throw new KordocError(e.reason === "password" ? "암호로 보호된 PDF 파일입니다 (PDF 열기 암호는 지원하지 않습니다)"
      : e.reason === "encryption" ? "지원하지 않는 PDF 암호화입니다" : "PDF 파일을 읽을 수 없습니다")
  }
}

export function extractPdfMetadata(info: Record<string, string>, metadata: DocumentMetadata): void {
  if (info.Title?.trim()) metadata.title = info.Title.trim()
  if (info.Author?.trim()) metadata.author = info.Author.trim()
  if (info.Creator?.trim()) metadata.creator = info.Creator.trim()
  if (info.Subject?.trim()) metadata.description = info.Subject.trim()
  if (info.Keywords?.trim()) {
    metadata.keywords = info.Keywords.split(/[,;]/).map((k: string) => k.trim()).filter(Boolean)
  }
  if (typeof info.CreationDate === "string") metadata.createdAt = parsePdfDate(info.CreationDate)
  if (typeof info.ModDate === "string") metadata.modifiedAt = parsePdfDate(info.ModDate)
}

/** 한컴 PDF — Producer "Hancom PDF 1.3.0.xxx" 또는 Creator "Hwp 2018·2020 …" (법령 별표 273건 271건·표 정답 세트 한컴 산출물 실측).
 *  정보 사전이 없거나 다른 제작기면 아니다 */
export function isHancomPdf(info: Record<string, string>): boolean {
  return [info.Producer, info.Creator].some(v => typeof v === "string" && /^\s*(?:hancom\b|hwp\b)/i.test(v))
}

/** 반올림 전 좌표 공백 규칙을 같이 쓰는 제작기 — 한글 문서를 Windows "Microsoft: Print To PDF" 로 찍은 PDF(글 자리는 한컴 조판 그대로),
 *  LibreOffice PDF(낱말 사이 공백 글리프를 따로 찍고 글 아이템 폭이 정확하다 — lo-pairs 5문서 어절 F1 상승·하락 0) */
export function isPreciseGapProducer(info: Record<string, string>): boolean {
  return [info.Producer, info.Creator].some(v => typeof v === "string" && /^\s*(?:microsoft: print to pdf|libreoffice)\b/i.test(v))
}

/** PDF 날짜 형식 (D:YYYYMMDDHHmmSS[Z|±HH'mm']) → ISO 8601 변환 */
function parsePdfDate(dateStr: string): string | undefined {
  const m = dateStr.match(
    /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz])|([+-])(\d{2})(?:'?(\d{2})'?)?)?/,
  )
  if (!m) return undefined
  const [, year, month = "01", day = "01", hour = "00", min = "00", sec = "00", z, sign, tzH, tzM = "00"] = m
  const tz = z ? "Z" : sign && tzH ? `${sign}${tzH}:${tzM}` : ""
  return `${year}-${month}-${day}T${hour}:${min}:${sec}${tz}`
}

/** 메타데이터만 추출 (전체 파싱 없이) — MCP parse_metadata용 */
export async function extractPdfMetadataOnly(buffer: ArrayBuffer): Promise<DocumentMetadata> {
  const doc = await loadPdf(buffer)
  try {
    const metadata: DocumentMetadata = { pageCount: doc.pageCount() }
    extractPdfMetadata(pdfInfo(doc), metadata)
    return metadata
  } finally {
    doc.close()
  }
}
