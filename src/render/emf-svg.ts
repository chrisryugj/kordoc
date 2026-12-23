/**
 * EMF → SVG 글. Office 가 한글에 붙여 넣은 도표·도형은 WMF 인데, 겉 레코드는 줄인 판이고 주석에 원본 EMF 가 들어 있다. 한글은 그 EMF 로 그린다
 * (rhwp wmf_fill_shapes 한컴 PDF 2·3쪽: 겉 WMF 만으로는 아이콘과 회색 격자 상자가 없었다). 따로 든 EMF 도 같은 길이다.
 * Microsoft [MS-EMF] 공개 명세의 레코드(종류 4바이트 + 크기 4바이트 + 인자)를 차례로 읽어 세계 변환·매핑 모드·펜·붓·글꼴·경로·자르기를 따라 그린다.
 * 좌표는 기준 장치 화소로 옮기고 머리의 frame(그림 전체 상자)을 viewBox 로 삼아, 그림 상자에 맞게 늘인다(preserveAspectRatio none).
 * EMF+ 와 함께 적힌(dual) 그림은 EMF 레코드로 그리되, EMF 레코드가 줄여 적는 비트맵과 아이콘만 EMF+ 원본으로 바꾼다(emf-plus). EMF+ 만 든 그림은 그리지 않는다.
 * 그리지 못하는 것: 글리프 번호로만 적힌 글과 묶음 글(POLYTEXTOUT), 팔레트 번호 비트맵, 가림 비트맵(MASKBLT·PLGBLT), 색 번짐 칠(EXTFLOODFILL), 영역 테두리·뒤집기(FRAMERGN·
 * INVERTRGN), 선 둘레로 바꾼 경로(WIDENPATH), 오른쪽에서 왼쪽으로 뒤집은 배치(SETLAYOUT). 이런 것이 있으면 WMF 에 든 EMF 는 겉 WMF 로, 따로 든 EMF 는 그 부분만 빼고 그리며
 * 경고한다. 바닥 색을 뒤집는 비트맵 연산은 그리지 않고, 선·면은 합성 방식(ROP2)이 달라도 바닥 색과 섞지 않고 펜·붓 색으로 덮으며, 해칭 펜은 단색으로 긋는다.
 */

import { isSymbolFont, symbolText } from "../docx/symbol-font.js"
import { embeddedEmf, isEmf } from "../image/emf.js"
import { bmpToRgba, spendPixels } from "../image/transcode.js"
import { mapPuaText } from "../shared/pua.js"
import { blackShare, bounds, boxPath, clear, clearByRop, EmfCanvas, meet, num, pieces, pngUri, xy, type Box, type Clip, type ClipShape, type Pixels, type Point, type Unit } from "./emf-canvas.js"
import { EMF_PLUS, plusOriginals, type Original } from "./emf-plus.js"
import { hwpFaceToCssStack } from "./head-styles.js"
import { mulAffine, type Affine } from "./shape-geometry.js"
import { colorOf, CONTROL, decodeText, esc, isDoubleByte, MAX_SAVED_STATES, newWmfBudget, type WmfBudget } from "./wmf-svg.js"

/** 개체 번호 상한. 머리가 개체 수를 2바이트로 적는다 */
const MAX_OBJECTS = 0x10000
/** 글 레코드 하나의 글자 수 상한(ExtTextOut 이 받는 최대) */
const MAX_TEXT = 8192
/** 겹쳐 쌓는 자르기 도형 수 상한(SETMETARGN 이 바탕에 넘긴 것까지). 넘은 도형은 자르지 않는다 */
const MAX_CLIP_SHAPES = 64
/** 글자 상자의 기준선 위(한글 글꼴·그 밖)·아래(글자 크기 비율). 위는 rhwp teacher-eval-survey 한컴 PDF 10~15쪽 도표 글 836자에서 돋움·제목체 0.83~0.85, Arial 0.91~0.92 */
const HANGUL_ASCENT = 0.84, LATIN_ASCENT = 0.91, DESCENT = 0.12
/** 굵기가 적힌 펜의 가장 가는 선(화소). 한컴 PDF 의 선 굵기는 600dpi 한 점의 배수다(벡터로 저장된 PDF 의 도표 66가지 굵기) */
const HAIRLINE = 0.16

interface Pen { color: string; width: number; /** 굵기가 논리 단위(아니면 장치 1화소) */ geometric: boolean; style: number; dashes: number[] }
/** DIB 무늬. 화소로 풀어 들고 있으면 6000 × 6000 붓 5개가 860MB 를 써서, BMP 로 두고 쓸 때 푼다. mono 는 글자색·배경색으로 칠하는 단색 무늬(CREATEMONOBRUSH) */
interface Tile { bmp: Uint8Array; mono: boolean; /** 흑백뿐인 무늬의 검정 비율(다른 색이 있으면 null) */ black?: number | null; /** 색마다 만든 무늬 한 칸(풀지 못했으면 null) */ units: Map<string, Unit | null> }
interface Brush { color: string; hatch?: number; tile?: Tile }
interface Font { em: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; charset: number; face: string; /** 0.1도, 반시계 */ turn: number }
interface State {
  pen: Pen | null; brush: Brush | null; font: Font
  color: string; bk: string; bkOpaque: boolean; align: number; winding: boolean; rop2: number; miter: number; clockwise: boolean
  mode: number; winOrg: Point; winExt: Point; viewOrg: Point; viewExt: Point; world: Affine
  /** 매핑 모드 배율, 논리 좌표 → 그림 좌표 */
  scale: Point; m: Affine
  /** 현재 자리(논리)와 붓 기준점(장치 화소) */
  x: number; y: number; tileOrg: Point
  clip: Clip; meta: Clip
}

const solidPen = (color: string): Pen => ({ color, width: 0, geometric: false, style: 0, dashes: [] })
/** 미리 있는 개체(0x80000000 + 번호): 붓 0~5, 펜 6~8. 글꼴·팔레트는 고르지 않은 것으로 둔다 */
const STOCK: ReadonlyArray<Partial<State>> = [
  ...["#ffffff", "#c0c0c0", "#808080", "#404040", "#000000"].map(color => ({ brush: { color } })), { brush: null },
  { pen: solidPen("#ffffff") }, { pen: solidPen("#000000") }, { pen: null },
]
/** 고정 배율 매핑 모드의 논리 단위 하나(mm): LOMETRIC·HIMETRIC·LOENGLISH·HIENGLISH·TWIPS */
const UNIT_MM: Record<number, number> = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 }
/** 해칭 여섯 가지(가로·세로·내리 빗금·올리 빗금·격자·빗금 격자)의 8 × 8 선 */
const HATCH = ["M0,4H8", "M4,0V8", "M-1,-1L9,9M-1,7L1,9M7,-1L9,1", "M-1,9L9,-1M-1,1L1,-1M7,9L9,7", "M0,4H8M4,0V8", "M-1,-1L9,9M-1,7L1,9M7,-1L9,1M-1,9L9,-1M-1,1L1,-1M7,9L9,7"]
/** 세로쓰기("@") 글꼴에서 세워 쓰는 전각 글자 */
const UPRIGHT = /^[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/
/** 앞 글자에 붙는 글자(빈칸·결합 부호·자모 중성·종성·이음표) */
const JOINS = /^[\s\p{M}\u1160-\u11ff\u200d]/u
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
/** 보이는 글자로. 기호 글꼴(문자 집합 2, 기본 1)은 글자 코드 0x21~0xFF 자리에 기호를 둔다: U+006D 와 U+F06D 가 같은 글리프라 Symbol 로 적은 "m" 은 μ 다 */
const shown = (s: string, f: Font): string => {
  const symbol = isSymbolFont(f.face), coded = (f.charset === 1 || f.charset === 2) && (symbol || /^wingdings$/i.test(f.face)), t = s.replace(CONTROL, "").replace(/\uf020/g, " ")
  return (symbol ? symbolText : mapPuaText)(coded ? t.replace(/[\x21-\xff]/g, c => String.fromCharCode(0xf000 + c.charCodeAt(0))) : t)
}

/**
 * 따로 든 EMF 나 WMF 안에 든 EMF → SVG 글. EMF 가 없거나 그리지 못하면 null(WMF 는 겉 레코드로 그린다). 상한은 문서의 WMF 상한과 따로 쓴다: EMF 가 상한을 넘어도 겉 WMF 와
 * 뒤 WMF 는 그려야 한다. 코퍼스 문서의 EMF 는 많아야 1,011만 자(코리아 보도자료 156775838)·1억 697만 화소(rhwp 156793334)다
 */
export function metafileEmfSvg(d: Uint8Array, budget: WmfBudget = newWmfBudget()): string | null {
  const own = budget.emf ??= newWmfBudget(budget.warnings)
  if (isEmf(d)) return emfToSvg(d, own)
  const inner = embeddedEmf(d)
  return inner && emfToSvg(inner, own, true)
}

/** EMF → SVG 글. EMF 가 아니거나 그릴 것이 없거나 손상되거나 상한(budget)을 넘으면 null. inWmf 는 WMF 에 든 것(못 그리면 겉 레코드가 있다) */
export function emfToSvg(d: Uint8Array, budget: WmfBudget = newWmfBudget(), inWmf = false): string | null {
  if (!isEmf(d) || d.length < 88) return null // 머리의 고정 부분
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
  // frame 은 0.01mm, 기준 장치는 화소 수와 mm 로 적힌다. 한컴은 frame 의 왼쪽·위와 폭·높이를 화소로 바꿔 소수점을 버린 범위를 그림 상자에 맞춘다
  // (코리아 보도자료 156775902 한컴 PDF 가 실은 도표 16개의 화소 수: 996.992 × 415.015 는 996 × 415. 벡터로 저장된 PDF 의 클립 상자도 같다)
  const [fl, ft, fr, fb, , , , , , , , , cx, cy, mmX, mmY] = Array.from({ length: 16 }, (_, k) => v.getInt32(24 + k * 4, true))
  const px = cx / mmX, py = cy / mmY, w = (fr - fl) * cx / (mmX * 100), h = (fb - ft) * cy / (mmY * 100)
  const left = Math.trunc(fl * cx / (mmX * 100)), top = Math.trunc(ft * cy / (mmY * 100)), width = Math.trunc(w) || w, height = Math.trunc(h) || h
  if (!(width > 0 && height > 0 && width < 1e8 && height < 1e8)) return null

  const cv = new EmfCanvas(width, height, budget)
  const whole: Clip = { box: cv.frame, shapes: [] }
  let st: State = {
    pen: solidPen("#000000"), brush: { color: "#ffffff" }, font: { em: 12, bold: false, italic: false, underline: false, strike: false, charset: 1, face: "", turn: 0 },
    color: "#000000", bk: "#ffffff", bkOpaque: true, align: 0, winding: false, rop2: 13, miter: 10, clockwise: false,
    mode: 1, winOrg: [0, 0], winExt: [1, 1], viewOrg: [0, 0], viewExt: [1, 1], world: [1, 0, 0, 1, 0, 0],
    scale: [1, 1], m: [1, 0, 0, 1, -left, -top], x: 0, y: 0, tileOrg: [0, 0], clip: whole, meta: whole,
  }
  const stack: State[] = []
  const objects = new Map<number, Partial<State>>()
  /** 적고 있는 경로, 마지막 도형이 열려 있는가(CLOSEFIGURE 가 닫는다), 그 도형을 현재 자리에서 이어 그리는가, 이어 그리는 도형의 시작점(논리), 다 적은 경로 */
  let path: ReturnType<typeof pieces> | undefined, open = false, figure = false, first: Point = [0, 0], ready = ""
  /** 바닥을 색으로 뒤집어 둔 상자(PATINVERT). 같은 뒤집기가 한 번 더 오면 끝난다 */
  let veil: { color: string; key: string } | undefined
  /** 그리지 못하고 넘긴 것이 있다 */
  let missing = false
  /** 화소 상한을 넘은 비트맵이 있다 */
  let spent = false
  /** 따로 든 EMF 에서 빠진 것을 문서마다 한 번 알린다(WMF 에 든 것은 겉 WMF 로 그린다) */
  const warn = (note: string): void => { if (!inWmf && !budget.warnings?.includes(note)) budget.warnings?.push(note) }
  /** 상한을 넘었다 */
  const giveUp = (): null => { budget.over = true; warn("EMF 그림을 그리는 양이 문서 상한을 넘어, 넘은 EMF 그림은 빼고 그렸습니다"); return null }

  const setTransform = (): void => {
    const unit = UNIT_MM[st.mode]
    let [sx, sy] = unit ? [unit * px, -unit * py] : st.mode === 7 || st.mode === 8 ? [st.viewExt[0] / (st.winExt[0] || 1), st.viewExt[1] / (st.winExt[1] || 1)] : [1, 1]
    if (st.mode === 7) { const k = Math.min(Math.abs(sx), Math.abs(sy)); sx = Math.sign(sx) * k; sy = Math.sign(sy) * k }
    st.scale = [sx, sy]
    st.m = mulAffine([sx, 0, 0, sy, st.viewOrg[0] - st.winOrg[0] * sx - left, st.viewOrg[1] - st.winOrg[1] * sy - top], st.world)
  }
  const map = (x: number, y: number): Point => { const m = st.m; return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] }
  const at = (x: number, y: number): string => { const m = st.m; return xy(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]) }
  /** 논리 좌표 상자 */
  const quad = ([l, t, r, b]: Box): string => `M${at(l, t)} ${at(r, t)} ${at(r, b)} ${at(l, b)}Z`

  // ─── 자르기 ───

  const put = (t: string): void => { if (!replaced()) cv.put(t, clipNow()) }
  const clipNow = (): Clip => (st.meta === whole ? st.clip : { box: meet(st.meta.box, st.clip.box), shapes: [...st.meta.shapes, ...st.clip.shapes] })
  /** 지금 자르기를 그림 좌표 도형 d 와 합친다: 1 교집합, 2 합집합, 3 대칭차, 4 빼기, 5 바꾸기. evenOdd 는 경로의 채움 규칙(사각형들로 된 영역이면 없다), 상자 하나면 box 도 준다 */
  const clipWith = (mode: number, d: string, evenOdd?: boolean, box?: Box): void => {
    budget.chars -= d.length
    // clipPath 하나로 적지 못하는 경로: 합집합(librsvg 는 그 안의 경로들을 한 규칙으로 채운다), 감은 수로 채우는 경로의 대칭차·빼기(스스로 겹친 곳이 evenodd 에서는 밖이다)
    const cur = st.clip, inexact = evenOdd !== undefined && (mode === 2 || !evenOdd)
    /** 상자 b 와 도형 shapes 에 도형 s 를 더한 자르기 */
    const cut = (b: Box, shapes: readonly ClipShape[], s: ClipShape = { d, evenOdd: !!evenOdd }): Clip => {
      if (st.meta.shapes.length + shapes.length < MAX_CLIP_SHAPES) return { box: b, shapes: [...shapes, s] }
      lost()
      return { box: b, shapes }
    }
    // 자르기가 없을 때의 교집합과 남는 곳이 없던 자르기에 합치기도 바꾸기다
    if (mode === 5 || (mode === 1 && cur === whole) || ((mode === 2 || mode === 3) && !cv.room(cur))) st.clip = box ? { box, shapes: [] } : cut(cv.frame, [])
    else if (mode === 1) st.clip = box ? { box: meet(cur.box, box), shapes: cur.shapes } : cut(cur.box, cur.shapes)
    else if (mode === 3 || mode === 4 || (mode === 2 && cur !== whole)) {
      if (inexact || (mode !== 4 && cur.shapes.length)) lost() // 도형 자르기는 그 상자로만 합친다
      st.clip = mode === 4 ? cut(cur.box, cur.shapes, { d: boxPath(cv.frame) + d, evenOdd: true }) : cut(cv.frame, [], { d: boxPath(cur.box) + d, evenOdd: mode === 3 })
    }
  }
  /** 논리 좌표 상자로 자르기(변환이 돌리지 않으면 상자로) */
  const clipBox = (mode: number, b: Box): void => {
    const [x0, y0] = map(b[0], b[1]), [x1, y1] = map(b[2], b[3]), level = Math.abs(st.m[1]) < 1e-6 && Math.abs(st.m[2]) < 1e-6
    clipWith(mode, quad(b), undefined, level ? [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] : undefined)
  }

  // ─── EMF+ 원본 ───

  const plus = plusOriginals(d, budget)
  /** EMF+ 레코드가 함께 있는가, 지금 레코드들이 원본으로 바꾼 그림의 대체 레코드인가, 아직 그리지 않은 원본 */
  let dual = false, muted = false, original: Original | null = null
  /**
   * 그리기 앞에 부른다. true 면 대체 레코드라 건너뛴다. 원본은 대체 레코드의 첫 출력이나 첫 SETMETARGN(아이콘 재생의 시작) 때의 자르기로 그린다. 아이콘
   * 안쪽의 자르기는 GDI+ 가 아이콘 좌표의 상자를 장치 화소 상자와 겹쳐 적은 엉뚱한 값이다(코리아 보도자료 156627451 한컴 PDF 3쪽 로봇 팔)
   */
  const replaced = (): boolean => {
    const p = original, before = budget.chars
    original = null
    if (p) cv.picture(p.pic.body, p.view, mulAffine([1, 0, 0, 1, -left, -top], p.m), clipNow())
    if (p && budget.chars < before) { budget.chars += p.pic.free; p.pic.free = 0 }
    return muted
  }
  /** 그릴 것이 없다: 대체 레코드거나 자르고 남는 곳이 없다. 싣지 않는 무늬·비트맵은 글자 상한에 안 잡혀 풀기 전에 본다 */
  const hidden = (): boolean => replaced() || !cv.room(clipNow())
  /** 명세대로 옮기지 못한 자르기와 그리지 못하는 레코드. 원본으로 바꾼 그림의 대체 레코드면 빠지는 것이 없다 */
  const lost = (): void => { if (!muted) missing = true }
  const skip = (): void => { replaced(); lost() }

  // ─── 펜·붓 ───

  /** BMP → 불투명한 화소. 투명도 칸은 뜻이 없는 값이다(ALPHABLEND 만 따로 읽는다) */
  const decode = (bmp: Uint8Array | null): Pixels | null => {
    budget.pixels.over = false
    const px = bmp && bmpToRgba(bmp, budget.pixels)
    if (budget.pixels.over) spent = true
    else if (!px) missing = true
    if (px) for (let i = 3; i < px.data.length; i += 4) px.data[i] = 255
    return px
  }
  const tileUnit = (t: Tile): Unit | null => {
    const key = t.mono ? st.color + st.bk : ""
    let unit = t.units.get(key)
    if (unit === undefined) {
      const px = decode(t.bmp), [ink, paper] = [st.color, st.bk].map(c => parseInt(c.slice(1), 16))
      // 붓을 다시 만들거나 글자색만 바꿔도 새로 푼다: 127 × 127 무늬 1만 2천 개가 27초, 1 × 1 무늬 100만 개가 25초였다. PNG 로 적는 몫으로 화소의 열여섯 배와 4,096화소를 더 센다
      if (px && !spendPixels(budget.pixels, px.data.length * 4 + 4096)) spent = true
      if (px && t.mono) for (let i = 0, q = px.data; i < q.length; i += 4) { const c = q[i] ? paper : ink; q[i] = c >> 16; q[i + 1] = c >> 8; q[i + 2] = c }
      unit = px && cv.unit(px.width, px.height, `<image width="${px.width}" height="${px.height}" href="${pngUri(px)}"/>`)
      t.units.set(key, unit)
    }
    return unit
  }
  /** 흑백뿐인 무늬의 검정 비율 */
  const blackOf = (t: Tile | undefined): number | null => {
    if (!t) return null
    if (t.black === undefined) { const px = decode(t.bmp); t.black = px && blackShare(px) }
    return t.black
  }
  /** 도형 path(그림 좌표)를 채우는 붓의 칠. 풀지 못한 무늬는 "" */
  const brushPaint = (b: Brush, path: string): string => {
    const hatch = b.hatch ?? 6 // 6 이상은 모양이 아니라 색 고르기다: 붓 색, 글자색(8·9), 배경색(10·11)
    if (!b.tile && hatch > 5) return hatch < 8 ? b.color : hatch < 10 ? st.color : st.bk
    const unit = b.tile ? tileUnit(b.tile) : cv.unit(8, 8, `${st.bkOpaque ? `<rect width="8" height="8" fill="${st.bk}"/>` : ""}<path d="${HATCH[hatch]}" stroke="${b.color}"/>`)
    return unit ? cv.pattern(unit, st.tileOrg[0] - left, st.tileOrg[1] - top, meet(bounds(path), clipNow().box)) : ""
  }
  /**
   * 흑백 무늬와 바닥의 AND: 검정 화소 자리만 남기고 바꾼다. GDI+ 는 반투명 칠을 "색으로 뒤집기 → 무늬 AND → 다시 뒤집기" 로 적는다. 결과는 무늬의
   * 검정 자리만 그 색이라, 검정 비율만큼 불투명한 칠로 그린다(코퍼스 20개, 무늬는 8 × 8 에 검정 13~63개)
   */
  const veilPaint = (black: number): string => ` fill="${veil?.color ?? "#000000"}" fill-opacity="${num(black)}"`
  /** 바닥을 바꾸지 않는 색: 바닥과 AND(9) 하는 흰색, XOR(7)·OR(15) 하는 검정 */
  const idle = (c: string): boolean => (st.rop2 === 9 ? c === "#ffffff" : (st.rop2 === 7 || st.rop2 === 15) && c === "#000000")
  const fillPaint = (path: string): string => {
    const b = st.brush
    if (!b) return ""
    const black = st.rop2 === 9 ? blackOf(b.tile) : null, c = black !== null ? "" : st.rop2 === 1 ? "#000000" : st.rop2 === 16 ? "#ffffff" : brushPaint(b, path)
    return black === null && (!c || idle(c)) ? "" : `${c ? ` fill="${c}"` : veilPaint(black!)}${st.winding ? "" : ` fill-rule="evenodd"`}`
  }
  const penScale = (p: Pen): number => (p.geometric ? Math.sqrt(Math.abs(st.m[0] * st.m[3] - st.m[1] * st.m[2])) : 1)
  const strokePaint = (): string => {
    const p = st.pen
    if (!p || idle(p.color)) return ""
    const k = penScale(p), w = Math.max(p.width * k, p.geometric && p.width ? HAIRLINE : 1), kind = p.style & 15
    const cap = p.style & 0xf00, join = p.style & 0xf000
    const dashes = kind === 7 ? p.dashes.map(n => n * k) : kind === 1 ? [w * 4, w * 2] : kind === 2 ? [w, w] : kind === 3 ? [w * 4, w, w, w] : kind === 4 ? [w * 4, w, w, w, w, w] : []
    return ` stroke="${st.rop2 === 1 ? "#000000" : st.rop2 === 16 ? "#ffffff" : p.color}" stroke-width="${num(w)}"${cap === 0 ? ` stroke-linecap="round"` : cap === 0x100 ? ` stroke-linecap="square"` : ""}` +
      `${join === 0 ? ` stroke-linejoin="round"` : join === 0x1000 ? ` stroke-linejoin="bevel"` : ` stroke-miterlimit="${num(st.miter)}"`}${dashes.length ? ` stroke-dasharray="${dashes.map(num).join(",")}"` : ""}`
  }
  const paint = (path: string, fill: boolean, stroke: boolean): void => {
    if (!path || st.rop2 === 11 || hidden()) return // 11 은 R2_NOP
    // GDI+ 는 굵은 선·점선·화살촉을 채운 도형으로 적고 같은 색 1화소 둘레선을 덧댄다. 선의 굵기는 채운 도형 그대로다
    const p = st.pen, b = st.brush, doubled = dual && fill && p && b && !b.tile && b.hatch === undefined && b.color === p.color && p.width * penScale(p) <= 1
    const f = fill ? fillPaint(path) : "", s = stroke && !doubled ? strokePaint() : ""
    if (f || s) put(`<path d="${path}"${f || ` fill="none"`}${s}/>`)
  }
  /** 닫힌 도형·따로 선 꺾은선: 경로를 적는 중이면 보태고, 아니면 그린다 */
  const shape = (s: string, fill: boolean): void => {
    if (!path) paint(s, fill, true)
    else if (s) { path.add(s); figure = false; open = !fill }
  }
  /** 현재 자리에서 이어 그린다(LINETO 와 …TO). (x, y) 가 새 현재 자리 */
  const extend = (s: string, x: number, y: number): void => {
    const from = `M${at(st.x, st.y)}`
    if (!path) paint(from + s, false, true)
    else { if (!figure) { path.add(from); first = [st.x, st.y] } path.add(s); open = figure = true }
    st.x = x; st.y = y
  }
  /** 상자에 맞는 타원 위의 호를 각 a 에서 sweep(라디안, + 는 시계 방향)만큼: 사분원마다 베지에 하나 */
  const arc = (x: number, y: number, rx: number, ry: number, a: number, sweep: number): string => {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), step = sweep / n, k = 4 / 3 * Math.tan(step / 4)
    let s = ""
    for (let i = 0; i < n; i++, a += step) {
      const c0 = Math.cos(a), s0 = Math.sin(a), c1 = Math.cos(a + step), s1 = Math.sin(a + step)
      s += `C${at(x + rx * (c0 - k * s0), y + ry * (s0 + k * c0))} ${at(x + rx * (c1 + k * s1), y + ry * (s1 - k * c1))} ${at(x + rx * c1, y + ry * s1)}`
    }
    return s
  }

  // ─── 글 ───

  const families = new Map<string, string>()
  const family = (face: string): string => {
    let s = families.get(face)
    if (s === undefined) families.set(face, s = esc(hwpFaceToCssStack(face.replace(/^@/, "")) || "sans-serif"))
    return s
  }
  /** 글 하나를 (x0, y0) 에. dx 는 UTF-16 단위마다 다음 자리까지의 거리(논리 단위), 없으면 글꼴 폭대로 */
  const write = (s: string, x0: number, y0: number, dx: number[] | null, advanced: boolean): void => {
    const f = st.font, vertical = f.face.startsWith("@")
    if (st.align & 1) { x0 = st.x; y0 = st.y }
    const total = dx ? dx.reduce((a, b) => a + b, 0) : 0
    // 기준선 방향과 글자 아래 방향(그림 좌표 / 논리 단위). 매핑 모드가 y 를 뒤집어도 글은 바로 선다
    const kx = Math.abs(st.scale[0]), ky = Math.abs(st.scale[1]), [a, b, c, e] = st.world, turn = -f.turn * Math.PI / 1800, cos = Math.cos(turn), sin = Math.sin(turn)
    const u = [kx * (a * cos + c * sin), ky * (b * cos + e * sin)], w = [kx * (c * cos - a * sin), ky * (e * cos - b * sin)]
    const along = Math.hypot(u[0], u[1]), down = Math.hypot(w[0], w[1]), size = f.em * down
    if (st.align & 1) { st.x += total * cos; st.y += total * sin }
    if (!(size >= 0.05 && size < 1e6 && along > 0)) return
    // GM_ADVANCED 는 글자 폭도 변환대로 늘어나고, GM_COMPATIBLE 은 높이만 따른다
    const wide = advanced && Math.abs(along / down - 1) > 0.02 ? along / down : 1, step = along / wide
    const start = (st.align & 6) === 6 ? -total / 2 : (st.align & 6) === 2 ? -total : 0, va = st.align & 24, ascent = f.charset === 129 ? HANGUL_ASCENT : LATIN_ASCENT
    const [ox, oy] = map(x0, y0), rise = va === 24 ? 0 : va === 8 ? -size * DESCENT : size * ascent
    /** 글 좌표(x 는 기준선, y 는 아래, 그림 화소) → 그림 좌표 */
    const T: Affine = [u[0] / along * wide, u[1] / along * wide, w[0] / down, w[1] / down, ox + w[0] / down * rise, oy + w[1] / down * rise]
    const bar = (l: number, t: number, r: number, b: number, color: string): void => put(`<path d="M${[[l, t], [r, t], [r, b], [l, b]].map(([x, y]) => xy(T[0] * x + T[2] * y + T[4], T[1] * x + T[3] * y + T[5])).join(" ")}Z" fill="${color}"/>`)

    const parts: Array<[number, string]> = []
    if (dx && !RIGHT_TO_LEFT.test(s)) {
      let adv = start, k = 0
      for (const ch of s) {
        const t = shown(ch, f), last = parts[parts.length - 1]
        if (JOINS.test(t)) { if (last) last[1] += t } else if (t) parts.push([adv * step, t])
        for (let n = ch.length; n > 0; n--) adv += dx[k++] ?? 0
      }
    } else { const t = shown(s, f); if (t.trim()) parts.push([start * step, t]) }
    if (st.bkOpaque && total && parts.length) bar(start * step, -size * ascent, (start + total) * step, size * DESCENT, st.bk)
    const anchor = dx || !(st.align & 6) ? "" : (st.align & 6) === 6 ? ` text-anchor="middle"` : ` text-anchor="end"`
    const style = ` font-size="${num(size)}" font-family="${family(f.face)}" fill="${st.color}"${f.bold ? ` font-weight="bold"` : ""}${f.italic ? ` font-style="italic"` : ""}${anchor}`
    /** 행렬 m 자리에 글 조각들. 돌지도 늘지도 않은 글은 좌표로 적는다 */
    const line = (m: Affine, p: Array<[number, string]>): void => {
      const plain = Math.abs(m[0] - 1) < 1e-4 && Math.abs(m[1]) < 1e-4 && Math.abs(m[2]) < 1e-4 && Math.abs(m[3] - 1) < 1e-4, x = plain ? m[4] : 0
      const head = (plain ? "" : ` transform="matrix(${[...m.slice(0, 4).map(n => Math.round(n * 1e4) / 1e4), num(m[4]), num(m[5])].join(" ")})"`) + (p.length === 1 ? ` x="${num(x + p[0][0])}"` : "") + (plain ? ` y="${num(m[5])}"` : "")
      put(`<text${head}${style}>${p.length === 1 ? esc(p[0][1]) : p.map(([n, t]) => `<tspan x="${num(x + n)}">${esc(t)}</tspan>`).join("")}</text>`)
    }
    if (vertical) {
      // 세로쓰기 글꼴: 기준선이 아래로 흐를 때 한글이 바로 선다. 글자 기준점은 줄 방향으로 크기의 0.81, 줄 왼쪽(화면 왼쪽)으로 0.2(코리아 보도자료 156775902 한컴 PDF 4쪽 도표)
      for (const [x, t] of parts) line(mulAffine(T, UPRIGHT.test(t) ? [0, -1, 1, 0, x + size * 0.81, size * 0.2] : [1, 0, 0, 1, x, 0]), [[0, t]])
    } else if (parts.length) line(T, parts)
    if (f.underline && total) bar(start * step, size * 0.08, (start + total) * step, size * 0.14, st.color)
    if (f.strike && total) bar(start * step, -size * 0.3, (start + total) * step, -size * 0.24, st.color)
  }

  // ─── 레코드 ───

  // 지금 레코드의 자리·크기와 점 하나의 크기. 읽기 함수는 레코드마다 만들지 않는다(선 레코드 200만 개짜리 그림이 3.8초)
  let o = 0, size = 0, step = 8
  const i32 = (k: number): number => (k + 4 <= size ? v.getInt32(o + k, true) : 0)
  const u32 = (k: number): number => (k + 4 <= size ? v.getUint32(o + k, true) : 0)
  const f32 = (k: number): number => (k + 4 <= size ? v.getFloat32(o + k, true) : 0)
  const color = (k: number): string => (k + 4 <= size ? colorOf(v, o + k) : "#000000")
  const box = (k: number): Box => [i32(k), i32(k + 4), i32(k + 8), i32(k + 12)]
  const matrix = (k: number): Affine => [f32(k), f32(k + 4), f32(k + 8), f32(k + 12), f32(k + 16), f32(k + 20)]
  /** 개체 표에 넣는다 */
  const keep = (obj: Partial<State>): void => { const h = u32(8); if (h < MAX_OBJECTS) objects.set(h, obj) }
  const pick = (h: number): Partial<State> | undefined => (h >= 0x80000000 ? STOCK[h - 0x80000000] : objects.get(h))
  const point = (k: number): Point => (step === 4 ? [v.getInt16(o + k, true), v.getInt16(o + k + 2, true)] : [v.getInt32(o + k, true), v.getInt32(o + k + 4, true)])
  /** 글 레코드 하나. 옵션 2(ETO_OPAQUE)는 상자 k 를 배경색으로 칠하고 4(ETO_CLIPPED)는 그 상자로 자른다. 그래픽 모드 1 은 GM_COMPATIBLE */
  const label = (s: string, x: number, y: number, dx: number[] | null, opt: number, k: number, mode: number): void => {
    if (opt & 2) put(`<path d="${quad(box(k))}" fill="${st.bk}"/>`)
    const cur = st.clip
    if (opt & 4) clipBox(1, box(k))
    write(s, x, y, dx, mode !== 1)
    st.clip = cur
  }
  const run = (k: number, n: number): string => { const s = pieces(); for (let i = 0; i < n && s.size() <= budget.chars; i++) { const p = point(k + i * step); s.add(i ? ` ${at(p[0], p[1])}` : at(p[0], p[1])) } return s.join() }
  /** 영역 자료(RGNDATA)의 사각형들. 자리마다 옮길 함수를 준다 */
  const region = (k: number, cb: number, quadAt: (b: Box) => string): string => {
    const s = pieces(), n = cb >= 32 && k + 32 <= size ? Math.min(u32(k + 8), Math.floor((Math.min(cb, size - k) - 32) / 16)) : 0
    for (let i = 0; i < n && s.size() <= budget.chars; i++) s.add(quadAt(box(k + 32 + i * 16)))
    return s.join()
  }
  /** DIB(머리와 화소가 따로 적힌다) → BMP. 단색 무늬(mono)가 색 표 없이(usage 2) 적혔으면 검정·흰색 표를 넣는다 */
  const dib = (bmi: number, cbBmi: number, bits: number, cbBits: number, usage: number, mono = false): Uint8Array | null => {
    if (cbBmi < 12 || !cbBits || bmi + cbBmi > size || bits + cbBits > size || usage === 1) return null
    const table = 14 + cbBmi, at = mono && usage === 2 ? table + 8 : table, file = new Uint8Array(at + cbBits)
    file.set([0x42, 0x4d]); new DataView(file.buffer).setUint32(10, at, true)
    file.set(d.subarray(o + bmi, o + bmi + cbBmi), 14); file.set(d.subarray(o + bits, o + bits + cbBits), at)
    if (at > table) file.fill(255, table + 4, at)
    return file
  }

  for (; o + 8 <= d.length; o += size) {
    const type = v.getUint32(o, true)
    size = v.getUint32(o + 4, true)
    if (size < 8 || o + size > d.length || type === 14) break // EOF
    if (spent || budget.chars < 0 || (path?.size() ?? 0) > budget.chars || stack.length > MAX_SAVED_STATES) return giveUp()
    step = type >= 85 && type <= 92 ? 4 : 8 // 점 목록: 16비트 레코드(85~92)는 점 하나가 4바이트, 32비트 레코드는 8바이트
    switch (type) {
      // 좌표계
      case 9: st.winExt = [i32(8), i32(12)]; setTransform(); break
      case 10: st.winOrg = [i32(8), i32(12)]; setTransform(); break
      case 11: st.viewExt = [i32(8), i32(12)]; setTransform(); break
      case 12: st.viewOrg = [i32(8), i32(12)]; setTransform(); break
      case 17: st.mode = u32(8); setTransform(); break
      case 31: case 32: { // SCALEVIEWPORTEXTEX·SCALEWINDOWEXTEX: 배율이 고정된 매핑 모드(1~6)에서는 바꾸지 않는다
        const [xn, xd, yn, yd] = box(8), key = type === 31 ? "viewExt" : "winExt"
        if (xd && yd && st.mode > 6) st[key] = [st[key][0] * xn / xd, st[key][1] * yn / yd]
        setTransform()
        break
      }
      case 35: st.world = matrix(8); setTransform(); break
      case 36: { const how = u32(32), x = matrix(8); st.world = how === 1 ? [1, 0, 0, 1, 0, 0] : how === 2 ? mulAffine(st.world, x) : how === 3 ? mulAffine(x, st.world) : x; setTransform(); break } // MODIFYWORLDTRANSFORM
      case 33: stack.push({ ...st }); break // SAVEDC
      case 34: for (let k = -i32(8); k > 0 && stack.length; k--) st = stack.pop()!; break // RESTOREDC: 늘 음수(-1 이 마지막에 쌓은 상태)
      // 속성
      case 13: st.tileOrg = [i32(8), i32(12)]; break
      case 18: st.bkOpaque = u32(8) === 2; break
      case 19: st.winding = u32(8) === 2; break
      case 20: st.rop2 = u32(8); break
      case 22: st.align = u32(8); break
      case 24: st.color = color(8); break
      case 25: st.bk = color(8); break
      case 57: st.clockwise = u32(8) === 2; break
      case 58: st.miter = Math.max(1, u32(8)); break
      // 개체
      case 37: Object.assign(st, pick(u32(8))); break
      case 40: objects.delete(u32(8)); break
      case 38: { const s = u32(12); keep({ pen: (s & 15) === 5 ? null : { color: color(24), width: i32(16), geometric: true, style: s & 15, dashes: [] } }); break } // CREATEPEN
      case 95: { // EXTCREATEPEN: 선 모양 5(PS_NULL)와 붓 종류 1(BS_NULL)은 긋지 않는다
        const s = u32(28), n = Math.min(u32(48), 16)
        keep({ pen: (s & 15) === 5 || u32(36) === 1 ? null : { color: color(40), width: u32(32), geometric: (s & 0x10000) !== 0, style: s, dashes: Array.from({ length: n }, (_, k) => u32(52 + k * 4)) } })
        break
      }
      case 39: { const s = u32(12); keep({ brush: s === 1 ? null : { color: color(16), hatch: s === 2 ? u32(20) : undefined } }); break } // CREATEBRUSHINDIRECT
      case 93: case 94: { // CREATEMONOBRUSH·CREATEDIBPATTERNBRUSHPT
        // 읽지 못하는 무늬는 빈 자료로 둔다: 칠할 때 빠진 것으로 센다
        const bmp = dib(u32(16), u32(20), u32(24), u32(28), u32(12), type === 93) ?? new Uint8Array(0)
        keep({ brush: { color: "#000000", tile: { bmp, mono: type === 93, units: new Map() } } })
        break
      }
      case 82: { // EXTCREATEFONTINDIRECTW
        const h = i32(12), name = Array.from({ length: 32 }, (_, k) => (42 + k * 2 <= size ? v.getUint16(o + 40 + k * 2, true) : 0))
        const b = (k: number): number => (k < size ? d[o + k] : 0)
        // 양수 높이는 글자 상자 높이(위아래 여백 포함)라 글자 크기는 그보다 작다
        keep({ font: { em: h < 0 ? -h : h * 0.85 || 12, turn: i32(20), bold: i32(28) >= 600, italic: !!b(32), underline: !!b(33), strike: !!b(34), charset: b(35), face: String.fromCharCode(...name).replace(/\0.*$/s, "").replace(CONTROL, "") } })
        break
      }
      // 선과 도형
      case 27: st.x = i32(8); st.y = i32(12); open = figure = false; break // MOVETOEX
      case 54: extend(`L${at(i32(8), i32(12))}`, i32(8), i32(12)); break // LINETO
      case 2: case 3: case 4: case 5: case 6: case 85: case 86: case 87: case 88: case 89: { // POLYBEZIER·POLYGON·POLYLINE·POLYBEZIERTO·POLYLINETO
        const kind = step === 4 ? type - 83 : type
        let n = u32(24)
        if (28 + n * step > size) break
        if (kind === 2) n -= (n + 2) % 3; else if (kind === 5) n -= n % 3 // 베지에는 셋씩
        if (n < 1) break
        const last = point(28 + (n - 1) * step)
        if (kind === 5 || kind === 6) extend((kind === 5 ? "C" : "L") + run(28, n), last[0], last[1])
        else if (n > 1) shape(kind === 2 ? `M${run(28, 1)}C${run(28 + step, n - 1)}` : `M${run(28, n)}${kind === 3 ? "Z" : ""}`, kind === 3)
        break
      }
      case 7: case 8: case 90: case 91: { // POLYPOLYLINE·POLYPOLYGON
        const n = u32(24), closed = type === 8 || type === 91, s = pieces()
        let k = 32 + n * 4
        for (let i = 0; i < n && k <= size && s.size() <= budget.chars; i++) {
          const c = u32(32 + i * 4)
          if (k + c * step > size) break
          if (c > 1) s.add(`M${run(k, c)}${closed ? "Z" : ""}`)
          k += c * step
        }
        shape(s.join(), closed)
        break
      }
      case 56: case 92: { // POLYDRAW: 점마다 종류(6 옮기기, 2 선, 4 베지에, +1 닫고 시작점으로). 경로 밖에서도 한 획으로 모아 긋는다
        const n = u32(24), kinds = 28 + n * step, alone = !path
        if (kinds + n > size) break
        if (alone) { path = pieces(); figure = false }
        for (let i = 0; i < n; i++) {
          const kind = d[o + kinds + i], p = point(28 + i * step)
          if (kind === 6) { st.x = p[0]; st.y = p[1]; open = figure = false }
          else if ((kind & 6) === 4 && i + 2 < n) { i += 2; const end = point(28 + i * step); extend(`C${run(28 + (i - 2) * step, 3)}`, end[0], end[1]) }
          else if ((kind & 6) === 2) extend(`L${at(p[0], p[1])}`, p[0], p[1])
          if (d[o + kinds + i] & 1 && figure) { path!.add("Z"); open = figure = false; [st.x, st.y] = first }
        }
        if (alone) { const s = path!.join(); path = undefined; paint(s, false, true) }
        break
      }
      case 15: { const [x, y] = map(i32(8), i32(12)); put(`<path d="${boxPath([x, y, x + 1, y + 1])}" fill="${color(16)}"/>`); break } // SETPIXELV
      case 43: shape(quad(box(8)), true); break // RECTANGLE
      case 42: case 44: { // ELLIPSE·ROUNDRECT
        const [l, t, r, b] = box(8), rx = (r - l) / 2, ry = (b - t) / 2, turn = Math.PI / 2
        const ax = type === 42 ? rx : Math.min(Math.abs(i32(24) / 2), Math.abs(rx)) * Math.sign(rx), ay = type === 42 ? ry : Math.min(Math.abs(i32(28) / 2), Math.abs(ry)) * Math.sign(ry)
        shape(type === 42 ? `M${at(r, t + ry)}${arc(l + rx, t + ry, rx, ry, 0, 4 * turn)}Z` : `M${at(r, b - ay)}${arc(r - ax, b - ay, ax, ay, 0, turn)}L${at(l + ax, b)}${arc(l + ax, b - ay, ax, ay, turn, turn)}` +
          `L${at(l, t + ay)}${arc(l + ax, t + ay, ax, ay, 2 * turn, turn)}L${at(r - ax, t)}${arc(r - ax, t + ay, ax, ay, 3 * turn, turn)}Z`, true)
        break
      }
      case 45: case 46: case 47: case 55: { // ARC·CHORD·PIE·ARCTO: 시작 반지름에서 끝 반지름까지(기본 반시계)
        const [l, t, r, b] = box(8), rx = (r - l) / 2, ry = (b - t) / 2, x = l + rx, y = t + ry
        if (!rx || !ry) break
        const from = Math.atan2((i32(28) - y) / ry, (i32(24) - x) / rx), to = Math.atan2((i32(36) - y) / ry, (i32(32) - x) / rx), full = 2 * Math.PI
        const turn = ((st.clockwise ? to - from : from - to) + 2 * full) % full || full, sweep = st.clockwise ? turn : -turn
        const first = at(x + rx * Math.cos(from), y + ry * Math.sin(from)), s = arc(x, y, rx, ry, from, sweep)
        if (type === 55) extend(`L${first}${s}`, x + rx * Math.cos(to), y + ry * Math.sin(to))
        else shape(`M${first}${s}${type === 47 ? `L${at(x, y)}Z` : type === 46 ? "Z" : ""}`, type !== 45)
        break
      }
      case 41: { // ANGLEARC: 각은 도, + 는 반시계. 여러 바퀴는 한 바퀴와 나머지로 그린다
        const x = i32(8), y = i32(12), r = u32(16), a = -f32(20) * Math.PI / 180, turn = f32(24), sweep = -(Math.abs(turn) > 360 ? turn % 360 + Math.sign(turn) * 360 : turn) * Math.PI / 180
        if (Number.isFinite(a + sweep)) extend(`L${at(x + r * Math.cos(a), y + r * Math.sin(a))}${arc(x, y, r, r, a, sweep)}`, x + r * Math.cos(a + sweep), y + r * Math.sin(a + sweep))
        break
      }
      // 경로
      case 59: path = pieces(); open = figure = false; ready = ""; break
      case 60: ready = path?.join() ?? ""; path = undefined; break
      case 61: if (path && open) { path.add("Z"); open = figure = false } break
      case 68: path = undefined; ready = ""; break
      case 62: paint(ready, true, false); ready = ""; break // FILLPATH
      case 63: paint(ready && `${ready.replace(/([^Z])M/g, "$1ZM").replace(/Z$/, "")}Z`, true, true); ready = ""; break // STROKEANDFILLPATH: 열린 도형을 닫는다
      case 64: paint(ready, false, true); ready = ""; break // STROKEPATH
      // 자르기
      case 67: if (ready) clipWith(u32(8), ready, !st.winding); ready = ""; break // SELECTCLIPPATH
      case 28: replaced(); st.meta = clipNow(); st.clip = whole; break // SETMETARGN
      case 29: clipBox(4, box(8)); break
      // dual EMF 에서 값이 모두 0 인 상자는 위의 엉뚱한 값이 빈 상자가 된 것이라 자르지 않는다. 겉 WMF 에도 그 안의 도형이 있다
      case 30: if (!dual || box(8).some(n => n !== 0)) clipBox(1, box(8)); break // INTERSECTCLIPRECT
      case 26: { // OFFSETCLIPRGN
        const [x, y] = map(i32(8), i32(12)), [x0, y0] = map(0, 0), b = st.clip.box
        if (st.clip.shapes.length) lost()
        else if (st.clip !== whole) st.clip = { box: [b[0] + x - x0, b[1] + y - y0, b[2] + x - x0, b[3] + y - y0], shapes: [] }
        break
      }
      case 75: { // EXTSELECTCLIPRGN: 사각형은 장치 화소다(변환을 거치지 않는다)
        const cb = u32(8), n = cb >= 32 ? u32(24) : 0, shift = (b: Box): Box => [b[0] - left, b[1] - top, b[2] - left, b[3] - top]
        if (!cb) { if (u32(12) === 5) st.clip = whole } else clipWith(u32(12), region(16, cb, b => boxPath(shift(b))), undefined, n === 1 ? shift(box(48)) : undefined)
        break
      }
      // 영역 칠: 붓을 번호로 준다(PAINTRGN 은 고른 붓)
      case 71: case 74: {
        const cur = st.brush
        if (type === 71) st.brush = pick(u32(28))?.brush ?? null
        paint(region(type === 71 ? 32 : 28, u32(24), quad), true, false)
        st.brush = cur
        break
      }
      case 118: { // GRADIENTFILL
        if (hidden()) break
        const n = u32(24), k = u32(28), mode = u32(32), idx = 36 + n * 16, per = mode === 2 ? 3 : 2
        if (idx + k * per * 4 > size) break
        const vert = (i: number): { p: Point; c: number[] } => { const q = 36 + Math.min(i, n - 1) * 16; return { p: [i32(q), i32(q + 4)], c: [8, 10, 12].map(s => v.getUint16(o + q + s, true) >> 8) } }
        for (let i = 0; i < k && n && budget.chars >= 0; i++) {
          const t = Array.from({ length: per }, (_, j) => vert(u32(idx + (i * per + j) * 4)))
          if (mode === 2) { cv.triangle(t.map(q => map(q.p[0], q.p[1])), t.map(q => q.c), clipNow()); continue }
          const [[x0, y0], [x1, y1]] = [t[0].p, t[1].p]
          put(`<path d="${quad([x0, y0, x1, y1])}" fill="${cv.gradient(map(x0, y0), mode ? map(x0, y1) : map(x1, y0), t[0].c, t[1].c)}"/>`)
        }
        break
      }
      // 글
      case 83: case 84: { // EXTTEXTOUTA·EXTTEXTOUTW
        const n = Math.min(u32(44), MAX_TEXT), k = u32(48), opt = u32(52), at = u32(72), unit = type === 84 ? 2 : 1, pair = opt & 0x2000 ? 8 : 4
        if (opt & 0x10 && n) { skip(); break } // ETO_GLYPH_INDEX
        if (k + n * unit > size) break
        let dx = at && at + n * pair <= size ? Array.from({ length: n }, (_, i) => i32(at + i * pair)) : null
        let s: string
        if (type === 84) { const c: number[] = []; for (let i = 0; i < n; i++) c.push(v.getUint16(o + k + i * 2, true)); s = String.fromCharCode(...c) }
        else if (st.font.charset === 2) s = String.fromCharCode(...d.subarray(o + k, o + k + n)) // 기호 글꼴의 글자는 1바이트다
        else {
          s = decodeText(d.subarray(o + k, o + k + n), st.font.charset)
          let i = 0
          if (dx) { const bytes = dx; dx = [...s].flatMap(ch => { const w = (bytes[i++] ?? 0) + (ch > "\x7f" && isDoubleByte(st.font.charset) ? bytes[i++] ?? 0 : 0); return ch.length > 1 ? [w, 0] : [w] }) }
        }
        label(s, i32(36), i32(40), dx, opt, 56, u32(24))
        break
      }
      case 108: { // SMALLTEXTOUT: 옵션 0x100 은 경계 상자 없음, 0x200 은 1바이트 글자
        const n = Math.min(u32(16), MAX_TEXT), opt = u32(20), k = opt & 0x100 ? 36 : 52, unit = opt & 0x200 ? 1 : 2
        if (opt & 0x10 && n) { skip(); break }
        if (k + n * unit <= size) label(String.fromCharCode(...Array.from({ length: n }, (_, i) => (unit === 1 ? d[o + k + i] : v.getUint16(o + k + i * 2, true)))), i32(8), i32(12), null, opt & 0x100 ? 0 : opt, 36, u32(24))
        break
      }
      // 비트맵
      case 76: case 77: case 114: case 116: { // BITBLT·STRETCHBLT·ALPHABLEND·TRANSPARENTBLT
        if (hidden()) break
        const [x, y, w, h] = box(24), op = u32(40), target = quad([x, y, x + w, y + h])
        if (!u32(88) || !u32(96)) { // 원본 없는 칠
          if (type > 77) break
          const b = st.brush, black = op === 0x00a000c9 ? blackOf(b?.tile) : null, c = op === 0x00f00021 && b ? brushPaint(b, target) : op === 0x42 ? "#000000" : op === 0x00ff0062 ? "#ffffff" : "" // PATCOPY·BLACKNESS·WHITENESS
          if (op === 0x005a0049 && b && !b.tile) veil = veil?.key === target + b.color ? undefined : { color: b.color, key: target + b.color } // PATINVERT
          else if (black !== null) put(`<path d="${target}"${veilPaint(black)}/>`) // 무늬 AND
          else if (c) put(`<path d="${target}" fill="${c}"/>`)
          break
        }
        const head = u32(84), bits = u32(92), bmp = decode(dib(head, u32(88), bits, u32(96), u32(80)))
        if (!bmp) break
        // 투명도 섞기의 연산 칸: 바이트 2 는 고정 투명도, 바이트 3 이 1 이면 32비트 화소의 넷째 바이트가 투명도다(색은 투명도를 곱해 둔 값)
        if (type === 114 && op >>> 24 === 1 && u32(88) >= 40 && u32(head + 12) >>> 16 === 32) {
          const q = bmp.data, row = bmp.width * 4, up = i32(head + 8) > 0
          for (let i = 0; i < q.length; i += 4) {
            const a = q[i + 3] = d[o + bits + (up ? q.length - row - i + 2 * (i % row) : i) + 3]
            for (let c = 0; c < 3; c++) q[i + c] = a ? Math.min(255, Math.round(q[i + c] * 255 / a)) : 0
          }
        }
        if (type === 116) clear(bmp, [op & 255, (op >> 8) & 255, (op >> 16) & 255]); else if (type < 114) clearByRop(bmp, op)
        cv.image(bmp, [i32(44), i32(48), type === 76 ? w : i32(100), type === 76 ? h : i32(104)], mulAffine(st.m, [w, 0, 0, h, x, y]), clipNow(), type === 76, type === 114 ? ((op >> 16) & 255) / 255 : 1)
        break
      }
      case 80: case 81: { // SETDIBITSTODEVICE·STRETCHDIBITS: 원본 상자의 y 는 아래에서 위로 저장한 비트맵이면 아래에서 센다
        const head = u32(48)
        // 불투명한 그림의 대체 비트맵(화소 수가 같은 16비트 색)은 잃은 것이 없다. 한컴 PDF 의 색도 원본보다 이쪽이다(코리아 보도자료 156775838 카드 17장)
        const pixels = original?.pic.pixels
        if (pixels && type === 81 && u32(68) === 0x00cc0020 && u32(head + 12) >>> 16 >= 16 && Math.abs(i32(head + 4) * i32(head + 8)) >= pixels) {
          budget.pixels.left += pixels
          original = null
          muted = false
        }
        if (hidden() || (type === 80 && !u32(72))) break
        const file = dib(head, u32(52), u32(56), u32(60), u32(64)), [sx, sy, sw, sh] = box(32), [x, y] = [i32(24), i32(28)], high = i32(head + 8), flip = u32(52) < 40 || high > 0
        // SETDIBITSTODEVICE 는 주사선 scan 부터 몇 줄만 나눠 적기도 한다
        const scan = type === 80 ? u32(68) : 0
        if (file && type === 80 && u32(52) >= 40) new DataView(file.buffer).setInt32(22, Math.min(u32(72), Math.abs(high)) * Math.sign(high), true)
        const bmp = decode(file)
        if (!bmp) break
        if (type === 81) clearByRop(bmp, u32(68))
        const [px0, py0] = map(x, y)
        cv.image(bmp, [sx, flip ? bmp.height - (sy - scan) - sh : sy - scan, sw, sh], type === 81 ? mulAffine(st.m, [i32(72), 0, 0, i32(76), x, y]) : [sw, 0, 0, sh, px0, py0], clipNow(), type === 80)
        break
      }
      case 70: // COMMENT
        if (u32(12) !== EMF_PLUS) break
        if ((u32(16) & 0x1ffff) === 0x4001) { // 첫 레코드(머리)에 dual 표시가 없으면 EMF+ 레코드만 든 그림이다
          warn("EMF+ 레코드만 든 EMF 그림은 그리지 못해 빼고 그렸습니다")
          return null
        }
        original = plus(o + 16, o + Math.min(12 + u32(8), size))
        muted = original !== null
        dual = true
        break
      case 53: case 66: case 72: case 73: case 78: case 79: case 96: case 97: skip(); break // 머리 주석의 그리지 못하는 레코드
      case 115: if (u32(8) & 1) lost(); break // SETLAYOUT: 1 이 오른쪽에서 왼쪽
    }
  }
  if (spent || budget.chars < 0) return giveUp()
  // 겉 WMF 에는 글이 글자로, 비트맵이 WMF 레코드로 적혀 있다
  if (missing && inWmf) return null
  if (missing) warn("EMF 그림에서 읽지 못하는 부분(글리프 번호로만 적힌 글·가림 비트맵 따위)을 빼고 그렸습니다")
  return cv.drawn ? cv.svg() : null
}
