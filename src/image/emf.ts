/**
 * EMF 그림의 머리와, WMF 안에 든 EMF 꺼내기 (Microsoft [MS-EMF]·[MS-WMF] 공개 명세).
 * Office 는 그림을 WMF 로 붙여 넣을 때 원본 EMF 를 주석 레코드(META_ESCAPE_ENHANCED_METAFILE) 여러 개에 나눠 함께 적는다. 겉 WMF 레코드는 그것을
 * 줄인 판이라 아이콘·격자·반투명 칠이 빠져 있다. 한글은 원본 EMF 로 그린다.
 */

const PLACEABLE = 0x9ac6cdd7

/** EMF 머리(EMR_HEADER 레코드, 서명 " EMF")인가. 앞 44바이트만 본다 */
export function isEmf(d: Uint8Array): boolean {
  return d.length >= 44 && d[0] === 1 && !d[1] && !d[2] && !d[3] && d[40] === 0x20 && d[41] === 0x45 && d[42] === 0x4d && d[43] === 0x46
}

/**
 * imgDim 이 없는 EMF 그림의 자르기 상자(imgClip) 기준 공간, HWPUNIT: 머리의 경계 상자(장치 화소) × 75 = 96 dpi. 상자 오른쪽·아래가 그 1% 안이면
 * 그림 끝으로 본다(한글이 1/120인치로 반올림한다). 코퍼스 HWP·HWPX 의 imgDim 없는 EMF 6개가 이 공간이다. 이보다 큰 상자(한 개, 단위를 달리
 * 적었다)와 EMF 아닌 그림은 null
 */
export function emfClipSpace(d: Uint8Array, right: number, bottom: number): [number, number] | null {
  if (!isEmf(d)) return null
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
  const [w, h] = [v.getInt32(16, true) - v.getInt32(8, true), v.getInt32(20, true) - v.getInt32(12, true)].map(n => n * 75)
  const end = (a: number, own: number): number => (Math.abs(a - own) <= own * 0.01 ? a : own)
  return right <= w * 1.01 && bottom <= h * 1.01 ? [end(right, w), end(bottom, h)] : null
}

/**
 * WMF 주석에 나눠 든 EMF 를 이어 돌려준다. 없거나, 조각이 빠지거나 섞였거나(조각 수·남은 크기·전체 크기), 검사합이 틀리면 null.
 * 검사합은 [MS-WMF] 가 EMF 낱말의 XOR 이라 적지만, 코퍼스의 WMF 185개는 모두 첫 조각의 검사합까지 넣은 WMF 전체 낱말의 합이 0(16비트)이다. 둘 다 받는다
 */
export function embeddedEmf(d: Uint8Array): Uint8Array | null {
  if (d.length < 18) return null
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), start = v.getUint32(0, true) === PLACEABLE ? 22 : 0
  const parts: Uint8Array[] = []
  let count = 0, total = 0, sum = 0, got = 0
  for (let o = start + 18; o + 6 <= d.length;) {
    const size = v.getUint32(o, true) * 2, fn = v.getUint16(o + 4, true)
    if (!fn || size < 6 || o + size > d.length) break
    // ESCAPE 레코드 가운데 MFCOMMENT(15) · "WMFC" · 종류 1(EMF 조각)
    if (fn === 0x0626 && size >= 44 && v.getUint16(o + 6, true) === 15 && v.getUint32(o + 10, true) === 0x43464d57 && v.getUint32(o + 14, true) === 1) {
      const n = v.getUint32(o + 32, true)
      if (!parts.length) { sum = v.getUint16(o + 22, true); count = v.getUint32(o + 28, true); total = v.getUint32(o + 40, true) }
      got += n
      if (44 + n > size || v.getUint32(o + 28, true) !== count || v.getUint32(o + 40, true) !== total || got + v.getUint32(o + 36, true) !== total) return null
      parts.push(d.subarray(o + 44, o + 44 + n))
    }
    o += size
  }
  if (!parts.length || parts.length !== count || got !== total) return null
  const emf = new Uint8Array(total)
  let at = 0
  for (const p of parts) { emf.set(p, at); at += p.length }
  let words = 0, xor = 0
  for (let o = start; o + 2 <= d.length; o += 2) words = (words + v.getUint16(o, true)) & 0xffff
  for (let o = 0; o + 2 <= total; o += 2) xor ^= emf[o] | (emf[o + 1] << 8)
  return isEmf(emf) && (words === 0 || (~xor & 0xffff) === sum) ? emf : null
}
