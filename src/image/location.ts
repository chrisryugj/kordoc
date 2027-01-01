/**
 * 사진에 적힌 촬영 위치(위도·경도): EXIF 의 GPS IFD(TIFF 태그 0x8825)와 XMP 의 exif:GPS* 값을 찾고 지운다.
 * 휴대전화 사진을 문서에 넣으면 찍은 곳의 좌표가 그림 파일 안에 그대로 남는다. 바이트 길이는 바꾸지 않는다.
 */

const GPS_IFD = 0x8825
const LATITUDE = 2
const LONGITUDE = 4
/** TIFF 자료형 1~12 의 한 단위 바이트 수 */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]

/**
 * EXIF(TIFF 구조, [tiff, end)) 에 위도와 경도가 있는가. clear 면 GPS IFD 의 항목과 값을 모두 0 으로 바꿔 빈 IFD 로 만든다.
 * 위치를 모르는 채 찍은 사진도 GPS IFD 는 있어(판 번호·시각만, 또는 모두 0) 위도·경도 값이 0 이 아닐 때만 위치로 본다.
 */
export function exifLocation(b: Buffer, tiff: number, end: number, clear: boolean): boolean {
  if (tiff + 8 > end) return false
  const order = b.toString("latin1", tiff, tiff + 2)
  if (order !== "II" && order !== "MM") return false
  const le = order === "II"
  const u16 = (o: number): number => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
  const u32 = (o: number): number => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
  const entries = (ifd: number): number[] => {
    const at = tiff + ifd
    if (ifd < 8 || at + 2 > end) return []
    const n = Math.min(u16(at), Math.floor((end - at - 2) / 12))
    return Array.from({ length: n }, (_, i) => at + 2 + i * 12)
  }
  /** 항목의 값 구간 (4바이트 이하면 항목 안) */
  const span = (e: number): [number, number] | null => {
    const size = (TYPE_BYTES[u16(e + 2)] ?? 0) * u32(e + 4)
    const s = size <= 4 ? e + 8 : tiff + u32(e + 8)
    return size > 0 && s >= tiff && s + size <= end ? [s, s + size] : null
  }
  let found = false
  const pointer = entries(u32(tiff + 4)).find((e) => u16(e) === GPS_IFD)
  if (pointer === undefined) return false
  const gps = entries(u32(pointer + 8))
  const filled = (tag: number): boolean => gps.some((e) => {
    const at = u16(e) === tag ? span(e) : null
    return at !== null && b.subarray(at[0], at[1]).some((v, i, all) => {
      // 분수 셋(도·분·초)은 분자만 본다: 값이 없는 사진도 분모는 1 이다
      const unit = Math.floor(i / 4)
      return v !== 0 && (all.length < 8 || unit % 2 === 0)
    })
  })
  found = filled(LATITUDE) && filled(LONGITUDE)
  if (!found || !clear) return found
  for (const e of gps) {
    const at = span(e)
    if (at) b.fill(0, at[0], at[1])
  }
  const start = tiff + u32(pointer + 8)
  b.fill(0, start, Math.min(end, start + 2 + gps.length * 12 + 4))
  return true
}

/** XMP 글([start, end)) 에 exif:GPSLatitude·GPSLongitude 가 있는가. clear 면 GPS* 값의 글자를 "*" 로 */
export function xmpLocation(b: Buffer, start: number, end: number, clear: boolean): boolean {
  const text = b.toString("latin1", start, end)
  if (!/GPSLatitude(?:\s*=\s*["']|>)\s*[\d-]/.test(text) || !/GPSLongitude(?:\s*=\s*["']|>)\s*[\d-]/.test(text)) return false
  if (clear) {
    for (const m of text.matchAll(/(GPS[A-Za-z]+(?:\s*=\s*["']|>))([^"'<]+)/g)) {
      const at = start + m.index! + m[1].length
      for (let i = at; i < at + m[2].length; i++) if (b[i] > 0x20 && b[i] < 0x80) b[i] = 0x2a
    }
  }
  return true
}
