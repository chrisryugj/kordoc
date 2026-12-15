/**
 * XLS 칸 하이퍼링크: [MS-XLS] 2.4.140 HLink(0x01B8) = ref8(Ref8U: rwFirst rwLast colFirst colLast) · hlinkClsid(16) ·
 * hyperlink([MS-OSHARED] 2.3.7.1 Hyperlink Object). 바깥 주소만 꺼낸다: 문자열로 저장한 모니커(2.3.7.9 HyperlinkString)나
 * URL 모니커(2.3.7.6). 바깥 주소와 함께 든 위치(location)는 주소 문서 안 위치라 같이 꺼낸다(칸에는 주소#위치).
 * 파일 모니커·복합 모니커·문서 안 위치(location)만 있는 링크는 바깥 주소가 아니라 버린다(XLSX 칸 링크와 같다)
 */

const URL_MONIKER = "e0c9ea79f9bace118c8200aa004ba90b"  // {79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}

/** NUL 앞까지의 UTF-16LE 글(짝수 바이트만) */
function utf16z(d: Buffer, start: number, end: number): string {
  const s = d.subarray(start, start + ((Math.max(0, end - start)) & ~1)).toString("utf16le")
  const z = s.indexOf("\0")
  return z < 0 ? s : s.slice(0, z)
}

/** HLink 레코드 → 왼쪽 위 칸과 바깥 주소(거르기 전), 주소 문서 안 위치(location). 바깥 주소가 없거나 잘린 레코드면 null */
export function decodeHLink(d: Buffer): { row: number; col: number; url: string; location?: string } | null {
  if (d.length < 32) return null
  const row = d.readUInt16LE(0), col = d.readUInt16LE(4)
  let at = 24
  if (d.readUInt32LE(at) !== 2) return null  // streamVersion MUST 2
  const flags = d.readUInt32LE(at + 4)
  at += 8
  /** HyperlinkString: 글자 수(끝 NUL 포함) u32 · 글. 넘치면 null */
  const hstr = (): string | null => {
    if (at + 4 > d.length) return null
    const n = d.readUInt32LE(at)
    const end = at + 4 + n * 2
    if (n > (d.length - at - 4) / 2) return null
    const s = utf16z(d, at + 4, end)
    at = end
    return s
  }
  if (flags & 0x10 && hstr() === null) return null  // hlstmfHasDisplayName
  if (flags & 0x80 && hstr() === null) return null  // hlstmfHasFrameName
  if (!(flags & 0x01)) return null  // hlstmfHasMoniker 가 없으면 문서 안 위치뿐
  let url: string | null
  if (flags & 0x100) url = hstr()  // hlstmfMonikerSavedAsStr
  else {
    if (at + 20 > d.length || d.subarray(at, at + 16).toString("hex") !== URL_MONIKER) return null
    // URLMoniker: length u32(뒤 바이트 수: url 또는 url + 24) · NUL 로 끝나는 url
    const len = d.readUInt32LE(at + 16)
    const start = at + 20
    if (len > d.length - start) return null  // 잘린 레코드: 주소 앞부분만 링크로 내지 않는다
    url = utf16z(d, start, start + len)
    at = start + len
  }
  if (!url) return null
  // hlstmfHasLocationStr: 모니커 뒤 location 은 그 주소 문서 안 위치(XLSX location 과 같다). 잘렸으면 링크를 내지 않는다
  const location = flags & 0x08 ? hstr() : undefined
  if (location === null) return null
  return { row, col, url, ...(location ? { location } : {}) }
}
