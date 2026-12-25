/** kordoc 공용 유틸리티 */

import { format } from "util"
import type { ErrorCode } from "./types.js"

/** 빌드 타임에 esbuild define으로 주입되는 버전 */
declare const __KORDOC_VERSION__: string
export const VERSION: string = typeof __KORDOC_VERSION__ !== "undefined" ? __KORDOC_VERSION__ : "0.0.0-dev"

/**
 * Node.js Buffer → ArrayBuffer 변환
 * pool Buffer의 공유 ArrayBuffer 문제를 안전하게 처리.
 * offset=0이고 전체 ArrayBuffer를 차지하면 복사 없이 직접 반환.
 */
export function toArrayBuffer(buf: Buffer): ArrayBuffer {
  if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
    return buf.buffer as ArrayBuffer
  }
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/**
 * kordoc 내부 에러 클래스 — 사용자에게 노출해도 안전한 메시지만 포함.
 * MCP 에러 정제에서 instanceof로 판별하여 allowlist 패턴 매칭 없이 안전하게 통과.
 */
export class KordocError extends Error {
  constructor(message: string, readonly code?: ErrorCode) {
    super(message)
    this.name = "KordocError"
  }
}

/** 라이브러리 암호 문서 안내의 꼬리(HWP·HWP3·HWPX 파서 공통). MCP·CLI 는 이 문장을 도구·명령에 맞는 안내로 바꾼다 */
export const PASSWORD_OPTION_HINT = "password 옵션에 열기 암호를 지정하세요."

/**
 * ENOENT 판별 — 입력 경로가 존재하지 않음.
 * 래핑된 KordocError 를 뚫고 올라온 경우도 있으므로 메시지까지 함께 본다.
 */
function isFileNotFound(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false
  if ((err as NodeJS.ErrnoException).code === "ENOENT") return true
  const msg = (err as Error).message
  return typeof msg === "string" && /ENOENT|no such file or directory/i.test(msg)
}

/** 파일 시스템 오류 코드별 안내(CLI·라이브러리 sanitizeError, MCP describeError 공용) */
const FS_HINTS: Record<string, string> = {
  ENOENT: "파일 또는 디렉토리를 찾을 수 없습니다",
  EACCES: "읽거나 쓸 권한이 없습니다. 권한을 확인하거나 다른 폴더를 쓰세요",
  EPERM: "읽거나 쓰는 것이 거부되었습니다. 다른 프로그램(한글 등)에서 열어 두었으면 닫고, 권한을 확인하세요",
  EBUSY: "다른 프로그램(한글 등)이 쓰고 있는 파일입니다. 닫은 뒤 다시 시도하세요",
  EISDIR: "파일이 아니라 폴더입니다. 파일 이름까지 적으세요",
  ENOTDIR: "경로 중간에 폴더가 아닌 파일이 있습니다",
  EEXIST: "같은 이름의 파일이 이미 있어 폴더를 만들 수 없습니다",
  EROFS: "읽기 전용 위치라 쓸 수 없습니다. 다른 폴더를 쓰세요",
  ENOSPC: "디스크 공간이 부족합니다",
  ENAMETOOLONG: "파일 이름이나 경로가 너무 깁니다",
}

/** 파일 시스템 오류면 그 안내, 아니면 undefined */
export function fsErrorHint(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code
  return typeof code === "string" && Object.hasOwn(FS_HINTS, code) ? FS_HINTS[code] : undefined
}

/**
 * 에러 메시지 정제: KordocError는 그대로, 파일 시스템 오류는 코드별 안내, 나머지는 일반 메시지로 대체.
 * 파일시스템 경로, 스택 트레이스 등 내부 정보 노출 방지.
 */
export function sanitizeError(err: unknown): string {
  if (err instanceof KordocError) return err.message
  // 없는 파일·권한·열어 둔 파일·디스크 참은 문서 문제가 아니라 고칠 수 있는 문제다. 사유를 숨기지 않는다(종전엔 없는 파일만 구분했다).
  // 경로는 노출하지 않는다(어느 파일인지는 stderr·실패 JSON 의 basename 이 알린다).
  return isFileNotFound(err) ? FS_HINTS.ENOENT : fsErrorHint(err) ?? "문서 처리 중 오류가 발생했습니다"
}

/** 글을 end 자(UTF-16)에서 자를 자리. 두 자리 글자(이모지·확장 한자) 한가운데면 한 자 앞: 반쪽은 JSON 에 "\ud83d" 로 나가 엄격한 파서가 못 읽는다 */
export function cutIndex(text: string, end: number): number {
  return end > 0 && /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(end - 1, end + 1)) ? end - 1 : end
}

/**
 * ZIP 엔트리 경로의 경로 순회 여부 판별.
 * 백슬래시 정규화, .., 절대경로, Windows 드라이브 문자 모두 차단.
 */
export function isPathTraversal(name: string): boolean {
  if (name.includes("\x00")) return true
  const normalized = name.replace(/\\/g, "/")
  const segments = normalized.split("/")
  return segments.some(s => s === "..") || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)
}

// ─── HWPX 섹션 href 해석 (parser/roundtrip 공용) ────────────────────

/**
 * manifest href를 본문 섹션 경로(`Contents/sectionN.xml`)로 정규화.
 * 비본문 XML(header/script/settings)·path traversal·드라이브 경로는 null로 거른다.
 * 백슬래시 구분자를 슬래시로 통일해 parser와 roundtrip이 동일한 목록을 만든다.
 */
export function normalizeSectionHref(href: string): string | null {
  if (!href) return null
  let normalized = href.replace(/\\/g, "/").replace(/^\/+/, "")
  if (isPathTraversal(normalized)) return null
  if (/^[Ss]ection\d+\.xml$/.test(normalized)) normalized = "Contents/" + normalized
  return /(?:^|\/)[Ss]ection\d+\.xml$/.test(normalized) ? normalized : null
}

/** sectionN.xml을 N 숫자 순서로 정렬 (section10 > section2). */
export function compareSectionPaths(a: string, b: string): number {
  const ai = Number(a.match(/[Ss]ection(\d+)\.xml$/)?.[1] ?? Number.MAX_SAFE_INTEGER)
  const bi = Number(b.match(/[Ss]ection(\d+)\.xml$/)?.[1] ?? Number.MAX_SAFE_INTEGER)
  return ai === bi ? a.localeCompare(b) : ai - bi
}

// ─── ZIP 안전 로딩 (ZIP bomb 방지) ────────────────────

/** ZIP 비압축 상한 env 의 최대값 (MB) — 오타로 사실상 무제한이 되지 않게 */
const MAX_UNZIP_ENV_MB = 8192

/**
 * ZIP 비압축 크기 상한 — `KORDOC_MAX_UNZIP_MB` 가 양수면 그 값(MB, 최대 8192), 아니면 포맷 기본값.
 * 빈 행이 수백만 개인 XLSX 처럼 내용은 작고 XML 만 큰 실문서를 폐쇄망 대량 적재에서 받으려는 설정 (#91)
 */
export function unzipLimitBytes(defaultBytes: number): number {
  const mb = Number(process.env.KORDOC_MAX_UNZIP_MB)
  return Number.isFinite(mb) && mb > 0 ? Math.min(mb, MAX_UNZIP_ENV_MB) * 1024 * 1024 : defaultBytes
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true })

/**
 * 그림·개체 파트 판정에 쓸 엔트리 이름: JSZip 이 파일을 만드는 이름과 틀림없이 같을 때만 낸다, 아니면 null(합계에 센다).
 * JSZip 은 지역 헤더의 이름(중앙 디렉터리 확장 0x7075 유니코드 경로가 있으면 그것)을 "."·".." 를 풀어 쓴다.
 * 중앙 디렉터리 이름만 개체 폴더로 바꾼 그림 16개가 합계에서 빠져 1GB 를 풀었다(59차): 두 이름이 바이트로 같고,
 * 유니코드 경로 확장이 없고, 올바른 UTF-8 이고, 풀 "."·".."·빈 마디가 없을 때만 이름을 믿는다
 */
function jszipSameName(data: DataView, cdPos: number, localOff: number, nameLen: number, extraLen: number): string | null {
  const len = data.byteLength
  if (cdPos + 46 + nameLen + extraLen > len || localOff + 30 > len) return null
  if (data.getUint16(localOff + 26, true) !== nameLen || localOff + 30 + nameLen > len) return null
  for (let i = 0; i < nameLen; i++) {
    if (data.getUint8(cdPos + 46 + i) !== data.getUint8(localOff + 30 + i)) return null
  }
  // 중앙 디렉터리 확장 필드에 유니코드 경로(0x7075)가 있으면 JSZip 이 그 이름을 쓸 수 있다
  for (let p = cdPos + 46 + nameLen, end = p + extraLen; p + 4 <= end;) {
    if (data.getUint16(p, true) === 0x7075) return null
    p += 4 + data.getUint16(p + 2, true)
  }
  let name: string
  try { name = STRICT_UTF8.decode(new Uint8Array(data.buffer, data.byteOffset + cdPos + 46, nameLen)) } catch { return null }
  const parts = name.split("/")
  if (parts.some((s, i) => s === "." || s === ".." || (s === "" && i !== 0 && i !== parts.length - 1))) return null
  return name
}

/**
 * ZIP bomb 사전 검사 — Central Directory에서 비압축 합계와 엔트리 수 확인.
 * HWPX/XLSX/DOCX 등 모든 ZIP 기반 포맷에서 공통 사용.
 */
export function precheckZipSize(
  buffer: ArrayBuffer,
  maxUncompressedSize = 256 * 1024 * 1024, // parser-shared MAX_DECOMPRESS_SIZE 와 동기
  maxEntries = 500,
  /** 그림·개체 파트(엔트리 이름 re) — skip 이면 합계에서 뺀다(파서가 풀지 않는다), 아니면 한도 초과 메시지에 크기를 적는다 (#108).
   *  never — 파서가 어느 때도 풀지 않는 파트(동영상·음성·OLE 임베드)는 늘 뺀다: 110MB 동영상 하나로 발표 자료가 통째 거부됐다 */
  media?: { re: RegExp; skip: boolean; never?: RegExp },
): { totalUncompressed: number; entryCount: number } {
  try {
    const data = new DataView(buffer)
    const len = buffer.byteLength
    // EOCD 시그니처 역방향 스캔
    let eocdOffset = -1
    for (let i = len - 22; i >= Math.max(0, len - 65557); i--) {
      if (data.getUint32(i, true) === 0x06054b50) { eocdOffset = i; break }
    }
    if (eocdOffset < 0) return { totalUncompressed: 0, entryCount: 0 }

    const declaredCount = data.getUint16(eocdOffset + 10, true)
    if (declaredCount > maxEntries) {
      throw new KordocError(`ZIP 엔트리 수 초과: ${declaredCount} (최대 ${maxEntries})`)
    }

    const cdOffset = data.getUint32(eocdOffset + 16, true)
    if (cdOffset >= len) return { totalUncompressed: 0, entryCount: declaredCount }

    let totalUncompressed = 0
    let mediaUncompressed = 0
    let entryCount = 0
    let pos = cdOffset
    // 중앙 디렉터리는 서명이 이어지는 데까지 센다(JSZip 도 그렇게 읽는다): EOCD 의 엔트리 수·크기를 1 로 고친 폭탄이
    // 첫 엔트리만 세어 합계·엔트리 수 검사를 지나 270MB 를 풀었다
    while (pos + 46 <= len) {
      if (data.getUint32(pos, true) !== 0x02014b50) break
      if (++entryCount > maxEntries) throw new KordocError(`ZIP 엔트리 수 초과: ${entryCount} 넘음 (최대 ${maxEntries})`)
      // 비압축 크기는 중앙 디렉터리와 지역 헤더 중 큰 값 — JSZip 은 지역 헤더 크기로 풀고(readZipEntry 가 그 크기를 넘으면 끊는다),
      // 한쪽만 작게 속여 합계 검사를 비켜 가지 못하게 둘 다 본다
      const localOff = data.getUint32(pos + 42, true)
      const localSize = localOff + 30 <= len && data.getUint32(localOff, true) === 0x04034b50 ? data.getUint32(localOff + 22, true) : 0
      const size = Math.max(data.getUint32(pos + 24, true), localSize)
      const nameLen = data.getUint16(pos + 28, true)
      const extraLen = data.getUint16(pos + 30, true)
      const commentLen = data.getUint16(pos + 32, true)
      // 이름이 버퍼 밖이면 그림 파트로 치지 않는다(합계에서 빠지지 않게)
      const name = media ? jszipSameName(data, pos, localOff, nameLen, extraLen) : null
      const isMedia = name !== null && media!.re.test(name)
      const never = isMedia && !!media?.never && media.never.test(name!)
      if (isMedia && !never) mediaUncompressed += size
      if (!(isMedia && (media?.skip || never))) totalUncompressed += size
      pos += 46 + nameLen + extraLen + commentLen
    }

    if (totalUncompressed > maxUncompressedSize) {
      const mb = (n: number) => (n / 1024 / 1024).toFixed(1)
      const mediaNote = media && !media.skip && mediaUncompressed > 0
        ? ` — 그림·개체 파트가 ${mb(mediaUncompressed)}MB, 이미지 추출을 끄면(images: false·--no-images) 세지 않는다` : ""
      throw new KordocError(`ZIP 비압축 크기 초과: ${mb(totalUncompressed)}MB (최대 ${maxUncompressedSize / 1024 / 1024}MB)${mediaNote}`)
    }

    // 센 엔트리가 없으면(중앙 디렉터리 서명이 깨짐) EOCD 값을, 속인 값보다 많이 셌으면 센 값을
    return { totalUncompressed, entryCount: Math.max(declaredCount, entryCount) }
  } catch (err) {
    if (err instanceof KordocError) throw err
    return { totalUncompressed: 0, entryCount: 0 }
  }
}

/**
 * XML 파싱 전 프롤로그 정리 — 선두 BOM 제거 + DOCTYPE 제거(XXE/Billion Laughs 방지).
 *
 * BOM: 일부 OpenXML 라이터가 `[Content_Types].xml`·`.rels` 앞에 EF BB BF를 붙인다.
 * XML 스펙상 적법(엔티티는 BOM으로 시작할 수 있음)이고 엑셀·리브레오피스는 여는데,
 * xmldom은 "선언이 문서 시작이 아님" fatalError로 파일 전체를 거부했다 (#63).
 */
export function stripDtd(xml: string): string {
  return xml.replace(/^\uFEFF/, "").replace(/<!DOCTYPE\s[^[>]*(\[[\s\S]*?\])?\s*>/gi, "")
}

/** 하이퍼링크 URL 살균 — javascript: 등 XSS 위험 스킴 차단 */
export const HREF_SCHEME = "(?:https?:|mailto:|tel:|#)"
const SAFE_HREF_RE = new RegExp("^" + HREF_SCHEME, "i")
const HREF_ESCAPE: Record<string, string> = { "(": "%28", ")": "%29", "<": "%3C", ">": "%3E", "\"": "%22", "'": "%27", "`": "%60" }
export function sanitizeHref(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed || !SAFE_HREF_RE.test(trimmed)) return null
  // 괄호 percent-encoding — 마크다운 링크 목적지에서 불균형 ')'는 링크를 조기 종료시켜
  // 문법이 깨진다 (원문 하이퍼링크에 ')'가 박힌 실문서 존재). %28/%29는 의미 동일.
  // 공백·<>"'` 도 — 스킴만 보고 통과시키면 "mailto:a <img src=x onerror=…>" 가 링크 목적지를 깨고 날 태그로
  // 렌더됐다(pdfjs 는 mailto·tel URI 를 정규화하지 않는다, v4.14.4 리뷰 재현). 인코딩해도 같은 주소다
  return trimmed.replace(/[()<>"'`]/g, c => HREF_ESCAPE[c]).replace(/\s/g, c => encodeURIComponent(c))
}

/** 스크립트·이벤트 속성이 든 SVG 인가. 그런 SVG 는 그림(image/svg+xml)으로 내보내지 않는다: 추출 파일을 브라우저로 열면 그 스크립트가 돈다 */
export function isScriptedSvg(data: Uint8Array): boolean {
  return /<script|\son[a-z]+\s*=|javascript:|<foreignObject/i.test(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8"))
}

export const ENTITY_AMPERSAND = /&(?=#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{1,31};)/g

export function escapeLinkDestination(href: string): string {
  return href.replace(ENTITY_AMPERSAND, "&amp;")
}

export function unescapeLinkDestination(href: string): string {
  return href.replaceAll("&amp;", "&")
}

/** 마크다운 링크 라벨의 [·] → 문자 참조 &#91;·&#93;: 라벨 안 "]" 가 링크를 일찍 닫고("[a]b](주소)"), "[" 가 안쪽 링크처럼 읽혔다.
 *  파서가 "[라벨](주소)" 를 만드는 모든 자리가 이 함수를 쓴다 (memo-notes unmark·html-cell-links 가 되푼다) */
export function escapeLinkLabel(label: string): string {
  return label.replace(/\[/g, "&#91;").replace(/\]/g, "&#93;")
}

/** escapeLinkLabel 의 역: 라벨을 글로 되돌리는 쪽(패치 평문·HTML 셀 링크·마크다운→HWPX)이 쓴다 */
export function unescapeLinkLabel(label: string): string {
  return label.replace(/&#91;/g, "[").replace(/&#93;/g, "]")
}

// 파일명과 쿼리의 대괄호는 주소의 일부다. 뒤에 ( 가 붙은 링크·그림 문법은 포함하지 않는다.
const URL_BRACKET = String.raw`\[(?:(?!\s)[\w.%~+\-\u0080-\uffff])*\](?!\()`

/**
 * 본문 URL 후보 — GFM 확장 자동 링크(cmark-gfm)와 같은 시작 조건: http(s):// 는 앞이 영문자가 아닐 때("xhttps:" 는 링크가 아니다),
 * www. 는 줄 맨 앞이나 공백·"(" 뒤일 때. escapeGfm 은 링크가 될 URL 을 이스케이프하지 않고(자동 링크 안의 \ 는 글자로 읽혀 주소에 섞인다),
 * md-runs 는 강조로 읽지 않는다
 */
export const BARE_URL = String.raw`(?:(?<![A-Za-z])https?:\/\/|(?<![^\s(])www\.)(?:${URL_BRACKET}|\\+\$|[^\s<>\\[\]\x00])+`

/**
 * isGfmUrl 의 줄 문맥: 같은 글에서 앞→뒤로 부르는 호출(정규식 replace·matchAll)이 앞서 읽은 자리를 이어 쓴다. 호출마다 줄 머리까지
 * 거슬러 "<" ">" 를 찾고 뒤로 "[" "]" 를 찾으면 한 줄에 URL 이 2만 개일 때 제곱 시간(8.1초)이었다. 판정은 종전과 같다
 */
const urlCtx = { text: null as string | null, pos: 0, openAngle: false, from: -1, next: -1 }

/** start 앞, 같은 줄에서 마지막 "<" 가 마지막 ">" 보다 뒤인가 (닫히지 않은 <…> 안) */
function openAngleBefore(text: string, start: number): boolean {
  const c = urlCtx
  if (c.text !== text || start < c.pos) {
    c.text = text
    c.from = -1
    c.openAngle = false
    for (let i = start - 1; i >= 0; i--) {
      const ch = text[i]
      if (ch === "\n" || ch === ">") break
      if (ch === "<") { c.openAngle = true; break }
    }
  } else {
    for (let i = c.pos; i < start; i++) {
      const ch = text[i]
      if (ch === "<") c.openAngle = true
      else if (ch === ">" || ch === "\n") c.openAngle = false
    }
  }
  c.pos = start
  return c.openAngle
}

/** end 부터 처음 나오는 "[" "]" 줄바꿈이 "](" 의 "]" 인가: 링크 글 "[ … ](" 안의 URL. openAngleBefore 가 먼저 불려 같은 글이다 */
function inLinkLabel(text: string, end: number): boolean {
  const c = urlCtx
  if (c.from < 0 || end < c.from || end > c.next) {
    let k = end
    while (k < text.length && text[k] !== "[" && text[k] !== "]" && text[k] !== "\n") k++
    c.from = end
    c.next = k
  }
  return text[c.next] === "]" && text[c.next + 1] === "("
}

/**
 * URL 후보(`text` 의 `end` 앞에서 끝남)를 GFM 이 링크로 읽는지 — 호스트에 _ 등이 섞이거나, 링크 텍스트 "[ … ](" 안이거나,
 * 대문자 "WWW." 면 아니다. 원문이 이미 <…> 나 따옴표로 감싼 URL("<출처: …, https://…>"·xmlns="http://…")도 손대지 않는다.
 * 후보 전체를 그대로 둔다: GFM 이 링크 밖으로 빼는 끝 문자(?!.,:*_~'" 와 짝 없는 ))는 뒤가 공백이나 텍스트 끝이라 강조를 열지 못하고,
 * 이스케이프하면 그 \ 가 링크에 붙는다
 */
export function isGfmUrl(url: string, text: string, end: number): boolean {
  const start = end - url.length
  if (start > 0 && (text[start - 1] === "\"" || text[start - 1] === "'")) return false
  if (openAngleBefore(text, start)) return false
  return !inLinkLabel(text, end) && /^(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|www\.)[A-Za-z0-9.\-\u0080-\uffff]+(?:[/?#:]|$)/.test(url.slice(0, gfmUrlEnd(url)))
}

/**
 * 앞에서 뒤로 부르는 "p 부터 처음 나오는 멈춤 자리(없으면 length)". 앞 답의 [p, 답] 안에서 다시 부르면 훑지 않는다.
 * 여는 표지마다 같은 꼬리를 끝까지 훑는 정규식(`!\[[^\]\n]*\]` 등)은 표지 수 × 꼬리 길이였다("![" 8만 번 10초)
 */
export function stopFinder(length: number, stop: (i: number) => boolean): (p: number) => number {
  let from = 0, at = -1
  return (p: number): number => {
    if (p < from || p > at) {
      at = p
      while (at < length && !stop(at)) at++
    }
    from = p
    return at
  }
}

/** 글자 묶음(정규식 한 글자 칸)에 드는 글자에서 멈추는 stopFinder */
export const charStop = (text: string, cls: RegExp): ((p: number) => number) => stopFinder(text.length, i => cls.test(text[i]))

/** GFM 자동 링크의 href — www. 로 시작하면 http:// 를 붙인다 (GitHub 과 같다) */
export function gfmUrlHref(url: string): string {
  return /^www\./.test(url) ? "http://" + url : url
}

/** URL 후보 중 GFM 이 링크로 잡는 길이: 끝의 ?!.,:*_~'" 와 짝 없는 ) 는 링크 밖 (HTML 로 링크를 낼 때 같은 경계).
 *  끝 ";" 도 밖이고, "&hl;" 처럼 & 와 영문자 뒤의 ";" 면 엔티티 꼴째 밖이다 (cmark-gfm autolink_delim) */
export function gfmUrlEnd(url: string): number {
  let n = url.length
  // 괄호 수는 한 번만 센다: 끝 문자마다 앞부분을 나눠 세면 ")" 가 긴 꼬리에서 제곱 시간
  const opens = url.split("(").length - 1
  let closes = url.split(")").length - 1
  for (let c = url[n - 1]; `?!.,:*_~'");`.includes(c); c = url[n - 1]) {
    if (c === ")") {
      if (opens >= closes) break
      closes--
    } else if (c === ";") {
      let k = n - 2
      while (k > 0 && /[A-Za-z]/.test(url[k])) k--
      if (k < n - 2 && url[k] === "&") {
        n = k
        continue
      }
    }
    n--
  }
  return n
}

/**
 * HTML 엔티티 이스케이프 — 글은 `& < >`, 속성값(attr)은 `"` 까지. HTML 표 경로(builder tableToHtml)와
 * 인쇄 렌더러가 같이 쓰는 한 벌. 읽는 쪽은 unescapeHtml 로 푼다
 */
export function escapeHtml(text: string, attr = false): string {
  const s = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  return attr ? s.replace(/"/g, "&quot;") : s
}

/** escapeHtml 의 역 (+ 손으로 쓴 HTML 표의 &#39;) — 한 번에 풀어 "&amp;lt;" 는 "&lt;" 로 남는다 */
export function unescapeHtml(text: string): string {
  return text.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => HTML_ENTITY[e])
}
const HTML_ENTITY: Record<string, string> = { lt: "<", gt: ">", quot: "\"", "#39": "'", amp: "&" }

/**
 * console.log·info·warn·debug 를 stderr 로 — stdout 이 기계 출력 채널(MCP JSON-RPC·CLI 마크다운/JSON·parse-worker
 * NDJSON)인 진입점용. 라이브러리(pdfjs 등)가 console 로 찍는 경고가 그 채널을 깨지 않게 한다
 */
export function routeConsoleToStderr(): void {
  const toStderr = (...args: unknown[]): void => void process.stderr.write(format(...args) + "\n")
  console.log = toStderr
  console.info = toStderr
  console.warn = toStderr
  console.debug = toStderr
}

// ─── 안전한 min/max (스택 오버플로 방지) ─────────────

/** Math.min(...arr) 대체 — 대형 배열에서 스택 오버플로 방지 */
export function safeMin(arr: number[]): number {
  let min = Infinity
  for (let i = 0; i < arr.length; i++) if (arr[i] < min) min = arr[i]
  return min
}

/** Math.max(...arr) 대체 — 대형 배열에서 스택 오버플로 방지 */
export function safeMax(arr: number[]): number {
  let max = -Infinity
  for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i]
  return max
}

// ─── 에러 분류 ──────────────────────────────────────

/** 에러를 구조화된 ErrorCode로 분류 — KordocError 메시지 패턴 매칭 */
/** 선택 의존 설치 실패 안내 꼬리 — 네트워크가 막힌 linux/x64 에서 onnxruntime-node 설치 스크립트가 CUDA 바이너리를 받다 실패하면
 *  npm 이 sharp·@huggingface/tokenizers 까지 선택 의존 설치에서 뺀다(#99). npx 캐시 실행은 npm install 로 못 고친다 */
export const OPTIONAL_DEP_INSTALL_HINT =
  " 네트워크가 제한된 linux/x64 에서 npx 로 설치했다면 onnxruntime-node 의 CUDA 다운로드 실패로 함께 빠졌을 수 있습니다 — " +
  "`ONNXRUNTIME_NODE_INSTALL=skip npx -y kordoc@^4 …` 로 다시 설치하세요."

export function classifyError(err: unknown): ErrorCode {
  if (!(err instanceof Error)) return "PARSE_ERROR"
  if (err instanceof KordocError && err.code) return err.code
  const msg = err.message
  // 입력 파일 없음 — 문서 내용 문제가 아니라 호출자의 경로 문제라 PARSE_ERROR 로 덮지 않는다.
  if (isFileNotFound(err)) return "FILE_NOT_FOUND"
  // DRM 을 암호화보다 먼저 — "DRM 암호화된 HWPX…" 류 메시지가 ENCRYPTED 로 떨어지지 않도록
  if (msg.includes("DRM")) return "DRM_PROTECTED"
  if (msg.includes("암호화") || msg.includes("암호로 보호")) return "ENCRYPTED"
  if (msg.includes("optional dependency")) return "MISSING_DEPENDENCY"
  // V8 문자열 한계 초과 — 이미지 base64 총량이 큰 문서의 JSON 직렬화 (#65)
  if (msg.includes("Invalid string length") || msg.includes("Cannot create a string longer")) return "OUTPUT_TOO_LARGE"
  if (msg.includes("ZIP bomb") || msg.includes("ZIP 비압축 크기 초과") || msg.includes("ZIP 엔트리 수 초과")) return "ZIP_BOMB"
  if (msg.includes("bomb") || msg.includes("크기 초과") || msg.includes("압축 해제")) return "DECOMPRESSION_BOMB"
  if (msg.includes("이미지 기반")) return "IMAGE_BASED_PDF"
  if (msg.includes("섹션") && (msg.includes("찾을 수 없") || msg.includes("없음"))) return "NO_SECTIONS"
  if (msg.includes("시그니처") || msg.includes("복구할 수 없")) return "CORRUPTED"
  return "PARSE_ERROR"
}

/** ZIP 파트 경로의 확장자 — 마지막 경로 조각에서만, 없으면 "bin". "ppt/media.v2/image1" 의 "v2/image1" 이 그림 파일 이름에 들어가
 *  저장 경로가 깨졌다 */
export function partExtension(path: string): string {
  return (/\.([A-Za-z0-9]{1,5})$/.exec(path.slice(path.lastIndexOf("/") + 1))?.[1] ?? "bin").toLowerCase()
}

/**
 * 서식 입력란 줄: 빈 양식("자문위원 성명:      작성일자:", 라벨 쌍점이 둘 이상이고 빈 「라벨:」로 끝남)과 값을 채운
 * 양식("자문위원 성명: 홍길동  작성일자: 2026. 6. 12.", 60자 이하 줄에 한글 라벨 바로 뒤 쌍점이 둘 이상).
 * 양식은 입력란 줄을 큰 글자로 쓰기도 해 글자 크기만으로 제목이 되면 양식 필드 인식(paragraph 만 봄)이 칸을 잃고,
 * 채우기 전·후 구조도 달라진다. 쌍점으로 끝나는 제목 하나("Ⅲ. 정책 현황:", "References:"), 괄호 뒤 쌍점이 든 제목
 * ("SQL TIPS( 5): DECODE이용사례 (1) : 월별로")은 그대로 제목이다. 시각(14:30)·주소(https://)의 쌍점은 세지 않는다.
 */
export function isFormLabelLine(text: string): boolean {
  const t = text.trim()
  const count = (re: RegExp): number => t.match(re)?.length ?? 0
  if (/[가-힣A-Za-z)\]]\s*[:：]$/.test(t) && count(/[가-힣A-Za-z)\]]\s*[:：](?!\d|\/\/)/g) >= 2) return true
  if (t.length <= 60 && count(/[가-힣]\s?[:：](?!\d|\/\/)/g) >= 2) return true
  // 라벨 하나: 번호·글머리 없이 한글 라벨(8자 이하)로 시작해 값이 비었거나 짧은 줄("성명:", "성   명 : (인)", "성명: 홍길동")
  const one = /^([가-힣][가-힣 ]{0,10}?)\s*[:：](?!\d|\/\/)\s*(.*)$/.exec(t)
  return !!one && one[1].replace(/ /g, "").length <= 8 && one[2].length <= 20 && !/[:：]/.test(one[2])
}
