/** 매직 바이트 기반 파일 포맷 감지 */

import JSZip from "jszip"
import type { FileType } from "./types.js"
import { parseLenientCfb } from "./hwp5/cfb-lenient.js"
import { readZipEntry } from "./hwpx/parser-shared.js"
import { ooxmlKind, readsInnerZip } from "./shared/ooxml-package.js"

/** 매직 바이트 뷰 생성 (복사 없이 view) */
function magicBytes(buffer: ArrayBuffer): Uint8Array {
  return new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))
}

/** ZIP 파일 여부: PK\x03\x04 */
export function isZipFile(buffer: ArrayBuffer): boolean {
  const b = magicBytes(buffer)
  return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04
}

/** HWPX (ZIP 기반 한컴 문서): PK\x03\x04 — 하위 호환용 */
export function isHwpxFile(buffer: ArrayBuffer): boolean {
  return isZipFile(buffer)
}

/** HWP 5.x (OLE2 바이너리 한컴 문서): \xD0\xCF\x11\xE0 */
export function isOldHwpFile(buffer: ArrayBuffer): boolean {
  const b = magicBytes(buffer)
  return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0
}

/**
 * HWP 3.x (한글 워드프로세서 3.0): "HWP Document File V3.00 \x1A\x01\x02\x03\x04\x05" 30 byte.
 * CFB(OLE2) 컨테이너 아닌 단일 binary stream — isOldHwpFile 과 magic 이 다르다.
 * 30바이트를 다 본다. 앞 23바이트 글 뒤 7바이트는 표준 값 또는 NUL(NUL 로 채운 파일이 있다, hwp3/records.ts).
 * 23바이트만 보면 그 뒤가 쓰레기인 파일도 HWP3 로 가서 경고 없는 빈 성공이 됐다
 */
const HWP3_SIGNATURE = new Uint8Array([...new TextEncoder().encode("HWP Document File V3.00 "), 0x1a, 1, 2, 3, 4, 5])
const HWP3_TEXT_LEN = 23
export function isHwp3File(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < HWP3_SIGNATURE.length) return false
  const head = new Uint8Array(buffer, 0, HWP3_SIGNATURE.length)
  for (let i = 0; i < HWP3_SIGNATURE.length; i++) {
    if (head[i] !== HWP3_SIGNATURE[i] && !(i >= HWP3_TEXT_LEN && head[i] === 0)) return false
  }
  return true
}

/** PDF 머리를 찾는 앞부분 길이(앞에 BOM·줄바꿈·메일 머리 등이 붙은 파일) */
const PDF_HEADER_WINDOW = 1024

/** PDF 머리 자리: 0번 자리의 "%PDF", 아니면 첫 1024바이트 안의 "%PDF-". 없으면 -1 */
export function pdfHeaderOffset(buffer: ArrayBuffer): number {
  const b = magicBytes(buffer)
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 0
  return Buffer.from(buffer, 0, Math.min(PDF_HEADER_WINDOW, buffer.byteLength)).indexOf("%PDF-")
}

/** PDF 문서: %PDF (앞에 바이트가 붙었으면 첫 1024바이트 안의 %PDF-) */
export function isPdfFile(buffer: ArrayBuffer): boolean {
  return pdfHeaderOffset(buffer) >= 0
}

/** OCR 경로로 보내는 이미지 형식 */
export type ImageKind = "png" | "jpeg" | "webp" | "tiff" | "gif" | "avif" | "heic" | "bmp" | "pcx" | "dcx"

/** BMP info header 크기 — OS/2(12)·BITMAPINFOHEADER(40)·V2·V3·OS/2 2.x·V4·V5 */
const BMP_HEADER_SIZES = new Set([12, 40, 52, 56, 64, 108, 124])

/**
 * 매직 바이트로 이미지 형식을 판별 — PNG·JPEG·WebP·TIFF·GIF·AVIF·HEIC/HEIF·BMP·PCX·DCX. 아니면 null.
 * AVIF 와 HEIC 는 둘 다 ISOBMFF `ftyp` box 라 brand 로 구분한다(avif 가 있으면 AVIF). TGA 처럼 시그니처가 없는 형식은 판별하지 못한다
 */
export function imageFormat(buffer: ArrayBuffer): ImageKind | null {
  if (buffer.byteLength < 12) return null
  const b = new Uint8Array(buffer, 0, Math.min(128, buffer.byteLength))
  const at = (o: number, s: string) => o + s.length <= b.length && [...s].every((c, i) => b[o + i] === c.charCodeAt(0))
  // PNG: \x89PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png"
  // JPEG: \xFF\xD8\xFF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg"
  // WebP: RIFF....WEBP
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp"
  // TIFF·BigTIFF (II little / MM big endian)
  if (at(0, "II*\0") || at(0, "MM\0*") || at(0, "II+\0") || at(0, "MM\0+")) return "tiff"
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "gif"
  if (at(0, "BM") && buffer.byteLength >= 26 && BMP_HEADER_SIZES.has(new DataView(buffer).getUint32(14, true))) return "bmp"
  if (b[0] === 0xb1 && b[1] === 0x68 && b[2] === 0xde && b[3] === 0x3a) return "dcx"
  // PCX 시그니처는 첫 바이트 0x0A 하나뿐이라 헤더 128바이트(버전·RLE·비트 수·예약 0·plane 수)까지 확인한다
  if (b.length >= 128 && b[0] === 0x0a && [0, 2, 3, 4, 5].includes(b[1]) && b[2] === 1 && [1, 2, 4, 8].includes(b[3]) && b[64] === 0 && [1, 2, 3, 4].includes(b[65])) return "pcx"
  if (at(4, "ftyp")) {
    const size = Math.min(new DataView(buffer).getUint32(0), b.length)
    const brands: string[] = []
    for (let o = 8; o + 4 <= size; o += o === 8 ? 8 : 4) brands.push(String.fromCharCode(...b.subarray(o, o + 4)))
    if (brands.some(x => x === "avif" || x === "avis")) return "avif"
    if (brands.some(x => /^(?:hei[cxms]|hev[cxms]|mif1|msf1)$/.test(x))) return "heic"
  }
  return null
}

/** 래스터 이미지 — OCR 파싱 경로로 라우팅 */
export function isImageFile(buffer: ArrayBuffer): boolean {
  return imageFormat(buffer) !== null
}

/** 판별은 되지만 지원하지 않는 이미지 형식의 이름 — "지원하지 않는 파일 형식" 대신 이 이름을 오류에 담는다 */
export function unsupportedImageName(buffer: ArrayBuffer): string | null {
  const b = new Uint8Array(buffer, 0, Math.min(48, buffer.byteLength))
  const at = (o: number, s: string) => o + s.length <= b.length && [...s].every((c, i) => b[o + i] === c.charCodeAt(0))
  if (at(0, "\0\0\0\x0CjP  \r\n\x87\n") || (b[0] === 0xff && b[1] === 0x4f && b[2] === 0xff && b[3] === 0x51)) return "JPEG 2000"
  if (at(0, "\0\0\0\x0CJXL \r\n\x87\n") || (b[0] === 0xff && b[1] === 0x0a)) return "JPEG XL"
  if (at(0, "8BPS")) return "PSD"
  if (b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) return "WMF"
  if (b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0 && at(40, " EMF")) return "EMF"
  if (at(0, "%!PS") || (b[0] === 0xc5 && b[1] === 0xd0 && b[2] === 0xd3 && b[3] === 0xc6)) return "PostScript·EPS"
  if (at(0, "AT&TFORM")) return "DjVu"
  return null
}

/** HWPML (XML 기반 한컴 문서): <?xml ... <HWPML */
export function isHwpmlFile(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer, 0, Math.min(512, buffer.byteLength))
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "")
  return head.trimStart().startsWith("<?xml") && head.includes("<HWPML")
}

/** 동기 포맷 감지 — ZIP은 모두 "hwpx"로 반환 (하위 호환) */
export function detectFormat(buffer: ArrayBuffer): FileType {
  if (buffer.byteLength < 4) return "unknown"
  if (isHwp3File(buffer)) return "hwp3"
  if (isZipFile(buffer)) return "hwpx"
  if (isOldHwpFile(buffer)) return "hwp"
  // PDF 는 HWPML·그림 뒤에 본다: 앞부분 안의 "%PDF-" 도 받으므로 그 글이 든 XML·그림 머리를 PDF 로 보지 않게. 0번 자리 "%PDF" 는 둘과 겹치지 않는다
  if (isHwpmlFile(buffer)) return "hwpml"
  if (isImageFile(buffer)) return "image"
  if (isPdfFile(buffer)) return "pdf"
  return "unknown"
}

const HCELL_CRYPTO_HEADER = Buffer.from("015000000b0000000100010040000000", "hex")
const HWP5_HEADER = Buffer.from("HWP Document File")

function hasCell8Workbook(cfb: ReturnType<typeof parseLenientCfb>): boolean {
  const workbook = cfb.findRootStreamFirstSectorPrefix("Workbook", 10)
  const stream = workbook ?? cfb.findRootStreamFirstSectorPrefix("Book", 10)
  if (!stream) return false

  const { bytes, size } = stream
  let version: number | undefined
  let native = false
  if (bytes.length >= 4 && bytes.readUInt16LE(0) === 0x0809) {
    // Cell8 adds a second length word when the high bit of the first word is set.
    const low = bytes.readUInt16LE(2)
    const offset = low & 0x8000 ? 6 : 4
    if (bytes.length >= offset + 2) version = bytes.readUInt16LE(offset)
    if (version === 0x1001 && bytes.length >= offset + 4) {
      const length = (low & 0x7fff) + (offset === 6 ? bytes.readUInt16LE(4) * 0x8000 : 0)
      native = length >= 4 && offset + length <= size && bytes.readUInt16LE(offset + 2) === 0x0005
    }
  }

  if (!native && workbook && version !== 0x0600 && version !== 0x1001) {
    const crypto = cfb.findRootStreamFirstSectorPrefix("HCellCrypto", HCELL_CRYPTO_HEADER.length)
    native = crypto?.size === 80 && crypto.bytes.equals(HCELL_CRYPTO_HEADER)
  }
  return native && !cfb.findRootStreamFirstSectorPrefix("FileHeader", HWP5_HEADER.length)?.bytes.equals(HWP5_HEADER)
}

/**
 * OLE2 컨테이너 내부 스트림 기반 포맷 세분화.
 * HWP 5.x, 한셀 Cell8, XLS 모두 OLE2이므로 스트림 이름으로 구분.
 *  - Cell8 문서 또는 암호화 헤더가 확인되면 → 'cell'
 *  - "Workbook" 또는 "Book" → 'xls'
 *  - 그 외 (FileHeader 등) → 'hwp'
 */
export function detectOle2Format(buffer: ArrayBuffer): "hwp" | "cell" | "xls" | "unknown" {
  const format = inspectOle2Format(buffer)
  return format === "hwp" || format === "xls" || format === "cell" ? format : "unknown"
}

/**
 * detectOle2Format 에 HWP·XLS 스트림이 없는 OLE2 를 더 가른다: Word 97-2003(WordDocument 스트림)·PowerPoint 97-2003
 * ("PowerPoint Document")·암호를 건 DOCX·XLSX·PPTX([MS-OFFCRYPTO] 2.3.4.4 EncryptedPackage 스트림)·그 밖 OLE2("other-ole2").
 * 컨테이너를 못 읽거나 항목이 없으면 "unknown"(손상 HWP 는 HWP 파서가 복구한다)
 */
export function inspectOle2Format(buffer: ArrayBuffer): "hwp" | "cell" | "xls" | "doc" | "ppt" | "encrypted-ooxml" | "other-ole2" | "unknown" {
  try {
    const cfb = parseLenientCfb(Buffer.from(buffer))
    const names = cfb.entries().map(e => e.name)
    if (names.some(name => /^(?:workbook|book)$/i.test(name)) && hasCell8Workbook(cfb)) return "cell"
    if (names.includes("Workbook") || names.includes("Book")) return "xls"
    if (names.includes("FileHeader")) return "hwp"
    // FileHeader 없어도 BodyText/DocInfo 있으면 hwp
    if (names.some(n => n === "DocInfo" || n.startsWith("Section"))) return "hwp"
    if (names.includes("WordDocument")) return "doc"
    if (names.includes("PowerPoint Document")) return "ppt"
    if (names.includes("EncryptedPackage")) return "encrypted-ooxml"
    return names.length ? "other-ole2" : "unknown"
  } catch {
    return "unknown"
  }
}

/** HWP·XLS 스트림이 없는 OLE2 를 사람에게 보일 이름(CLI 진행 줄·MCP detect_format). 공개 판별 값 detectOle2Format 은 unknown 그대로 */
export const UNSUPPORTED_OLE2_LABEL: Partial<Record<ReturnType<typeof inspectOle2Format>, string>> = {
  doc: "지원하지 않는 형식(워드 .doc)",
  "encrypted-ooxml": "암호로 보호된 Office 문서",
  "other-ole2": "지원하지 않는 형식(HWP·XLS·PPT 아닌 OLE2)",
}

export const ODT_MIME_TYPE = "application/vnd.oasis.opendocument.text"
const ODF_MIME_PREFIX = "application/vnd.oasis.opendocument."
const MAX_ZIP_MIME_BYTES = 256

type ZipFormat = "hwpx" | "xlsx" | "docx" | "pptx" | "odt" | "unknown"
type ZipInspection = ZipFormat | "unsupported-odf" | "unsupported-ooxml"

export function readZipMimeType(file: JSZip.JSZipObject): Promise<string> {
  return readZipEntry(file, "text", 0, MAX_ZIP_MIME_BYTES)
}

function openDocumentFormat(mime: string): "odt" | "unsupported-odf" | "unknown" {
  if (mime === ODT_MIME_TYPE) return "odt"
  return mime.startsWith(ODF_MIME_PREFIX) ? "unsupported-odf" : "unknown"
}

/** ZIP 내부 구조 기반 포맷 세분화. 지원하지 않는 ODF·OOXML 은 unknown 으로 반환한다. */
export async function detectZipFormat(buffer: ArrayBuffer): Promise<ZipFormat> {
  const format = await inspectZipFormat(buffer)
  return format === "unsupported-odf" || format === "unsupported-ooxml" ? "unknown" : format
}

export async function inspectZipFormat(buffer: ArrayBuffer): Promise<ZipInspection> {
  try {
    if (readsInnerZip(buffer)) throw new Error("끝이 잘린 ZIP")
    const zip = await JSZip.loadAsync(buffer)
    if (zip.file("xl/workbook.xml")) return "xlsx"
    if (zip.file("word/document.xml")) return "docx"
    if (zip.file("ppt/presentation.xml")) return "pptx"
    const marker = zip.file("mimetype")
    if (marker) {
      const odf = openDocumentFormat(await readZipMimeType(marker).catch(() => ""))
      if (odf !== "unknown") return odf
    }
    if (zip.file("Contents/content.hpf") || marker) return "hwpx"
    return Object.keys(zip.files).some(f => f.startsWith("Contents/")) ? "hwpx" : await ooxmlKind(zip) ?? "unknown"
  } catch {
    // 끝이 잘려 중앙 디렉터리를 못 읽어도 지역 헤더의 파일 이름은 남는다: 잘린 DOCX·PPTX·XLSX 를 "손상된 HWPX" 로 알렸다
    if (isZipFile(buffer)) {
      const raw = Buffer.from(buffer)
      // 첨부로 든 문서의 이름도 걸리므로 가장 앞에 나온 이름으로 정한다. mimetype 으로 시작하는 파일은 HWPX·ODF 다
      const names = raw.indexOf("mimetype") === 30 ? [] : ([["xl/workbook", "xlsx"], ["word/document", "docx"], ["ppt/presentation", "pptx"]] as const)
        .map(([name, kind]) => ({ at: raw.indexOf(name), kind })).filter(m => m.at >= 0).sort((a, b) => a.at - b.at)
      if (names.length) return names[0].kind
    }
    // ODF 1.4 §3.3: 중앙 디렉터리가 손상되어도 첫 무압축 엔트리에서 문서 종류를 읽을 수 있다.
    if (!isZipFile(buffer) || buffer.byteLength < 38) return "unknown"
    const header = new DataView(buffer)
    if (header.getUint16(8, true) !== 0 || header.getUint16(26, true) !== 8 || header.getUint16(28, true) !== 0) return "unknown"
    const size = header.getUint32(18, true)
    if (size > MAX_ZIP_MIME_BYTES || size > buffer.byteLength - 38) return "unknown"
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
    if (decoder.decode(new Uint8Array(buffer, 30, 8)) !== "mimetype") return "unknown"
    return openDocumentFormat(decoder.decode(new Uint8Array(buffer, 38, size)))
  }
}
