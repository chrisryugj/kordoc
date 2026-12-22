/**
 * 벡터 WMF → SVG 글. 한글은 그림을 WMF 로 저장하기도 한다(선·도형·글이 든 메모 그림 등) — 브라우저와 래스터는 WMF 를 못 그려 빈 자리였다.
 * Microsoft [MS-WMF] 공개 명세의 레코드(크기 4바이트 word 수 + 함수 번호 2바이트 + 인자)를 차례로 읽어 펜·붓·글꼴·창 좌표를 따라 그린다.
 * 좌표는 처음 창(SETWINDOWORG·EXT, 없으면 배치 헤더 경계) 크기의 viewBox 로 옮기고, 그림 상자에 맞게 늘인다(preserveAspectRatio none).
 * 그리지 않는 것: 자르기 영역, 래스터 연산(ROP, PATBLT 의 검정·흰 칠과 비트맵의 SRCAND·SRCPAINT 투명만), 무늬 붓(단색으로), 경로·영역 레코드.
 */

import { dibToBmp } from "../image/wmf.js"
import { bmpToRgba, encodePng } from "../image/transcode.js"

const PLACEABLE = 0x9ac6cdd7

/**
 * WMF 안 비트맵(DIB) → PNG. 쪽 래스터(librsvg)는 그림 SVG 안 BMP 를 그리지 못해 빈 자리였다. 마스크 두 장으로 투명 그림을 찍는 꼴
 * (SRCPAINT 흑백 마스크 뒤 SRCAND 그림: Office 도표 WMF)은 SRCAND 그림의 흰 화소·SRCPAINT 마스크의 검정 화소가 바닥을 바꾸지 않으므로
 * 그 화소를 투명으로 둔다(rhwp 156793334 한컴 PDF 5쪽 원·막대 도표). 그 밖 래스터 연산은 그대로 덮는다. 읽지 못하면 null
 */
function dibPng(dib: Uint8Array, rop: number): Uint8Array | null {
  const bmp = dibToBmp(dib)
  const px = bmp && bmpToRgba(bmp)
  if (!px) return null
  const clear = rop === 0x008800c6 ? 255 : rop === 0x00ee0086 ? 0 : -1
  if (clear >= 0) for (let i = 0; i < px.data.length; i += 4) if (px.data[i] === clear && px.data[i + 1] === clear && px.data[i + 2] === clear) px.data[i + 3] = 0
  return encodePng(px.width, px.height, px.data)
}

interface Pen { style: number; width: number; color: string }
interface Brush { style: number; color: string }
interface Font { height: number; weight: number; italic: boolean; underline: boolean; strike: boolean; charset: number; face: string; escapement: number }
type Obj = { kind: "pen"; v: Pen } | { kind: "brush"; v: Brush } | { kind: "font"; v: Font } | { kind: "other" }
interface State { pen: Pen; brush: Brush; font: Font; textColor: string; bkColor: string; bkOpaque: boolean; textAlign: number; polyFill: number; orgX: number; orgY: number; extX: number; extY: number }

/** WMF 머리(배치 헤더 또는 표준 헤더)인가 */
export function isWmf(d: Uint8Array): boolean {
  if (d.length < 18) return false
  if (d[0] === 0xd7 && d[1] === 0xcd && d[2] === 0xc6 && d[3] === 0x9a) return true
  return (d[0] === 1 || d[0] === 2) && d[1] === 0 && d[2] === 9 && d[3] === 0
}

/**
 * imgDim 이 없는 WMF 그림(HWP 는 늘 없다)의 자르기 상자(imgClip) 기준 공간, HWPUNIT. 한글은 파일에서 넣은 WMF 는 제 크기(배치 헤더 경계,
 * 없으면 처음 창 크기 × 75 = 96 dpi) 공간에, 클립보드로 넣은 WMF 는 15000 × 15000 공간에 자르기 상자를 적는다. 코퍼스 HWP·HWPX 의
 * imgDim 없는 WMF 그림 180여 개가 모두 둘 중 하나였다(상자 오른쪽·아래가 제 크기의 1% 안이거나 15000 이하). 제 크기 쪽이면 상자
 * 오른쪽·아래를 그림 끝으로 본다(반올림 차). 어느 쪽도 아니거나 WMF 가 아니면 null
 */
export function wmfClipSpace(d: Uint8Array, right: number, bottom: number): [number, number] | null {
  if (!isWmf(d)) return null
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
  let own: [number, number] | undefined
  let o = 0
  if (v.getUint32(0, true) === PLACEABLE) {
    const inch = v.getUint16(14, true) || 1440
    own = [Math.abs(v.getInt16(10, true) - v.getInt16(6, true)) / inch * 7200, Math.abs(v.getInt16(12, true) - v.getInt16(8, true)) / inch * 7200]
    o = 22
  }
  for (o += 18; !own && o + 10 <= d.length;) {
    const size = v.getUint32(o, true)
    if (size < 3) break
    if (v.getUint16(o + 4, true) === 0x020c) own = [Math.abs(v.getInt16(o + 8, true)) * 75, Math.abs(v.getInt16(o + 6, true)) * 75]
    o += size * 2
  }
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= b * 0.01
  if (own && near(right, own[0]) && near(bottom, own[1])) return [right, bottom]
  return right <= 15000 && bottom <= 15000 ? [15000, 15000] : null
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const colorOf = (v: DataView, o: number): string => `#${[0, 1, 2].map(k => v.getUint8(o + k).toString(16).padStart(2, "0")).join("")}`

/** 글꼴 문자 집합 → 글자 풀이(한글 129·130 은 euc-kr, 기호 2 는 latin1, 나머지 windows-1252) */
function decodeText(bytes: Uint8Array, charset: number): string {
  const label = charset === 129 || charset === 130 ? "euc-kr" : charset === 2 ? "latin1" : charset === 0 ? "windows-1252" : "euc-kr"
  try { return new TextDecoder(label).decode(bytes) } catch { return new TextDecoder("latin1").decode(bytes) }
}

/** WMF → SVG 글. WMF 가 아니거나 그릴 것이 없거나 손상되면 null */
export function wmfToSvg(d: Uint8Array): string | null {
  if (!isWmf(d)) return null
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
  let o = 0
  let bbox: [number, number, number, number] | undefined
  if (v.getUint32(0, true) === PLACEABLE) { bbox = [v.getInt16(6, true), v.getInt16(8, true), v.getInt16(10, true), v.getInt16(12, true)]; o = 22 }
  if (o + 18 > d.length || v.getUint16(o + 2, true) !== 9) return null
  const nObjects = v.getUint16(o + 10, true)
  o += 18
  const objs: Array<Obj | undefined> = new Array(Math.min(nObjects, 4096)).fill(undefined)
  let st: State = {
    pen: { style: 0, width: 0, color: "#000000" }, brush: { style: 0, color: "#ffffff" },
    font: { height: 12, weight: 400, italic: false, underline: false, strike: false, charset: 129, face: "", escapement: 0 },
    textColor: "#000000", bkColor: "#ffffff", bkOpaque: true, textAlign: 0, polyFill: 1,
    orgX: bbox ? bbox[0] : 0, orgY: bbox ? bbox[1] : 0, extX: bbox ? bbox[2] - bbox[0] : 0, extY: bbox ? bbox[3] - bbox[1] : 0,
  }
  const stack: State[] = []
  let first: { orgX: number; orgY: number; extX: number; extY: number } | undefined = st.extX && st.extY ? { orgX: st.orgX, orgY: st.orgY, extX: st.extX, extY: st.extY } : undefined
  const out: string[] = []
  let curX = 0, curY = 0
  // 첫 창 크기 기준 좌표로(창이 바뀌면 그 창 기준으로 늘인다)
  const W = (): number => Math.abs(first?.extX || 1), H = (): number => Math.abs(first?.extY || 1)
  const mx = (x: number): number => (st.extX ? (x - st.orgX) * W() / st.extX : x - st.orgX)
  const my = (y: number): number => (st.extY ? (y - st.orgY) * H() / st.extY : y - st.orgY)
  const sc = (): number => (st.extX ? Math.abs(W() / st.extX) : 1)
  const num = (n: number): string => String(Math.round(n * 100) / 100)
  const strokeAttr = (): string => {
    const p = st.pen
    if ((p.style & 0xf) === 5) return ` stroke="none"`
    const w = p.width > 0 ? p.width * sc() : Math.max(W(), H()) / 1000
    const dash = (p.style & 0xf) === 1 ? ` stroke-dasharray="${num(w * 4)},${num(w * 2)}"` : (p.style & 0xf) === 2 ? ` stroke-dasharray="${num(w)},${num(w)}"` : (p.style & 0xf) >= 3 && (p.style & 0xf) <= 4 ? ` stroke-dasharray="${num(w * 4)},${num(w)},${num(w)},${num(w)}"` : ""
    return ` stroke="${p.color}" stroke-width="${num(w)}"${dash}`
  }
  const fillAttr = (): string => (st.brush.style === 1 ? ` fill="none"` : ` fill="${st.brush.color}" fill-rule="${st.polyFill === 2 ? "nonzero" : "evenodd"}"`)
  const pts = (at: number, n: number): string => {
    const a: string[] = []
    for (let k = 0; k < n; k++) a.push(`${num(mx(v.getInt16(at + k * 4, true)))},${num(my(v.getInt16(at + k * 4 + 2, true)))}`)
    return a.join(" ")
  }
  const put = (obj: Obj): void => { const k = objs.indexOf(undefined); if (k >= 0) objs[k] = obj }
  let drawn = 0
  while (o + 6 <= d.length) {
    const size = v.getUint32(o, true), fn = v.getUint16(o + 4, true)
    if (size < 3 || o + size * 2 > d.length) break
    const p = o + 6, end = o + size * 2
    const i16 = (k: number): number => (p + k + 2 <= end ? v.getInt16(p + k, true) : 0)
    const u16 = (k: number): number => (p + k + 2 <= end ? v.getUint16(p + k, true) : 0)
    switch (fn) {
      case 0x0000: o = d.length; continue // EOF
      case 0x001e: stack.push({ ...st }); break // SAVEDC
      case 0x0127: { const n = i16(0); for (let k = 0; k < (n < 0 ? -n : 1) && stack.length; k++) st = stack.pop()!; break } // RESTOREDC
      case 0x020b: st.orgY = i16(0); st.orgX = i16(2); break // SETWINDOWORG
      case 0x020c: st.extY = i16(0); st.extX = i16(2); if (!first && st.extX && st.extY) first = { orgX: st.orgX, orgY: st.orgY, extX: st.extX, extY: st.extY }; break // SETWINDOWEXT
      case 0x0209: st.textColor = colorOf(v, p); break // SETTEXTCOLOR
      case 0x0201: st.bkColor = colorOf(v, p); break // SETBKCOLOR
      case 0x0102: st.bkOpaque = u16(0) === 2; break // SETBKMODE
      case 0x012e: st.textAlign = u16(0); break // SETTEXTALIGN
      case 0x0106: st.polyFill = u16(0); break // SETPOLYFILLMODE
      case 0x02fa: put({ kind: "pen", v: { style: u16(0), width: i16(2), color: colorOf(v, p + 6) } }); break // CREATEPENINDIRECT
      case 0x02fc: put({ kind: "brush", v: { style: u16(0), color: colorOf(v, p + 2) } }); break // CREATEBRUSHINDIRECT
      case 0x02fb: { // CREATEFONTINDIRECT
        const faceBytes = d.subarray(p + 18, Math.min(end, p + 50))
        const z = faceBytes.indexOf(0)
        put({ kind: "font", v: { height: i16(0), escapement: i16(4), weight: i16(8), italic: !!d[p + 10], underline: !!d[p + 11], strike: !!d[p + 12], charset: d[p + 13] ?? 0, face: decodeText(faceBytes.subarray(0, z < 0 ? faceBytes.length : z), d[p + 13] ?? 0) } })
        break
      }
      case 0x00f7: case 0x01f9: case 0x0142: case 0x06ff: put({ kind: "other" }); break // 팔레트·무늬 붓·영역 — 자리만
      case 0x012d: { const ob = objs[u16(0)]; if (ob?.kind === "pen") st.pen = ob.v; else if (ob?.kind === "brush") st.brush = ob.v; else if (ob?.kind === "font") st.font = ob.v; break } // SELECTOBJECT
      case 0x01f0: { const k = u16(0); if (k < objs.length) objs[k] = undefined; break } // DELETEOBJECT
      case 0x0214: curY = i16(0); curX = i16(2); break // MOVETO
      case 0x0213: { const y = i16(0), x = i16(2); out.push(`<line x1="${num(mx(curX))}" y1="${num(my(curY))}" x2="${num(mx(x))}" y2="${num(my(y))}"${strokeAttr()}/>`); curX = x; curY = y; drawn++; break } // LINETO
      case 0x0325: { const n = u16(0); if (p + 2 + n * 4 <= end) { out.push(`<polyline points="${pts(p + 2, n)}" fill="none"${strokeAttr()}/>`); drawn++ } break } // POLYLINE
      case 0x0324: { const n = u16(0); if (p + 2 + n * 4 <= end) { out.push(`<polygon points="${pts(p + 2, n)}"${fillAttr()}${strokeAttr()}/>`); drawn++ } break } // POLYGON
      case 0x0538: { // POLYPOLYGON
        const n = u16(0), counts = Array.from({ length: n }, (_, k) => u16(2 + k * 2))
        let at = p + 2 + n * 2
        const parts: string[] = []
        for (const c of counts) { if (at + c * 4 > end) break; parts.push(`M${pts(at, c).replace(/ /g, " L")}Z`); at += c * 4 }
        if (parts.length) { out.push(`<path d="${parts.join(" ")}"${fillAttr()}${strokeAttr()}/>`); drawn++ }
        break
      }
      case 0x041b: case 0x0418: case 0x061c: { // RECTANGLE·ELLIPSE·ROUNDRECT
        const off = fn === 0x061c ? 4 : 0
        const b = i16(off), r = i16(off + 2), t = i16(off + 4), l = i16(off + 6)
        const x0 = Math.min(mx(l), mx(r)), y0 = Math.min(my(t), my(b)), w = Math.abs(mx(r) - mx(l)), h = Math.abs(my(b) - my(t))
        if (fn === 0x0418) out.push(`<ellipse cx="${num(x0 + w / 2)}" cy="${num(y0 + h / 2)}" rx="${num(w / 2)}" ry="${num(h / 2)}"${fillAttr()}${strokeAttr()}/>`)
        else out.push(`<rect x="${num(x0)}" y="${num(y0)}" width="${num(w)}" height="${num(h)}"${fn === 0x061c ? ` rx="${num(Math.abs(i16(2) * sc()) / 2)}" ry="${num(Math.abs(i16(0) * sc()) / 2)}"` : ""}${fillAttr()}${strokeAttr()}/>`)
        drawn++
        break
      }
      case 0x0521: case 0x0a32: { // TEXTOUT·EXTTEXTOUT
        let x: number, y: number, bytes: Uint8Array, dx: number[] = []
        if (fn === 0x0521) {
          const n = u16(0), sp = p + 2
          bytes = d.subarray(sp, Math.min(end, sp + n))
          const after = sp + n + (n % 2)
          y = after + 2 <= end ? v.getInt16(after, true) : 0; x = after + 4 <= end ? v.getInt16(after + 2, true) : 0
        } else {
          y = i16(0); x = i16(2)
          const n = u16(4), opts = u16(6)
          let sp = p + 8
          if (opts & 0x6) {
            if (opts & 0x2 && sp + 8 <= end) { const l = v.getInt16(sp, true), t = v.getInt16(sp + 2, true), r = v.getInt16(sp + 4, true), b = v.getInt16(sp + 6, true); out.push(`<rect x="${num(Math.min(mx(l), mx(r)))}" y="${num(Math.min(my(t), my(b)))}" width="${num(Math.abs(mx(r) - mx(l)))}" height="${num(Math.abs(my(b) - my(t)))}" fill="${st.bkColor}"/>`) }
            sp += 8
          }
          bytes = d.subarray(sp, Math.min(end, sp + n))
          let at = sp + n + (n % 2)
          for (let k = 0; k < n && at + 2 <= end; k++, at += 2) dx.push(v.getInt16(at, true))
        }
        if (st.textAlign & 1) { x = curX; y = curY }
        const text = decodeText(bytes, st.font.charset)
        if (!text.trim()) break
        const f = st.font, size = Math.abs(f.height || 12) * (f.height > 0 ? 0.85 : 1) * Math.abs(H() / (st.extY || H()))
        const ha = st.textAlign & 6, va = st.textAlign & 24
        const by = my(y) + (va === 24 ? 0 : va === 8 ? -size * 0.12 : size * 0.88)
        // 글자마다 간격(dx)이 있으면 글자 x 를 하나씩 적는다(바이트 간격이라 2바이트 글자는 두 칸을 더한다)
        let xs = num(mx(x))
        if (dx.length && ha === 0) {
          const chars = Array.from(text), list: string[] = []
          let cx = x, bi = 0
          for (const ch of chars) { list.push(num(mx(cx))); const nb = new TextEncoder().encode(ch).length > 1 && f.charset !== 0 ? 2 : 1; for (let k = 0; k < nb; k++) cx += dx[bi++] ?? 0 }
          xs = list.join(" ")
        }
        const anchor = ha === 6 ? ` text-anchor="middle"` : ha === 2 ? ` text-anchor="end"` : ""
        const rot = f.escapement ? ` transform="rotate(${num(-f.escapement / 10)} ${num(mx(x))} ${num(by)})"` : ""
        const deco = [f.underline ? "underline" : "", f.strike ? "line-through" : ""].filter(Boolean).join(" ")
        out.push(`<text x="${xs}" y="${num(by)}" font-size="${num(size)}" font-family="${esc(f.face ? `'${f.face}',` : "")}sans-serif" fill="${st.textColor}"${f.weight >= 600 ? ` font-weight="bold"` : ""}${f.italic ? ` font-style="italic"` : ""}${deco ? ` text-decoration="${deco}"` : ""}${anchor}${rot} xml:space="preserve">${esc(text)}</text>`)
        drawn++
        break
      }
      case 0x061d: { // PATBLT — 사각형을 지금 붓으로 칠한다(굵은 선을 이것으로 긋는 WMF 가 많다. 검정·흰 래스터 연산은 그 색)
        const rop = v.getUint32(p, true), h = i16(4), w = i16(6), y = i16(8), x = i16(10)
        const color = rop === 0x00000042 ? "#000000" : rop === 0x00ff0062 ? "#ffffff" : st.brush.style === 1 ? "" : st.brush.color
        if (!color || !w || !h) break
        const x0 = mx(x), y0 = my(y), x1 = mx(x + w), y1 = my(y + h)
        out.push(`<rect x="${num(Math.min(x0, x1))}" y="${num(Math.min(y0, y1))}" width="${num(Math.abs(x1 - x0))}" height="${num(Math.abs(y1 - y0))}" fill="${color}"/>`)
        drawn++
        break
      }
      case 0x0940: case 0x0f43: case 0x0b41: { // DIBBITBLT·STRETCHDIB·DIBSTRETCHBLT — 대상 사각형에 비트맵
        const at = fn === 0x0f43 ? 22 : fn === 0x0b41 ? 20 : 16
        const [hOff, wOff, yOff, xOff] = fn === 0x0f43 ? [14, 16, 18, 20] : fn === 0x0b41 ? [12, 14, 16, 18] : [8, 10, 12, 14]
        if (p + at >= end) break
        const png = dibPng(d.subarray(p + at, end), v.getUint32(p, true))
        if (!png) break
        const x0 = mx(i16(xOff)), y0 = my(i16(yOff)), x1 = mx(i16(xOff) + i16(wOff)), y1 = my(i16(yOff) + i16(hOff))
        out.push(`<image x="${num(Math.min(x0, x1))}" y="${num(Math.min(y0, y1))}" width="${num(Math.abs(x1 - x0))}" height="${num(Math.abs(y1 - y0))}" preserveAspectRatio="none" href="data:image/png;base64,${Buffer.from(png).toString("base64")}"/>`)
        drawn++
        break
      }
    }
    o = end
  }
  if (!drawn || !first) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(W())} ${num(H())}" preserveAspectRatio="none">${out.join("")}</svg>`
}
