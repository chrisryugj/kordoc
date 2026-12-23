/**
 * 구역 ZIP 항목 읽기. 작은 구역은 종전대로 글(UTF-16 문자열)로 풀어 읽고, 큰 구역은 UTF-8 바이트째 XML 파서에 넘긴다.
 *
 * 한글이 섞인 구역 글은 UTF-16 으로 바이트 수의 두 배쯤이다(2만 행 표 구역: UTF-8 69MB, 문자열 131MB). 그 문자열은 DOM 이 속성과 글을
 * 꺼내 쓰는 원문이라 DOM 이 사는 동안 함께 살았고, 풀 때 조각 글 131MB 가 한 번 더 생겼다. 바이트째 읽으면 원문은 푼 바이트 하나다.
 * 바이트로 읽는 조건은 글로 풀어 읽은 것과 DOM 이 같을 때뿐이다: 올바른 UTF-8, 맨 앞 BOM·\r·U+FFFD·"<!"(DOCTYPE·주석·CDATA) 없음,
 * 엄격 모드로 읽힘. 하나라도 어긋나면 글로 풀어 종전 길로 읽는다(경고와 고쳐 읽기는 그 길이 한다).
 */

import { isUtf8 } from "node:buffer"
import type JSZip from "jszip"
import type { Utf8Bytes } from "../xml/dom.js"
import type { ParseWarning } from "../types.js"
import { stripDtd } from "../utils.js"
import { createXmlParser, readZipEntry, utf8Text } from "./parser-shared.js"

/** 이 크기(선언된 풀린 바이트)부터 바이트째 읽는다. utf8Text 가 조각으로 푸는 크기와 같다: 그 아래는 종전 길 그대로 */
export const BYTES_SECTION_MIN = 4 * 1024 * 1024

export interface SectionSource {
  /** 글로 푼 구역(작은 구역, 바이트로 읽을 수 없는 구역) */
  xml?: string
  /** UTF-8 바이트째 읽을 구역 */
  bytes?: Utf8Bytes
  /** 구역 글의 UTF-16 길이(글로 풀었을 때의 xml.length) */
  chars: number
  /** 변경 추적 삭제 시작 표지가 있다 */
  hasDeleteBegins: boolean
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]), REPLACEMENT = Buffer.from([0xef, 0xbf, 0xbd])

/** 글로 풀어 읽은 것과 같은 DOM 이 나오는 바이트인가(엄격 모드로 읽히는지는 파서가 본다) */
function plainUtf8(b: Buffer): boolean {
  return isUtf8(b) && !(b.length >= 3 && b.compare(BOM, 0, 3, 0, 3) === 0) && !b.includes(0x0d) && !b.includes("<!") && !b.includes(REPLACEMENT)
}

/** 올바른 UTF-8 바이트를 글로 풀었을 때의 UTF-16 길이: 이어지는 바이트(10xxxxxx)는 세지 않고 4바이트 글자는 둘로 센다 */
function utf16Length(b: Uint8Array): number {
  let n = 0
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!
    if ((c & 0xc0) !== 0x80) n += c >= 0xf0 ? 2 : 1
  }
  return n
}

/** 구역 항목을 읽는다. asText 면 늘 글로 푼다(구역 글을 정규식으로 훑는 호출자) */
export async function readSectionSource(file: JSZip.JSZipObject, used: number, asText = false): Promise<SectionSource> {
  const declared = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize
  if (!asText && typeof declared === "number" && declared >= BYTES_SECTION_MIN) {
    const raw = await readZipEntry(file, "uint8array", used)
    const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    if (plainUtf8(bytes)) return { bytes, chars: utf16Length(bytes), hasDeleteBegins: bytes.includes("deleteBegin") }
    const xml = utf8Text(bytes)
    return { xml, chars: xml.length, hasDeleteBegins: xml.includes("deleteBegin") }
  }
  const xml = await readZipEntry(file, "text", used)
  return { xml, chars: xml.length, hasDeleteBegins: xml.includes("deleteBegin") }
}

/** 읽은 구역 → DOM. 바이트는 여기서 놓는다(파서가 제 메모리로 옮겨 든다). 바이트째 읽히지 않으면(엄격 모드 거절) 글로 풀어 다시 읽고 src 를 글로 바꿔 둔다 */
export function sectionSourceDocument(src: SectionSource, warnings?: ParseWarning[]): Document {
  if (src.bytes) {
    const bytes = src.bytes
    src.bytes = undefined
    const doc = createXmlParser(warnings).parseFromBytes(bytes)
    if (doc) return doc
    src.xml = utf8Text(bytes)
  }
  return createXmlParser(warnings).parseFromString(stripDtd(src.xml!), "text/xml")
}
