/**
 * OLE 개체(4바이트 길이 머리 + 복합 문서)에 함께 저장된 미리보기 그림. 한글은 차트·엑셀 같은 개체를 만든 프로그램 없이도 그리도록 마지막으로 그린
 * 모습을 "\x02OlePresNNN" 스트림에 넣는다([MS-OLEDS] 2.3.4 OLEPresentationStream). 공개 표본의 차트 개체 155개가 모두 WMF 하나를 들고 있다
 */
import { readCfb } from "../hwp5/cfb-read.js"
import { isEmf } from "./emf.js"
import { dibToBmp } from "./wmf.js"

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const signed = (d: Uint8Array, at: number): boolean => SIGNATURE.every((b, i) => d[at + i] === b)

/** OLE 개체 자료인가. 한글은 복합 문서 앞에 길이 4바이트를 둔다 */
export const isOle = (d: Uint8Array): boolean => signed(d, 4) || signed(d, 0)

/** 클립보드 형식([MS-OLEDS] 2.1.1) */
const CF_METAFILEPICT = 3, CF_DIB = 8, CF_ENHMETAFILE = 14
/** 보기 종류: 내용(아이콘은 4) */
const ASPECT_CONTENT = 1

/** 개체에 든 그림 파일. 내용 보기를 아이콘보다 먼저 고른다. 그림이 없거나 읽지 못하면 null */
export function olePicture(d: Uint8Array): { bytes: Uint8Array; mime: string } | null {
  let first: { bytes: Uint8Array; mime: string } | null = null
  try {
    const { FileIndex } = readCfb(Buffer.from(d.buffer, d.byteOffset, d.byteLength).subarray(signed(d, 0) ? 0 : 4))
    for (const e of FileIndex) {
      if (!/^\x02OlePres\d{3}$/.test(e.name)) continue
      const s = Buffer.from(e.content ?? [])
      // 형식 표시(-1·-2 면 뒤 4바이트가 표준 형식, 그 밖은 이름 길이), 장치 정보(제 길이 포함), 보기·줄·알림·예약·너비·높이·자료 길이
      if (s.length < 40 || s.readUInt32LE(0) < 0xfffffffe) continue
      const at = 8 + s.readUInt32LE(8)
      if (at + 28 > s.length) continue
      const picture = pictureFile(s.readUInt32LE(4), s.subarray(at + 28, at + 28 + s.readUInt32LE(at + 24)))
      if (picture && s.readUInt32LE(at) === ASPECT_CONTENT) return picture
      first ??= picture
    }
  } catch { /* 깨진 복합 문서: 그림 없음 */ }
  return first
}

function pictureFile(format: number, data: Uint8Array): { bytes: Uint8Array; mime: string } | null {
  if (format === CF_METAFILEPICT && data.length >= 18 && data[0] === 1 && data[2] === 9) return { bytes: data, mime: "image/wmf" }
  if (format === CF_ENHMETAFILE && isEmf(data)) return { bytes: data, mime: "image/emf" }
  const bmp = format === CF_DIB ? dibToBmp(data) : null
  return bmp && { bytes: bmp, mime: "image/bmp" }
}
