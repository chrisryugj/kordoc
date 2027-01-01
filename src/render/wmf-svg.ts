/**
 * 벡터 WMF → SVG 글. 한글은 그림을 WMF 로 저장하기도 한다(선·도형·글이 든 메모 그림 등) — 브라우저와 래스터는 WMF 를 못 그려 빈 자리였다.
 * Microsoft [MS-WMF] 공개 명세의 레코드(크기 4바이트 word 수 + 함수 번호 2바이트 + 인자)를 차례로 읽어 펜·붓·글꼴·창 좌표를 따라 그린다.
 * 좌표는 처음 창(SETWINDOWORG·EXT, 없으면 배치 헤더 경계) 크기의 viewBox 로 옮기고, 그림 상자에 맞게 늘인다(preserveAspectRatio none).
 * 그리지 않는 것: 자르기 영역, 래스터 연산(ROP, PATBLT 의 검정·흰 칠과 비트맵의 SRCAND·SRCPAINT 투명, 무늬 붓의 비치는 칠만), 점·경로·영역 레코드.
 * 무늬 붓과 해칭 붓은 화소를 섞은 색으로 칠한다(한컴 PDF 의 무늬 한 화소가 0.14~0.24pt 라 눈에는 고른 색이다).
 */

import { dibToBmp } from "../image/wmf.js"
import { bmpToRgba, encodePng, newPixelBudget, type PixelBudget } from "../image/transcode.js"
import { decodeCp949 } from "../shared/cp949.js"
import { decodeCp1252 } from "../shared/cp1252.js"

const PLACEABLE = 0x9ac6cdd7

/** 문서 하나의 WMF 를 바꿔 만드는 SVG 글자 수 상한. 코퍼스 WMF 문서 82건은 많아야 854만 자(화소는 7,018만, 상한 MAX_DOC_PIXELS) */
const MAX_WMF_SVG_CHARS = 32 * 1024 * 1024
/** 상태 쌓기(SAVEDC) 깊이 상한. 6바이트 레코드가 상태 객체를 새로 만든다 */
export const MAX_SAVED_STATES = 1024
/** 메타파일 안 비트맵을 PNG 로 누르는 zlib 단계. 네 색 잡음 비트맵을 채운 그림이 문서 상한에서 멈출 때까지 기본(6)은 13.3초, 4 는 2.3초다. 코퍼스 비트맵은 4 가 2.6배 빠르고 10% 길다 */
export const PNG_LEVEL = 4
/** 문서 하나의 조판이 WMF 제 크기를 보려고 푸는 바이트 합 상한. 코퍼스 문서는 많아야 171MB */
const MAX_WMF_PEEK = 256 * 1024 * 1024

/**
 * 문서 하나가 WMF 를 바꾸는 데 쓰는 상한(푼 비트맵 화소·만든 글자). 화소만 크게 적은 압축 비트맵 300개를 넣은 22KB 그림이 3.8초, 선 레코드 100만 개를
 * 넣은 9.8MB 그림이 73MB 글을 만들었다. 넘으면 그 그림은 그리지 않고 warnings 에 문서마다 한 번 적는다. emf 는 EMF 를 바꾸는 데 쓰는 같은 크기의 상한이다(emf-svg)
 */
export interface WmfBudget { pixels: PixelBudget; chars: number; peek: { left: number }; over: boolean; warnings?: string[]; emf?: WmfBudget }

export const newWmfBudget = (warnings?: string[]): WmfBudget => ({ pixels: newPixelBudget(), chars: MAX_WMF_SVG_CHARS, peek: { left: MAX_WMF_PEEK }, over: false, warnings })

function giveUp(budget: WmfBudget): null {
  if (!budget.over) budget.warnings?.push("WMF 그림을 그리는 양이 문서 상한을 넘어, 넘은 WMF 그림은 빼고 그렸습니다")
  budget.over = true
  return null
}

/**
 * WMF 안 비트맵(DIB) → PNG. 쪽 래스터(librsvg)는 그림 SVG 안 BMP 를 그리지 못해 빈 자리였다. 마스크 두 장으로 투명 그림을 찍는 꼴
 * (SRCPAINT 흑백 마스크 뒤 SRCAND 그림: Office 도표 WMF)은 SRCAND 그림의 흰 화소·SRCPAINT 마스크의 검정 화소가 바닥을 바꾸지 않으므로
 * 그 화소를 투명으로 둔다(rhwp 156793334 한컴 PDF 5쪽 원·막대 도표). 그 밖 래스터 연산은 그대로 덮는다. 읽지 못하면 null
 */
function dibPng(dib: Uint8Array, rop: number, budget: PixelBudget): Uint8Array | null {
  const bmp = dibToBmp(dib)
  const px = bmp && bmpToRgba(bmp, budget)
  if (!px) return null
  const clear = rop === 0x008800c6 ? 255 : rop === 0x00ee0086 ? 0 : -1
  if (clear >= 0) for (let i = 0; i < px.data.length; i += 4) if (px.data[i] === clear && px.data[i + 1] === clear && px.data[i + 2] === clear) px.data[i + 3] = 0
  return encodePng(px.width, px.height, px.data, PNG_LEVEL)
}

/** 무늬 붓 비트맵 → 섞은 색과 어두운 비율. 읽지 못하면 칠하지 않는 붓 */
function patternBrush(dib: Uint8Array, budget: PixelBudget): Brush {
  const bmp = dibToBmp(dib), px = bmp && bmpToRgba(bmp, budget)
  if (!px) return { style: 1, color: "#ffffff" }
  const sum = [0, 0, 0], n = px.data.length / 4
  for (let i = 0; i < px.data.length; i++) if (i % 4 < 3) sum[i % 4] += px.data[i]
  return { style: 3, color: `#${sum.map(s => Math.round(s / n).toString(16).padStart(2, "0")).join("")}`, shade: 1 - (sum[0] + sum[1] + sum[2]) / (765 * n) }
}

interface Pen { style: number; width: number; color: string }
/** shade: 무늬 붓의 어두운 비율(검정 화소뿐이면 1) */
interface Brush { style: number; color: string; shade?: number }
interface Font { height: number; weight: number; italic: boolean; underline: boolean; strike: boolean; charset: number; face: string; escapement: number }
type Obj = { kind: "pen"; v: Pen } | { kind: "brush"; v: Brush } | { kind: "font"; v: Font } | { kind: "other" }
interface State { pen: Pen; brush: Brush; font: Font; textColor: string; bkColor: string; bkOpaque: boolean; textAlign: number; polyFill: number; rop2: number; orgX: number; orgY: number; extX: number; extY: number }

/** WMF 머리(배치 헤더 또는 표준 헤더)인가 */
export function isWmf(d: Uint8Array): boolean {
  if (d.length < 18) return false
  if (d[0] === 0xd7 && d[1] === 0xcd && d[2] === 0xc6 && d[3] === 0x9a) return true
  return (d[0] === 1 || d[0] === 2) && d[1] === 0 && d[2] === 9 && d[3] === 0
}

/** WMF 의 제 크기(HWPUNIT): 배치 헤더 경계, 없으면 처음 창 크기 × 75 = 96 dpi. WMF 가 아니거나 크기를 적지 않았으면 undefined */
export function wmfOwnSize(d: Uint8Array): [number, number] | undefined {
  if (!isWmf(d)) return undefined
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
  return own
}

/**
 * imgDim 이 없는 WMF 그림(HWP 는 늘 없다)의 자르기 상자(imgClip) 기준 공간, HWPUNIT. 한글은 파일에서 넣은 WMF 는 제 크기(wmfOwnSize)
 * 공간에, 클립보드로 넣은 WMF 는 15000 × 15000 공간에 자르기 상자를 적는다. 코퍼스 HWP·HWPX 의
 * imgDim 없는 WMF 그림 180여 개가 모두 둘 중 하나였다(상자 오른쪽·아래가 제 크기의 1% 안이거나 15000 이하). 제 크기 쪽이면 상자
 * 오른쪽·아래를 그림 끝으로 본다(반올림 차). 어느 쪽도 아니면 null
 */
export function wmfClipSpace(own: [number, number] | undefined, right: number, bottom: number): [number, number] | null {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= b * 0.01
  if (own && near(right, own[0]) && near(bottom, own[1])) return [right, bottom]
  return right <= 15000 && bottom <= 15000 ? [15000, 15000] : null
}

/** XML 1.0 에 쓸 수 없는 글자(제어 글자와 U+FFFE·U+FFFF). 그대로 실으면 그림 SVG 가 깨져 그림이 통째로 빠진다 */
export const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g
export const esc = (s: string): string => s.replace(CONTROL, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
export const colorOf = (v: DataView, o: number): string => `#${[0, 1, 2].map(k => v.getUint8(o + k).toString(16).padStart(2, "0")).join("")}`

/** 글꼴 문자 집합([MS-WMF] CharacterSet) → 글자 풀이 이름. 여기 없는 값(한글 129·130, 기본 1)은 euc-kr. 아랍 글꼴(178) 글이 "柬警" 으로 나왔다(licbyl2 18137797) */
const CHARSETS: Record<number, string> = {
  0: "windows-1252", 2: "latin1", 77: "macintosh", 128: "shift_jis", 134: "gbk", 136: "big5", 161: "windows-1253", 162: "windows-1254",
  163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257", 204: "windows-1251", 222: "windows-874", 238: "windows-1250",
}
/** 한 글자가 두 바이트일 수 있는 문자 집합 */
export const isDoubleByte = (charset: number): boolean => /^(euc-kr|shift_jis|gbk|big5)$/.test(CHARSETS[charset] ?? "euc-kr")
/** 오른쪽에서 왼쪽으로 쓰는 문자 집합(히브리·아랍). 글자마다 x 를 적으면 차례가 뒤집히고 이어 쓴 꼴이 끊긴다 */
const isRightToLeft = (charset: number): boolean => charset === 177 || charset === 178

export function decodeText(bytes: Uint8Array, charset: number): string {
  const label = CHARSETS[charset]
  if (label === "windows-1252" || label === "latin1") return decodeCp1252(bytes)
  try { return label ? new TextDecoder(label).decode(bytes) : decodeCp949(bytes) } catch { return decodeCp1252(bytes) }
}

/** WMF → SVG 글. WMF 가 아니거나 그릴 것이 없거나 손상되거나 상한(budget)을 넘으면 null */
export function wmfToSvg(d: Uint8Array, budget: WmfBudget = newWmfBudget()): string | null {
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
    textColor: "#000000", bkColor: "#ffffff", bkOpaque: true, textAlign: 0, polyFill: 1, rop2: 13,
    orgX: bbox ? bbox[0] : 0, orgY: bbox ? bbox[1] : 0, extX: bbox ? bbox[2] - bbox[0] : 0, extY: bbox ? bbox[3] - bbox[1] : 0,
  }
  const stack: State[] = []
  let first: { orgX: number; orgY: number; extX: number; extY: number } | undefined = st.extX && st.extY ? { orgX: st.orgX, orgY: st.orgY, extX: st.extX, extY: st.extY } : undefined
  const out: string[] = []
  const emit = (t: string): void => { budget.chars -= t.length; out.push(t) }
  let curX = 0, curY = 0
  /** 앞 글 레코드가 두 바이트 글자의 앞 바이트 하나뿐이었으면 그 바이트와 자리 */
  let lead: { byte: number; x: number; y: number } | undefined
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
  // Office 는 비치는 칠을 세 걸음으로 적는다: 붓 색으로 뒤집기(PATINVERT), 검정·흰 무늬 붓으로 AND, 다시 뒤집기. 무늬의 검정 화소만 그 색이 되고 나머지는
  // 밑그림 그대로다. veil 은 뒤집어 둔 색과 사각형이고, AND 하는 칠(masked)을 무늬의 어두운 비율만큼 비치는 그 색으로 그린다
  let veil: { color: string; box: number[] } | undefined
  const paintAttr = (masked: boolean): string => {
    const { style, color, shade } = st.brush
    if (style === 1) return ` fill="none"`
    const mask = masked && style === 3
    return ` fill="${mask ? veil?.color ?? "#000000" : color}"${mask || style === 2 ? ` fill-opacity="${num(shade ?? 1)}"` : ""}`
  }
  const fillAttr = (): string => paintAttr(st.rop2 === 9) + (st.brush.style === 1 ? "" : ` fill-rule="${st.polyFill === 2 ? "nonzero" : "evenodd"}"`)
  /** 비트맵 없이 지금 붓으로 사각형을 칠하는 래스터 연산. PATBLT(굵은 선을 이것으로 긋는 WMF 가 많다)와 비트맵 없는 DIBBITBLT·DIBSTRETCHBLT */
  const patBlt = (rop: number, h: number, w: number, y: number, x: number): void => {
    let box = [Math.min(mx(x), mx(x + w)), Math.min(my(y), my(y + h)), Math.max(mx(x), mx(x + w)), Math.max(my(y), my(y + h))]
    if (rop === 0x005a0049) { veil = veil ? undefined : { color: st.brush.color, box }; return }
    const and = rop === 0x00a000c9
    if (rop === 0x00aa0029 || (and && !(veil && st.brush.style === 3))) return
    if (and) box = box.map((e, k) => (k < 2 ? Math.max : Math.min)(e, veil!.box[k]))
    const fill = rop === 0x00000042 ? ` fill="#000000"` : rop === 0x00ff0062 ? ` fill="#ffffff"` : paintAttr(and)
    if (fill === ` fill="none"` || box[2] <= box[0] || box[3] <= box[1]) return
    emit(`<rect x="${num(box[0])}" y="${num(box[1])}" width="${num(box[2] - box[0])}" height="${num(box[3] - box[1])}"${fill}/>`)
    drawn++
  }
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
    const u32 = (k: number): number => (p + k + 4 <= end ? v.getUint32(p + k, true) : 0)
    const color = (k: number): string => (p + k + 3 <= end ? colorOf(v, p + k) : "#000000")
    if (budget.chars < 0 || stack.length > MAX_SAVED_STATES) return giveUp(budget)
    switch (fn) {
      case 0x0000: o = d.length; continue // EOF
      case 0x001e: stack.push({ ...st }); break // SAVEDC
      case 0x0127: { const n = i16(0); for (let k = 0; k < (n < 0 ? -n : 1) && stack.length; k++) st = stack.pop()!; break } // RESTOREDC
      case 0x020b: st.orgY = i16(0); st.orgX = i16(2); break // SETWINDOWORG
      case 0x020c: st.extY = i16(0); st.extX = i16(2); if (!first && st.extX && st.extY) first = { orgX: st.orgX, orgY: st.orgY, extX: st.extX, extY: st.extY }; break // SETWINDOWEXT
      case 0x0209: st.textColor = color(0); break // SETTEXTCOLOR
      case 0x0201: st.bkColor = color(0); break // SETBKCOLOR
      case 0x0102: st.bkOpaque = u16(0) === 2; break // SETBKMODE
      case 0x012e: st.textAlign = u16(0); break // SETTEXTALIGN
      case 0x0106: st.polyFill = u16(0); break // SETPOLYFILLMODE
      case 0x02fa: put({ kind: "pen", v: { style: u16(0), width: i16(2), color: color(6) } }); break // CREATEPENINDIRECT
      // CREATEBRUSHINDIRECT. 해칭 붓(style 2)은 8화소마다 한 줄, 십자(HatchStyle 4·5)는 두 줄이다
      case 0x02fc: put({ kind: "brush", v: { style: u16(0), color: color(2), shade: u16(6) >= 4 ? 15 / 64 : 1 / 8 } }); break
      case 0x02fb: { // CREATEFONTINDIRECT
        const faceBytes = d.subarray(p + 18, Math.min(end, p + 50))
        const z = faceBytes.indexOf(0)
        put({ kind: "font", v: { height: i16(0), escapement: i16(4), weight: i16(8), italic: !!d[p + 10], underline: !!d[p + 11], strike: !!d[p + 12], charset: d[p + 13] ?? 0, face: decodeText(faceBytes.subarray(0, z < 0 ? faceBytes.length : z), d[p + 13] ?? 0) } })
        break
      }
      case 0x0142: { // DIBCREATEPATTERNBRUSH: 색 표가 팔레트 번호(ColorUsage 1)면 칠하지 않는다
        const brush = patternBrush(u16(2) === 1 ? new Uint8Array() : d.subarray(p + 4, end), budget.pixels)
        if (budget.pixels.over) return giveUp(budget)
        put({ kind: "brush", v: brush })
        break
      }
      case 0x01f9: put({ kind: "brush", v: { style: 1, color: "#ffffff" } }); break // CREATEPATTERNBRUSH(코퍼스에 없다)는 칠하지 않는다(앞 붓 색으로 칠하면 밑그림을 덮는다)
      case 0x0104: st.rop2 = u16(0); break // SETROP2
      case 0x00f7: case 0x06ff: put({ kind: "other" }); break // 팔레트·영역 — 자리만
      case 0x012d: { const ob = objs[u16(0)]; if (ob?.kind === "pen") st.pen = ob.v; else if (ob?.kind === "brush") st.brush = ob.v; else if (ob?.kind === "font") st.font = ob.v; break } // SELECTOBJECT
      case 0x01f0: { const k = u16(0); if (k < objs.length) objs[k] = undefined; break } // DELETEOBJECT
      case 0x0214: curY = i16(0); curX = i16(2); break // MOVETO
      case 0x0213: { const y = i16(0), x = i16(2); emit(`<line x1="${num(mx(curX))}" y1="${num(my(curY))}" x2="${num(mx(x))}" y2="${num(my(y))}"${strokeAttr()}/>`); curX = x; curY = y; drawn++; break } // LINETO
      case 0x0325: { const n = u16(0); if (p + 2 + n * 4 <= end) { emit(`<polyline points="${pts(p + 2, n)}" fill="none"${strokeAttr()}/>`); drawn++ } break } // POLYLINE
      case 0x0324: { const n = u16(0); if (p + 2 + n * 4 <= end) { emit(`<polygon points="${pts(p + 2, n)}"${fillAttr()}${strokeAttr()}/>`); drawn++ } break } // POLYGON
      case 0x0538: { // POLYPOLYGON
        const n = u16(0), counts = Array.from({ length: n }, (_, k) => u16(2 + k * 2))
        let at = p + 2 + n * 2
        const parts: string[] = []
        for (const c of counts) { if (at + c * 4 > end) break; parts.push(`M${pts(at, c).replace(/ /g, " L")}Z`); at += c * 4 }
        if (parts.length) { emit(`<path d="${parts.join(" ")}"${fillAttr()}${strokeAttr()}/>`); drawn++ }
        break
      }
      case 0x041b: case 0x0418: case 0x061c: { // RECTANGLE·ELLIPSE·ROUNDRECT
        const off = fn === 0x061c ? 4 : 0
        const b = i16(off), r = i16(off + 2), t = i16(off + 4), l = i16(off + 6)
        const x0 = Math.min(mx(l), mx(r)), y0 = Math.min(my(t), my(b)), w = Math.abs(mx(r) - mx(l)), h = Math.abs(my(b) - my(t))
        if (fn === 0x0418) emit(`<ellipse cx="${num(x0 + w / 2)}" cy="${num(y0 + h / 2)}" rx="${num(w / 2)}" ry="${num(h / 2)}"${fillAttr()}${strokeAttr()}/>`)
        else emit(`<rect x="${num(x0)}" y="${num(y0)}" width="${num(w)}" height="${num(h)}"${fn === 0x061c ? ` rx="${num(Math.abs(i16(2) * sc()) / 2)}" ry="${num(Math.abs(i16(0) * sc()) / 2)}"` : ""}${fillAttr()}${strokeAttr()}/>`)
        drawn++
        break
      }
      case 0x0817: case 0x081a: case 0x0830: { // ARC·PIE·CHORD: 상자에 맞는 타원에서 시작 반지름부터 끝 반지름까지 반시계
        const x0 = mx(i16(14)), y0 = my(i16(12)), x1 = mx(i16(10)), y1 = my(i16(8))
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2
        if (!rx || !ry) break
        const from = Math.atan2((my(i16(4)) - cy) / ry, (mx(i16(6)) - cx) / rx), to = Math.atan2((my(i16(0)) - cy) / ry, (mx(i16(2)) - cx) / rx)
        const sweep = (from - to + 4 * Math.PI) % (2 * Math.PI)
        const fill = fn === 0x0817 ? ` fill="none"` : fillAttr()
        const at = (a: number): string => `${num(cx + rx * Math.cos(a))},${num(cy + ry * Math.sin(a))}`
        // 시작과 끝이 같으면 타원 전체
        if (sweep < 1e-6) emit(`<ellipse cx="${num(cx)}" cy="${num(cy)}" rx="${num(rx)}" ry="${num(ry)}"${fill}${strokeAttr()}/>`)
        else emit(`<path d="M${at(from)} A${num(rx)},${num(ry)} 0 ${sweep > Math.PI ? 1 : 0} 0 ${at(to)}${fn === 0x081a ? ` L${num(cx)},${num(cy)} Z` : fn === 0x0830 ? " Z" : ""}"${fill}${strokeAttr()}/>`)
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
            if (opts & 0x2 && sp + 8 <= end) { const l = v.getInt16(sp, true), t = v.getInt16(sp + 2, true), r = v.getInt16(sp + 4, true), b = v.getInt16(sp + 6, true); emit(`<rect x="${num(Math.min(mx(l), mx(r)))}" y="${num(Math.min(my(t), my(b)))}" width="${num(Math.abs(mx(r) - mx(l)))}" height="${num(Math.abs(my(b) - my(t)))}" fill="${st.bkColor}"/>`) }
            sp += 8
          }
          bytes = d.subarray(sp, Math.min(end, sp + n))
          let at = sp + n + (n % 2)
          for (let k = 0; k < n && at + 2 <= end; k++, at += 2) dx.push(v.getInt16(at, true))
        }
        // TA_UPDATECP(명세 TextAlignmentMode): 현재 자리에 쓰고 쓴 폭만큼 현재 자리를 옮긴다
        if (st.textAlign & 1) { x = curX; y = curY; for (const w of dx) curX += w }
        const f = st.font, wide = isDoubleByte(f.charset)
        // 두 바이트 글자의 바이트를 레코드 둘에 하나씩 적은 글(Office 도표의 세로 축 이름)은 합쳐 앞 바이트 자리에 쓴다(코리아 보도자료 156775902
        // 한컴 PDF 1쪽 도표의 "경기"·"충남": 바이트마다 풀어 모두 "�" 였다)
        if (wide && bytes.length === 1 && lead) { bytes = Uint8Array.of(lead.byte, bytes[0]); x = lead.x; y = lead.y; dx = []; lead = undefined }
        else if (wide && bytes.length === 1 && bytes[0] > 0x80) { lead = { byte: bytes[0], x, y }; break }
        else lead = undefined
        let text = decodeText(bytes, f.charset)
        if (!text.trim()) break
        const vs = Math.abs(H() / (st.extY || H())), size = Math.abs(f.height || 12) * (f.height > 0 ? 0.85 : 1) * vs
        const ha = st.textAlign & 6, va = st.textAlign & 24
        // "@" 글꼴은 세로쓰기다: 기준점이 첫 글자 위·세로 기준선이고(코리아 보도자료 156775902 한컴 PDF 4쪽 도표 이름: 글자 크기의 0.81 아래·0.2 왼쪽)
        // 글자를 세워 아래로 쌓는다
        const vertical = f.face.startsWith("@")
        const bx = mx(x) - (!vertical || va === 8 ? 0 : va === 24 ? size * 0.2 : size), by = my(y) + (vertical ? size * 0.81 : va === 24 ? 0 : va === 8 ? -size * 0.12 : size * 0.88)
        // 글자마다 간격(dx)이 있으면 글자 x 를 하나씩 적는다(바이트 간격이라 2바이트 글자는 두 칸을 더한다). 제어 글자는 자리만 차지하고, 폭 0 인 "?" 는
        // 이 문자 집합에 없는 폭 없는 글자를 바꿔 적은 것이라 그리지 않는다(rhwp 156793334 한컴 PDF 4쪽 도표의 "소멸일자리" 뒤)
        let xs = num(bx), ys = num(by)
        if (vertical || dx.length) {
          const xl: string[] = [], yl: string[] = [], kept: string[] = []
          let cx = x, down = 0, bi = 0
          for (const ch of text) {
            let w = 0
            for (let k = wide && ch > "\x7f" ? 2 : 1; k > 0; k--) w += dx[bi++] ?? 0
            if (ch.replace(CONTROL, "") && (ch !== "?" || w || !dx.length)) { xl.push(num(vertical ? bx : mx(cx))); yl.push(num(by + down)); kept.push(ch) }
            if (vertical) down += dx.length ? w * vs : size; else cx += w
          }
          text = kept.join("")
          if (!text) break
          if (vertical || (ha === 0 && !isRightToLeft(f.charset))) xs = xl.join(" ")
          if (vertical) ys = yl.join(" ")
        }
        const anchor = ha === 6 ? ` text-anchor="middle"` : ha === 2 ? ` text-anchor="end"` : ""
        const rot = f.escapement && !vertical ? ` transform="rotate(${num(-f.escapement / 10)} ${num(mx(x))} ${num(by)})"` : ""
        const deco = [f.underline ? "underline" : "", f.strike ? "line-through" : ""].filter(Boolean).join(" ")
        emit(`<text x="${xs}" y="${ys}" font-size="${num(size)}" font-family="${esc(f.face ? `'${f.face.replace(/^@/, "")}',` : "")}sans-serif" fill="${st.textColor}"${f.weight >= 600 ? ` font-weight="bold"` : ""}${f.italic ? ` font-style="italic"` : ""}${deco ? ` text-decoration="${deco}"` : ""}${anchor}${rot} xml:space="preserve">${esc(text)}</text>`)
        drawn++
        break
      }
      case 0x061d: patBlt(u32(0), i16(4), i16(6), i16(8), i16(10)); break // PATBLT
      case 0x0940: case 0x0f43: case 0x0b41: { // DIBBITBLT·STRETCHDIB·DIBSTRETCHBLT — 대상 사각형에 비트맵
        // 비트맵이 없는 꼴은 크기가 함수 번호 윗바이트 + 3 이고 대상 높이·폭·위·왼쪽이 맨 뒤다
        if (size === (fn >> 8) + 3) { const last = fn === 0x0b41 ? 14 : 10; patBlt(u32(0), i16(last), i16(last + 2), i16(last + 4), i16(last + 6)); break }
        const at = fn === 0x0f43 ? 22 : fn === 0x0b41 ? 20 : 16
        const [hOff, wOff, yOff, xOff] = fn === 0x0f43 ? [14, 16, 18, 20] : fn === 0x0b41 ? [12, 14, 16, 18] : [8, 10, 12, 14]
        if (p + at >= end) break
        const png = dibPng(d.subarray(p + at, end), u32(0), budget.pixels)
        if (!png) { if (budget.pixels.over) return giveUp(budget); break }
        const x0 = mx(i16(xOff)), y0 = my(i16(yOff)), x1 = mx(i16(xOff) + i16(wOff)), y1 = my(i16(yOff) + i16(hOff))
        emit(`<image x="${num(Math.min(x0, x1))}" y="${num(Math.min(y0, y1))}" width="${num(Math.abs(x1 - x0))}" height="${num(Math.abs(y1 - y0))}" preserveAspectRatio="none" href="data:image/png;base64,${Buffer.from(png).toString("base64")}"/>`)
        drawn++
        break
      }
    }
    o = end
  }
  if (budget.chars < 0) return giveUp(budget)
  if (!drawn || !first) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(W())} ${num(H())}" preserveAspectRatio="none">${out.join("")}</svg>`
}
