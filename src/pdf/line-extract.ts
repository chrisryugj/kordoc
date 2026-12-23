/**
 * PDF 그래픽 명령에서 수평/수직 선을 추출하는 모듈 (line-detector.ts에서 분리).
 *
 * 선 전처리 파이프라인은 OpenDataLoader PDF의 LinesPreprocessingConsumer를
 * 참고하여 TypeScript로 clean-room 재구현한 것입니다.
 * Original algorithm: Copyright 2025-2026 Hancom, Inc. (Apache 2.0)
 * https://github.com/opendataloader-project/opendataloader-pdf
 */

import { OPS } from "./ops.js"
import type { LineSegment } from "./line-types.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"

// ─── pdfjs-dist v5 DrawOPS ──
const enum DrawOPS {
  moveTo = 0,
  lineTo = 1,
  curveTo = 2,
  quadraticCurveTo = 3,
  closePath = 4,
}

/** 수평/수직 판별 허용 오차 (pt) */
const ORIENTATION_TOL = 2
/** 최소 선 길이 — 짧은 장식선(체크박스 테두리 등) 무시 */
const MIN_LINE_LENGTH = 15
/** 굵은 선 필터 — ODL: MAX_LINE_WIDTH = 5.0 (배경 채움/장식 사각형 제외) */
const MAX_LINE_WIDTH = 5.0
/** 채움 괘선 두께 상한 (pt) — Word 는 칸 테두리를 변 조각마다 0.5~1pt 채움 사각형으로 그린다(ODL 146·150 실측) */
const THIN_FILL_MAX = 1.5
/** 같은 색 채움 안에 든 채움 판정 여유 (pt) — Word 문단 음영·칸 여백 띠는 칸 배경 채움보다 0.3pt 넘치기도 한다(ODL 146) */
const HIDDEN_FILL_TOL = 0.5

// 판정 오차를 포함한 채움의 범위를 색인한다. 긴 띠는 긴 축을 한 묶음으로 두어
// 좌표 크기에 관계없이 사각형 하나를 최대 네 곳에만 넣는다.
type FillBin = number | "*"
const fillBin = (v: number) => Math.floor(v / 32)

function fillBins(lo: number, hi: number): FillBin[] {
  const a = fillBin(lo - HIDDEN_FILL_TOL), b = fillBin(hi + HIDDEN_FILL_TOL)
  return a === b ? [a] : b - a === 1 ? [a, b] : ["*"]
}

function containsFill(c: ClipRect, r: ClipRect): boolean {
  return r.x1 >= c.x1 - HIDDEN_FILL_TOL && r.x2 <= c.x2 + HIDDEN_FILL_TOL &&
    r.y1 >= c.y1 - HIDDEN_FILL_TOL && r.y2 <= c.y2 + HIDDEN_FILL_TOL
}

function coveredBy(fills: ClipRect[] | undefined, r: ClipRect): boolean {
  if (fills) for (const c of fills) if (containsFill(c, r)) return true
  return false
}

/** 한 색으로 먼저 칠한 사각형들. 작은 목록은 격자를 만들지 않고 바로 대조한다. */
class PaintedFills {
  private readonly fills: ClipRect[] = []
  private cells?: Map<FillBin, Map<FillBin, ClipRect[]>>

  add(r: ClipRect): void {
    if (!this.cells) {
      this.fills.push(r)
      return
    }
    const xs = fillBins(r.x1, r.x2), ys = fillBins(r.y1, r.y2)
    for (const y of ys) {
      let row = this.cells.get(y)
      if (!row) {
        row = new Map()
        this.cells.set(y, row)
      }
      for (const x of xs) {
        const cell = row.get(x)
        if (cell) cell.push(r)
        else row.set(x, [r])
      }
    }
  }

  covers(r: ClipRect): boolean {
    if (!this.cells) {
      // 경로 하나에 모두 들어 있거나 첫 배경이 계속 덮는 그림은 색인을 만들 필요가 없다.
      if (this.fills.length < 256) return coveredBy(this.fills, r)
      if (containsFill(this.fills[0], r)) return true
      this.cells = new Map()
      for (const c of this.fills) this.add(c)
      this.fills.length = 0
    }
    // 사각형을 덮으려면 왼쪽 아래 꼭짓점도 덮어야 한다. 후보만 좁히고 네 변은 그대로 확인한다.
    const x = fillBin(r.x1), y = fillBin(r.y1)
    const row = this.cells.get(y), tall = this.cells.get("*")
    return coveredBy(row?.get(x), r) || coveredBy(row?.get("*"), r) ||
      coveredBy(tall?.get(x), r) || coveredBy(tall?.get("*"), r)
  }
}

// ─── 선 추출 ──────────────────────────────────────────

/**
 * pdfjs operatorList에서 수평/수직 선을 추출.
 * constructPath(91) 내의 moveTo→lineTo, rectangle 패턴을 인식.
 */
export function extractLines(
  fnArray: Uint32Array | number[],
  argsArray: unknown[][],
  onFill?: (shape: ClipRect | ClipRect[], rgb: number, alpha: number, axisAligned: boolean) => void,
): { horizontals: LineSegment[]; verticals: LineSegment[]; clipRects: ClipRect[]; fillRects: ClipRect[]; hiddenBoxes: ClipRect[]; shortH: LineSegment[]; shortV: LineSegment[]; nonRules: Set<LineSegment> } {
  const horizontals: LineSegment[] = []
  const verticals: LineSegment[] = []
  // MIN_LINE_LENGTH 미만 획 조각 — 칸 클립 격자가 없는 쪽에서 같은 좌표 조각 사슬로 이어 붙일 후보 (chainShortSegments, page-blocks)
  const shortH: LineSegment[] = []
  const shortV: LineSegment[] = []
  const clipRects: ClipRect[] = []
  // 채움 사각형 — 한컴은 폭 3pt 안팎의 좁은 빈 칸에는 셀 클립을 깔지 않고 배경 채움만 그린다(행정업무운영 편람
  // 머리 상자 양옆 회색 띠 실측). 클립 격자에 빠진 가장자리 칸을 이것으로 되살린다 (clip-cells)
  const fillRects: ClipRect[] = []
  /** 이번 경로의 re 사각형 (얇은 사각형은 세그먼트가 가운데 선 하나로 접히므로 원본 bbox 를 따로 둔다) */
  let pathRects: ClipRect[] = []
  /** pathRects 마다 currentPath 안 세그먼트 범위·얇은 괘선 여부 */
  let pathRectSegs: Array<{ start: number; end: number; thin: boolean }> = []
  // 채움 색 추적 — 같은 색 채움 안에 칠한 채움은 보이는 경계가 없다 (아래 flushPath)
  let fillColor = 0
  const colorStack: number[] = []
  // 채움·획 불투명도(ExtGState ca·CA) — 0 이면 그려도 보이지 않는다
  let fillAlpha = 1, strokeAlpha = 1
  const alphaStack: Array<[number, number]> = []
  // 칸 테두리 선이 아닌 선 — 선 격자·클립 판정은 종전대로 쓰고 칸 테두리 가시성(cell-edges)만 뺀다.
  //  ① 흰(0xFFFFFF) 획·채움 — 흰 바탕에 안 보인다. 한컴은 흰 테두리 칸 변도 흰 획으로 긋는다(규제영향분석서 10쪽 y=503.09 흰 획
  //    99.07~132.77). 흰 획이 먼저 그은 검은 선을 덮어 지우는 경우는 가리지 않는다
  //  ② 두꺼운(THIN_FILL_MAX 넘는) 채움 영역의 윤곽 — 칸 음영 배경이다. 한컴은 음영 칸을 m/l 사각형 채움으로 칠해(정책브리핑 지진 대응
  //    보도자료 붙임 1 "개 회 식" 행 242,242,242) 그 변이 칸 좌우 세로선으로 읽혔다. HWPX 는 채우기만 있고 테두리 "없음"인 칸이다
  let strokeColor = 0
  const strokeColorStack: number[] = []
  const nonRules = new Set<LineSegment>()
  /** 보이지 않는(ca=0) 채움 사각형 — 슬라이드 제작기가 글상자마다 까는 틀 (text-box-table) */
  const hiddenBoxes: ClipRect[] = []
  /** 지금까지 칠한 사각형 채움 (색별) */
  const paintedFills = new Map<number, PaintedFills>()
  /** 얇은 채움 사각형 괘선 — 짧은 조각은 thinShort 로, 긴 조각은 thinFill 로 모아 끝에서 사슬 잇기 */
  const thinFill = new Set<LineSegment>()
  const thinShortH: LineSegment[] = []
  const thinShortV: LineSegment[] = []
  // 클립 경로 추적 — 한컴 PDF 는 표 셀마다 `W n`(clip + endPath) 사각형을 깐다. 획이 없는
  // 셀(테두리 "없음"인 별지서식 외곽 표)도 클립은 있으므로 그리드 복원의 근거가 된다 (v4.12.1)
  let pendingClip = false
  let lineWidth = 1

  // CTM 추적 — 경로 좌표는 구성 시점의 CTM 공간에 있다. 콘텐츠 스트림이
  // 축소/플립 변환을 깔면(성과계획서류: [0.75,0,0,-0.75,0,H]) 선이 텍스트
  // (getTextContent는 CTM 적용 완료)와 다른 좌표계에 놓여 그리드-텍스트 매핑이
  // 전멸한다. extractImageRegions와 동일하게 save/restore/transform을 따라간다.
  let ctm = [1, 0, 0, 1, 0, 0]
  const ctmStack: number[][] = []
  const applyCtm = (x: number, y: number): [number, number] =>
    [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]
  /** CTM 평균 스케일 — lineWidth를 사용자 공간 두께로 환산 */
  const ctmScale = () =>
    (Math.hypot(ctm[0], ctm[1]) + Math.hypot(ctm[2], ctm[3])) / 2

  let currentPath: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
  let pathStartX = 0, pathStartY = 0
  let curX = 0, curY = 0

  /** 원시 좌표 세그먼트를 CTM 적용해 경로에 추가 */
  function pushSeg(x1: number, y1: number, x2: number, y2: number) {
    const [tx1, ty1] = applyCtm(x1, y1)
    const [tx2, ty2] = applyCtm(x2, y2)
    currentPath.push({ x1: tx1, y1: ty1, x2: tx2, y2: ty2 })
  }

  function pushRectangle(rx: number, ry: number, rw: number, rh: number) {
    const [ax, ay] = applyCtm(rx, ry), [bx, by] = applyCtm(rx + rw, ry + rh)
    pathRects.push({ x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by) })
    // 얇은 사각형(선으로 그린 괘선) 판별은 CTM 적용 후 실제 두께 기준
    const effH = Math.abs(rh) * Math.hypot(ctm[2], ctm[3])
    const effW = Math.abs(rw) * Math.hypot(ctm[0], ctm[1])
    const start = currentPath.length
    if (effH < ORIENTATION_TOL * 2) {
      pushSeg(rx, ry + rh / 2, rx + rw, ry + rh / 2)
    } else if (effW < ORIENTATION_TOL * 2) {
      pushSeg(rx + rw / 2, ry, rx + rw / 2, ry + rh)
    } else {
      pushSeg(rx, ry, rx + rw, ry)
      pushSeg(rx + rw, ry, rx + rw, ry + rh)
      pushSeg(rx + rw, ry + rh, rx, ry + rh)
      pushSeg(rx, ry + rh, rx, ry)
    }
    pathRectSegs.push({ start, end: currentPath.length, thin: Math.min(effH, effW) <= THIN_FILL_MAX })
  }

  function flushPath(isStroke: boolean, fromFill = false, filled = fromFill) {
    // 불투명도 0 으로 칠하거나 그은 경로는 보이지 않는다 — 괘선·채움 칸 증거가 아니다. 슬라이드 제작기는 글상자마다 ca=0 채움
    // 틀을 깔아, 그 변이 칸마다 높이가 다른 어긋난 격자와 글줄 위 가짜 취소선이 됐다(ODL 200: 보이는 회색 행 괘선은 래스터 그림,
    // 벡터 괘선 0·틀 45개). 채움 틀은 글상자 칸 증거로 따로 모은다 (text-box-table)
    if (isStroke && (fromFill ? fillAlpha === 0 : strokeAlpha === 0 && !(filled && fillAlpha > 0))) {
      if (fromFill) {
        if (pathRects.length) pushAll(hiddenBoxes, pathRects)
        else captureClipRect(currentPath, hiddenBoxes)
      }
      pathRects = []
      pathRectSegs = []
      pendingClip = false
      currentPath = []
      return
    }
    if (filled && fillAlpha === 0) filled = false
    if (filled) {
      const start = fillRects.length
      if (pathRects.length) for (const r of pathRects) fillRects.push(r)
      else captureClipRect(currentPath, fillRects, 0.3, 0.3)
      if (onFill) {
        // 표 추출은 약간 기운 획도 사각형으로 본다. 그림에서 그 안을 다시 칠할 때는 실제 변을 확인한다.
        for (let i = start; i < fillRects.length; i++) {
          const range = pathRectSegs[i - start]
          const end = range?.end ?? currentPath.length
          let axisAligned = true
          for (let j = range?.start ?? 0; j < end; j++) {
            const s = currentPath[j]
            if (s.x1 !== s.x2 && s.y1 !== s.y2) { axisAligned = false; break }
          }
          onFill(fillRects[i], fillColor, fillAlpha, axisAligned)
        }
        // 다각형은 보정 그림에만 알린다. 칸 채움이나 표 괘선에는 넣지 않는다.
        if (start === fillRects.length && currentPath.length) onFill(currentPath, fillColor, fillAlpha, false)
      }
    }
    // 순수 채움 사각형의 세그먼트 역할 — 같은 색으로 먼저 칠한 채움 안에 든 사각형은 경계가 보이지 않는다: Word 는 칸 배경
    // 채움 안에 문단 음영(칸 변에서 5.5pt 안쪽)·칸 여백 띠를 같은 색으로 한 번 더 칠해, 그 변이 가짜 행·열 괘선이 되어 표가
    // 조각났다(ODL 146 "Area | Competence", 150). 얇은(≤1.5pt) 채움 사각형은 Word 가 칸 변 조각마다 따로 칠한 괘선이다 —
    // 가로 괘선이 지나는 자리의 세로 괘선을 5.5pt 짜리 토막으로 끊어 그려 MIN_LINE_LENGTH 에 버려지면 세로 괘선이 행마다
    // 끊겨 표가 행 묶음마다 갈렸다. 토막은 끝에서 맞닿은 조각과 사슬로 잇는다 (chainShortSegments)
    const segRole: Array<"hidden" | "thin" | undefined> = []
    if (fromFill && pathRects.length) {
      const painted = paintedFills.get(fillColor) ?? new PaintedFills()
      pathRects.forEach((r, i) => {
        const segs = pathRectSegs[i]
        if (!segs) return
        const hidden = painted.covers(r)
        const role = hidden ? "hidden" : segs.thin ? "thin" : undefined
        for (let k = segs.start; k < segs.end; k++) segRole[k] = role
      })
      for (const r of pathRects) painted.add(r)
      paintedFills.set(fillColor, painted)
    }
    const areaFill = fromFill && (pathRects.length > 0 || thickPath(currentPath))
    pathRects = []
    pathRectSegs = []
    if (!isStroke) {
      if (pendingClip) captureClipRect(currentPath, clipRects)
      pendingClip = false
      currentPath = []
      return
    }
    pendingClip = false
    const effWidth = lineWidth * ctmScale()
    const outs = [horizontals, verticals, shortH, shortV, thinShortH, thinShortV]
    const white = (fromFill ? fillColor : strokeColor) === 0xffffff
    const from = white || areaFill ? outs.map(o => o.length) : undefined
    currentPath.forEach((seg, k) => {
      const role = segRole[k]
      if (role === "hidden") return
      if (role === "thin") {
        const nh = horizontals.length, nv = verticals.length
        classifyAndAdd(seg, effWidth, horizontals, verticals, fromFill, { h: thinShortH, v: thinShortV })
        for (const l of [...horizontals.slice(nh), ...verticals.slice(nv)]) thinFill.add(l)
        return
      }
      classifyAndAdd(seg, effWidth, horizontals, verticals, fromFill, fromFill ? undefined : { h: shortH, v: shortV })
    })
    // 채움 영역 윤곽은 얇은 채움 괘선(thinFill·짧은 조각 thinShort)을 빼고
    if (from) outs.forEach((o, k) => { for (let n = from[k]; n < o.length; n++) if (white || (k < 2 && !thinFill.has(o[n]))) { nonRules.add(o[n]); if (white) WHITE_EDGES.add(o[n]) } })
    currentPath = []
  }

  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i]
    const args = argsArray[i]

    switch (op) {
      case OPS.setLineWidth:
        lineWidth = (args as number[])[0] || 1
        break

      case OPS.save:
        ctmStack.push(ctm.slice())
        colorStack.push(fillColor)
        strokeColorStack.push(strokeColor)
        alphaStack.push([fillAlpha, strokeAlpha])
        break

      case OPS.restore:
        ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0]
        fillColor = colorStack.pop() ?? 0
        strokeColor = strokeColorStack.pop() ?? 0
        ;[fillAlpha, strokeAlpha] = alphaStack.pop() ?? [1, 1]
        break

      case OPS.setGState: {
        // pdfjs 인자는 [[키, 값], …] 목록 — 불투명도 ca(채움)·CA(획)만 본다
        const entries = (args as unknown[])[0]
        if (!Array.isArray(entries)) break
        for (const e of entries) {
          if (!Array.isArray(e) || typeof e[1] !== "number") continue
          if (e[0] === "ca") fillAlpha = e[1]
          else if (e[0] === "CA") strokeAlpha = e[1]
        }
        break
      }

      case OPS.setFillRGBColor: {
        const c = args as unknown as ArrayLike<number>
        fillColor = (c[0] << 16) | (c[1] << 8) | c[2]
        break
      }
      case OPS.setStrokeRGBColor: {
        const c = args as unknown as ArrayLike<number>
        strokeColor = (c[0] << 16) | (c[1] << 8) | c[2]
        break
      }

      case OPS.transform:
      case OPS.paintFormXObjectBegin: {
        // Form XObject 는 /Matrix 를 CTM 에 곱한 공간에서 그린다(End 에서 복원) — 무시하면 0.7배 폼 안 4×3 표 괘선이 글과
        // 어긋나 뭉개졌다. pdfjs 인자는 [matrix, bbox], matrix 없으면 항등(vector-glyphs.ts 와 같은 처리)
        let t = args as number[]
        if (op === OPS.paintFormXObjectBegin) {
          ctmStack.push(ctm.slice())
          colorStack.push(fillColor)
          strokeColorStack.push(strokeColor)
          alphaStack.push([fillAlpha, strokeAlpha])
          const m = (args as unknown[])[0]
          if (!Array.isArray(m) || m.length < 6) break
          t = m as number[]
        }
        ctm = [
          ctm[0] * t[0] + ctm[2] * t[1],
          ctm[1] * t[0] + ctm[3] * t[1],
          ctm[0] * t[2] + ctm[2] * t[3],
          ctm[1] * t[2] + ctm[3] * t[3],
          ctm[0] * t[4] + ctm[2] * t[5] + ctm[4],
          ctm[1] * t[4] + ctm[3] * t[5] + ctm[5],
        ]
        break
      }
      case OPS.paintFormXObjectEnd:
        ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0]
        fillColor = colorStack.pop() ?? 0
        strokeColor = strokeColorStack.pop() ?? 0
        ;[fillAlpha, strokeAlpha] = alphaStack.pop() ?? [1, 1]
        break

      case OPS.constructPath: {
        const arg0 = args[0]

        if (Array.isArray(arg0)) {
          // ── pdfjs-dist v4 형식 ──
          const subOps = arg0 as number[]
          const coords = (args as [number[], number[]])[1]
          let ci = 0

          for (const subOp of subOps) {
            if (subOp === OPS.moveTo) {
              curX = coords[ci++]; curY = coords[ci++]
              pathStartX = curX; pathStartY = curY
            } else if (subOp === OPS.lineTo) {
              const x2 = coords[ci++], y2 = coords[ci++]
              pushSeg(curX, curY, x2, y2)
              curX = x2; curY = y2
            } else if (subOp === OPS.rectangle) {
              const rx = coords[ci++], ry = coords[ci++]
              const rw = coords[ci++], rh = coords[ci++]
              pushRectangle(rx, ry, rw, rh)
            } else if (subOp === OPS.closePath) {
              if (curX !== pathStartX || curY !== pathStartY) {
                pushSeg(curX, curY, pathStartX, pathStartY)
              }
              curX = pathStartX; curY = pathStartY
            } else if (subOp === OPS.curveTo) {
              ci += 6
            } else if (subOp === OPS.curveTo2 || subOp === OPS.curveTo3) {
              ci += 4
            }
          }
        } else {
          // ── pdfjs-dist v5 형식 ──
          const afterOp = arg0 as number
          const dataArr = args[1] as unknown[]
          const pathData = dataArr?.[0] as Record<number, number> | undefined
          if (pathData && typeof pathData === "object") {
            const len = Object.keys(pathData).length
            let di = 0
            while (di < len) {
              const drawOp = pathData[di++]
              if (drawOp === DrawOPS.moveTo) {
                curX = pathData[di++]; curY = pathData[di++]
                pathStartX = curX; pathStartY = curY
              } else if (drawOp === DrawOPS.lineTo) {
                const x2 = pathData[di++], y2 = pathData[di++]
                pushSeg(curX, curY, x2, y2)
                curX = x2; curY = y2
              } else if (drawOp === DrawOPS.curveTo) {
                di += 6
              } else if (drawOp === DrawOPS.quadraticCurveTo) {
                di += 4
              } else if (drawOp === DrawOPS.closePath) {
                if (curX !== pathStartX || curY !== pathStartY) {
                  pushSeg(curX, curY, pathStartX, pathStartY)
                }
                curX = pathStartX; curY = pathStartY
              } else {
                break
              }
            }
          }

          if (afterOp === OPS.stroke || afterOp === OPS.closeStroke) {
            flushPath(true)
          } else if (afterOp === OPS.fill || afterOp === OPS.eoFill) {
            flushPath(true, true) // 순수 fill — 그라디언트 밴드 스택(스테일 폭)
          } else if (afterOp === OPS.fillStroke || afterOp === OPS.eoFillStroke ||
                     afterOp === OPS.closeFillStroke || afterOp === OPS.closeEOFillStroke) {
            flushPath(true, false, true) // fill+stroke — stroke 폭 유효
          } else if (afterOp === OPS.endPath) {
            flushPath(false)
          }
        }
        break
      }

      case OPS.stroke:
      case OPS.closeStroke:
        flushPath(true)
        break

      case OPS.fill:
      case OPS.eoFill:
        flushPath(true, true) // 순수 fill — 그라디언트 밴드 스택(스테일 폭)
        break
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
        flushPath(true, false, true) // fill+stroke — stroke 폭 유효
        break

      case OPS.endPath:
        flushPath(false)
        break

      case OPS.clip:
      case OPS.eoClip:
        pendingClip = true
        break
    }
  }

  const gradient = gradientBands(horizontals, verticals)
  return {
    horizontals: chainShortSegments(horizontals.filter(l => !gradient.has(l)), thinShortH, "h", l => thinFill.has(l)),
    verticals: chainShortSegments(verticals.filter(l => !gradient.has(l)), thinShortV, "v", l => thinFill.has(l)),
    clipRects, fillRects, hiddenBoxes, shortH, shortV, nonRules,
  }
}

/** 그러데이션 띠로 보는 채움 변 겹수 — 이중선·삼중선 채움 괘선(변 4~6개)보다 많아야 한다 */
const GRADIENT_MIN_EDGES = 8
/** 이웃 변 간격 상한 (pt) — 그러데이션 띠는 0.4~0.5pt 두께로 맞붙는다 */
const GRADIENT_PITCH = 1

/**
 * 그러데이션 채움 띠 — 한글 PDF 는 그러데이션 배경을 0.4pt 남짓한 채움 띠 수백 개를 맞붙여 칠한다(대광위 보도자료 참고
 * "목표" 상자: 폭 848pt 띠 240개, 클립으로 오른쪽 칸만 보임). 띠 변이 모두 가로선으로 잡혀 클립 밖 빈 틈 열까지 가로질러,
 * 그 열의 행 경계가 보이는 선이 되어 빈 여백 행이 접히지 않았다(1×3 이 3×3, layout-frames). 같은 폭의 채움 변이 1pt 간격
 * 안으로 8개 넘게 이어지면 괘선이 아니라 면이다
 */
function gradientBands(horizontals: LineSegment[], verticals: LineSegment[]): Set<LineSegment> {
  const out = new Set<LineSegment>()
  for (const [lines, dir] of [[horizontals, "h"], [verticals, "v"]] as const) {
    const pos = (l: LineSegment) => (dir === "h" ? l.y1 : l.x1)
    const span = (l: LineSegment) => (dir === "h" ? `${Math.round(l.x1)}|${Math.round(l.x2)}` : `${Math.round(l.y1)}|${Math.round(l.y2)}`)
    const groups = new Map<string, LineSegment[]>()
    for (const l of lines) if (l.fromFill) { const k = span(l); const g = groups.get(k); if (g) g.push(l); else groups.set(k, [l]) }
    for (const g of groups.values()) {
      if (g.length < GRADIENT_MIN_EDGES) continue
      g.sort((a, b) => pos(a) - pos(b))
      let run = [g[0]]
      const flush = () => { if (run.length >= GRADIENT_MIN_EDGES) for (const l of run) out.add(l) }
      for (let i = 1; i < g.length; i++) {
        if (pos(g[i]) - pos(g[i - 1]) <= GRADIENT_PITCH) run.push(g[i])
        else { flush(); run = [g[i]] }
      }
      flush()
    }
  }
  return out
}

// ─── 짧은 괘선 조각 잇기 ──────────────────────────────

/** 같은 괘선으로 보는 좌표 차 (pt) */
const SHORT_CHAIN_POS_TOL = 0.5
/** 끝이 맞닿았다고 보는 간격 (pt) — 행마다 끊어 그은 실선 조각은 끝 좌표가 같다(부천 예산서 0). 한컴 점선 테두리
 *  (0.5pt 획·0.7pt 간격)를 실선으로 이으면 테두리 "없음" 상자가 1칸 틀이 되어 안쪽 표가 한 단계 더 중첩된다
 *  (rhwp rowbreak-problem-pages 13쪽 발췌 상자 실측) */
const SHORT_CHAIN_GAP = 0.2

/**
 * 짧은 괘선 조각 잇기 — 괘선을 행(열)마다 짧게 끊어 긋는 제작기(지자체 예산 시스템: 재원 "국·균·도·시" 행마다 12pt 세로
 * 조각)는 조각이 MIN_LINE_LENGTH 미만이라 전부 버려져 표 세로선에 48pt 구멍이 나고, 격자가 여러 조각 표·클러스터 표로
 * 쪼개진다(부천 세출예산사업명세서 1쪽: 26x5·10x6·6x5). 같은 좌표에서 끝이 맞닿은 획 조각 사슬에 짧은 조각이 하나라도
 * 끼면 사슬 전체를 한 선으로 잇는다 — 칸 테두리 판정(cell-extract hasVerticalLine)이 선분 하나가 칸 높이 75% 를 덮어야
 * 하므로 긴 조각까지 함께 이어야 병합 행의 세로 테두리가 선다. 짧은 조각이 없는 사슬은 종전대로 둔다(긴 선분끼리의 물리
 * 병합은 셀 배치를 바꾼 실측이 있다 — chainCollinearRules 주석). 채움 경로(배경 사각형 변·글자 윤곽)는 대상이 아니다.
 * 이은 사슬이 여전히 짧으면(체크박스 테두리 같은 장식) 버린다. 호출측(page-blocks)은 칸 클립 격자가 없는 쪽에서만 부른다.
 * 얇은(≤1.5pt) 채움 사각형 괘선은 `chainable` 로 따로 extractLines 끝에서 잇는다 — 채움으로 그은 괘선이라 획 조각과 섞지 않는다.
 */
export function chainShortSegments(longs: LineSegment[], shorts: LineSegment[], dir: "h" | "v", chainable = (l: LineSegment) => !l.fromFill): LineSegment[] {
  if (shorts.length === 0) return longs
  const pos = (l: LineSegment) => (dir === "h" ? l.y1 : l.x1)
  const lo = (l: LineSegment) => (dir === "h" ? l.x1 : l.y1)
  const hi = (l: LineSegment) => (dir === "h" ? l.x2 : l.y2)
  const shortSet = new Set(shorts)
  const all = [...longs.filter(chainable), ...shorts].sort((a, b) => pos(a) - pos(b) || lo(a) - lo(b))
  const absorbed = new Set<LineSegment>()
  const chained: LineSegment[] = []
  const flush = (chain: LineSegment[]) => {
    if (!chain.some(l => shortSet.has(l))) return
    let s = Infinity, e = -Infinity, p = 0, w = 0
    for (const l of chain) { s = Math.min(s, lo(l)); e = Math.max(e, hi(l)); p += pos(l); w = Math.max(w, l.lineWidth) }
    if (e - s < MIN_LINE_LENGTH) return
    p /= chain.length
    for (const l of chain) absorbed.add(l)
    const fill = chain.every(l => l.fromFill) ? { fromFill: true } : {}
    chained.push(dir === "h" ? { x1: s, y1: p, x2: e, y2: p, lineWidth: w, ...fill } : { x1: p, y1: s, x2: p, y2: e, lineWidth: w, ...fill })
  }
  let band: LineSegment[] = []
  const flushBand = () => {
    band.sort((a, b) => lo(a) - lo(b))
    let chain: LineSegment[] = []
    let end = -Infinity
    for (const l of band) {
      if (chain.length && lo(l) > end + SHORT_CHAIN_GAP) { flush(chain); chain = [] }
      chain.push(l)
      end = chain.length === 1 ? hi(l) : Math.max(end, hi(l))
    }
    if (chain.length) flush(chain)
    band = []
  }
  for (const l of all) {
    if (band.length && pos(l) - pos(band[0]) > SHORT_CHAIN_POS_TOL) flushBand()
    band.push(l)
  }
  if (band.length) flushBand()
  if (chained.length === 0) return longs
  return [...longs.filter(l => !absorbed.has(l)), ...chained]
}

// ─── 클립 사각형 → 셀 그리드 선 ──────────────────────

/** 클립 경로의 축 정렬 사각형 (CTM 적용, 페이지 좌표) */
export interface ClipRect { x1: number; y1: number; x2: number; y2: number }

/** 클립 사각형 최소 치수 (pt) — 셀 판정은 clip-cells.ts */
const CLIP_MIN_W = 4
const CLIP_MIN_H = 2

/** 경로 전체 bbox 의 짧은 변이 THIN_FILL_MAX 를 넘는가 — 두꺼운 채움 영역(칸 음영)과 채움으로 그은 얇은 괘선을 가른다 */
function thickPath(path: Array<{ x1: number; y1: number; x2: number; y2: number }>): boolean {
  if (!path.length) return false
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const s of path) {
    x1 = Math.min(x1, s.x1, s.x2); x2 = Math.max(x2, s.x1, s.x2)
    y1 = Math.min(y1, s.y1, s.y2); y2 = Math.max(y2, s.y1, s.y2)
  }
  return Math.min(x2 - x1, y2 - y1) > THIN_FILL_MAX
}

/** 현재 경로가 축 정렬 사각형(3~5 세그먼트, 전부 수평/수직)이면 bbox 를 등록 */
function captureClipRect(path: Array<{ x1: number; y1: number; x2: number; y2: number }>, out: ClipRect[], minW = CLIP_MIN_W, minH = CLIP_MIN_H): void {
  if (path.length < 3 || path.length > 5) return
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const s of path) {
    const dx = Math.abs(s.x2 - s.x1), dy = Math.abs(s.y2 - s.y1)
    if (dx > ORIENTATION_TOL && dy > ORIENTATION_TOL) return // 사선/곡선 클립
    x1 = Math.min(x1, s.x1, s.x2); x2 = Math.max(x2, s.x1, s.x2)
    y1 = Math.min(y1, s.y1, s.y2); y2 = Math.max(y2, s.y1, s.y2)
  }
  if (x2 - x1 < minW || y2 - y1 < minH) return
  out.push({ x1, y1, x2, y2 })
}



function classifyAndAdd(
  seg: { x1: number; y1: number; x2: number; y2: number },
  lineWidth: number,
  horizontals: LineSegment[],
  verticals: LineSegment[],
  fromFill = false,
  short?: { h: LineSegment[]; v: LineSegment[] },
) {
  const dx = Math.abs(seg.x2 - seg.x1)
  const dy = Math.abs(seg.y2 - seg.y1)
  const length = Math.sqrt(dx * dx + dy * dy)

  if (length < MIN_LINE_LENGTH) {
    // 짧은 획 조각은 사슬 잇기 후보로만 (chainShortSegments) — 기울어진 조각·점은 제외
    if (!short || length <= 0) return
    if (dy <= ORIENTATION_TOL && dx > dy) {
      const y = (seg.y1 + seg.y2) / 2
      short.h.push({ x1: Math.min(seg.x1, seg.x2), y1: y, x2: Math.max(seg.x1, seg.x2), y2: y, lineWidth, fromFill })
    } else if (dx <= ORIENTATION_TOL && dy > dx) {
      const x = (seg.x1 + seg.x2) / 2
      short.v.push({ x1: x, y1: Math.min(seg.y1, seg.y2), x2: x, y2: Math.max(seg.y1, seg.y2), lineWidth, fromFill })
    }
    return
  }

  if (dy <= ORIENTATION_TOL) {
    const y = (seg.y1 + seg.y2) / 2
    const x1 = Math.min(seg.x1, seg.x2)
    const x2 = Math.max(seg.x1, seg.x2)
    horizontals.push({ x1, y1: y, x2, y2: y, lineWidth, fromFill })
  } else if (dx <= ORIENTATION_TOL) {
    const x = (seg.x1 + seg.x2) / 2
    const y1 = Math.min(seg.y1, seg.y2)
    const y2 = Math.max(seg.y1, seg.y2)
    verticals.push({ x1: x, y1, x2: x, y2, lineWidth, fromFill })
  }
}

// ─── 선 전처리 파이프라인 (ODL LinesPreprocessingConsumer 포팅) ──

/**
 * 선 전처리: 굵은 선 필터 → 음영 스택 제거 → 근접 선 병합 → 장식선 필터링
 * ODL의 LinesPreprocessingConsumer가 하는 핵심 로직.
 */
export function preprocessLines(
  horizontals: LineSegment[],
  verticals: LineSegment[],
  nonRules?: Set<LineSegment>,
): { horizontals: LineSegment[]; verticals: LineSegment[] } {
  // 1. 굵은 선 필터링 (배경 채움 사각형, 장식 테두리 등)
  let h = horizontals.filter(l => l.lineWidth <= MAX_LINE_WIDTH)
  let v = verticals.filter(l => l.lineWidth <= MAX_LINE_WIDTH)

  // 1.5. 음영/그라디언트 스택 제거 — 근접 병합 전에 해야 실제 괘선을 삼키지 않음
  h = dropShadingStacks(h, "h")
  v = dropShadingStacks(v, "v")

  // 2. 근접 평행 선 병합 (인쇄 잔상, 이중선)
  h = mergeParallelLines(h, "h", nonRules, v)
  v = mergeParallelLines(v, "v", nonRules)

  // 보이는 획과 합쳐지지 않은 흰 윤곽이 보이는 세로·가로선을 둘 이상 가로지르면 행 배경 — 괘선이 아님
  if (nonRules) {
    const visH = h.filter(l => !nonRules.has(l)), visV = v.filter(l => !nonRules.has(l))
    const crossH = (w: LineSegment) => visV.filter(c => c.x1 > w.x1 + 1 && c.x1 < w.x2 - 1 && Math.min(c.y1, c.y2) < w.y1 - 2 && Math.max(c.y1, c.y2) > w.y1 + 2).length
    const crossV = (w: LineSegment) => visH.filter(c => c.y1 > Math.min(w.y1, w.y2) + 1 && c.y1 < Math.max(w.y1, w.y2) - 1 && Math.min(c.x1, c.x2) < w.x1 - 2 && Math.max(c.x1, c.x2) > w.x1 + 2).length
    h = h.filter(l => !(WHITE_EDGES.has(l) && nonRules.has(l) && crossH(l) >= 2))
    v = v.filter(l => !(WHITE_EDGES.has(l) && nonRules.has(l) && crossV(l) >= 2))
  }

  return { horizontals: h, verticals: v }
}

// ─── 음영 스택 필터 ───────────────────────────────────

/** 음영 스택 판정: 같은 범위 평행선의 연속 간격이 이 값 미만 (실제 괘선 행 높이는 6pt+) */
const STACK_GAP = 2
/** 음영 스택 최소 줄 수 — 괘선 이중 인쇄(2줄)와 구분 */
const STACK_MIN_LINES = 6

/**
 * 음영/그라디언트 스택 제거 — 한컴 PDF는 글상자 배경 그라디언트를 같은 범위의
 * 가는 평행선 수십 개(0.5pt 간격)로 그린다. 이대로 두면 근접 평행 선 병합이
 * 스택과 함께 주변의 실제 상하 테두리까지 연쇄 흡수해 박스 괘선이 소실된다.
 */
function dropShadingStacks(lines: LineSegment[], dir: "h" | "v"): LineSegment[] {
  if (lines.length < STACK_MIN_LINES) return lines

  // 같은 (시작~끝) 범위끼리 그룹 — 스택은 같은 그리기 루프 산물이라 좌표가 동일
  const groups = new Map<string, LineSegment[]>()
  for (const l of lines) {
    const key = dir === "h"
      ? `${Math.round(l.x1)}:${Math.round(l.x2)}`
      : `${Math.round(l.y1)}:${Math.round(l.y2)}`
    const arr = groups.get(key)
    if (arr) arr.push(l)
    else groups.set(key, [l])
  }

  const dropped = new Set<LineSegment>()
  const coord = (l: LineSegment): number => (dir === "h" ? l.y1 : l.x1)
  for (const group of groups.values()) {
    if (group.length < STACK_MIN_LINES) continue
    group.sort((a, b) => coord(a) - coord(b))
    let runStart = 0
    for (let i = 1; i <= group.length; i++) {
      const gap = i < group.length ? coord(group[i]) - coord(group[i - 1]) : Infinity
      if (gap < STACK_GAP) continue
      if (i - runStart >= STACK_MIN_LINES) {
        // 말단 트리밍 — 스택은 같은 그리기 루프 산물이라 lineWidth·줄간격(pitch)이
        // 균일하다. 지배 폭과 다르거나 내부 pitch보다 크게 벌어진 말단 줄은
        // 플러시(패딩 0) 글상자의 실제 상하 테두리이므로 스택과 함께 삼키지 않는다.
        let s = runStart
        let e = i - 1
        const wKey = (l: LineSegment): number => Math.round(l.lineWidth * 100)
        const wCount = new Map<number, number>()
        for (let j = s; j <= e; j++) wCount.set(wKey(group[j]), (wCount.get(wKey(group[j])) ?? 0) + 1)
        let domW = 0
        let domN = 0
        for (const [w, n] of wCount) if (n > domN) { domW = w; domN = n }
        const pitches: number[] = []
        for (let j = s + 1; j <= e; j++) pitches.push(coord(group[j]) - coord(group[j - 1]))
        pitches.sort((a, b) => a - b)
        const medPitch = pitches[Math.floor(pitches.length / 2)] ?? 0
        // 스택 본체가 fill 유래(그라디언트)면, stroke 로 그은 말단(글상자 실 테두리)은
        // fromFill 이 달라, 스테일 폭이 우연히 스택과 같아도 트리밍해 보존한다 (pline-3)
        let fillN = 0
        for (let j = s; j <= e; j++) if (group[j].fromFill) fillN++
        const stackIsFill = fillN * 2 > (e - s + 1)
        const edgeAlien = (j: number, inwardGap: number): boolean =>
          (stackIsFill && !group[j].fromFill)
          || wKey(group[j]) !== domW || (medPitch > 0 && inwardGap > medPitch * 1.8)
        while (e - s + 1 >= STACK_MIN_LINES) {
          if (edgeAlien(s, coord(group[s + 1]) - coord(group[s]))) { s++; continue }
          if (edgeAlien(e, coord(group[e]) - coord(group[e - 1]))) { e--; continue }
          break
        }
        if (e - s + 1 >= STACK_MIN_LINES) {
          for (let j = s; j <= e; j++) dropped.add(group[j])
        }
      }
      runStart = i
    }
  }
  return dropped.size ? lines.filter(l => !dropped.has(l)) : lines
}

// ─── 개방 변 표 테두리 합성 ──────────────────────────

/** 수평 괘선 끝점 정렬 그룹 허용 오차 (pt) */
const EDGE_ALIGN_TOL = 3
/** 합성 최소 괘선 수 (3줄 = 2행 이상) */
const EDGE_MIN_RULES = 3
/** 그룹 y-스팬 최소 (2행 × 최소 행 높이) — 장식 겹줄 배제 */
const EDGE_MIN_SPAN = 12
/** 내부 수직선 판정: 변에서 이만큼 안쪽 (table-grid MIN_COL_WIDTH와 동일) */
const EDGE_INSET = 15
/** 기존 수직선이 이 거리 안에 있으면 그 변은 이미 닫힌 것 */
const EDGE_NEAR = 10
/** 선 교차 판정 여유 (table-grid CONNECT_TOL과 동일) */
const EDGE_CONNECT_TOL = 5
/** 상하 스택 표 분할: 그룹 내 세로 간격이 중앙값의 이 배를 넘으면 표 경계로 보고 쪼갬 */
const EDGE_YGAP_SPLIT_K = 2.5
/** 상하 스택 표 분할: 다리 없는 띠의 위아래 괘선이 묶음 가는 선의 이 배 이상 굵으면 두 표의 바깥 테두리로 보고 쪼갬 */
const EDGE_FRAME_WIDTH_K = 1.5
/** y-간격 분할 절대 하한(pt) — 이중괘선 중앙값 붕괴 시 정상 행간을 표 경계로 오인하지 않게 */
const EDGE_YGAP_ABS_MIN = 30
/** 체인 뷰: 같은 논리 괘선으로 묶는 y 허용 오차 (pt) */
const CHAIN_Y_TOL = 1.5
/** 체인 뷰: 콜리니어 세그먼트 연결 최대 간격 (pt) */
const CHAIN_GAP = 3

/**
 * 체인 뷰 — 같은 y의 콜리니어 세그먼트(셀 단위로 쪼개 그은 괘선)를 논리
 * 괘선 하나로 잇는다. closeOpenTableEdges의 끝점 정렬 판정 전용이며 물리
 * 수평선은 수정하지 않는다 (물리 병합은 셀 배치 변질 실측으로 폐기, 9차).
 * 근접 평행 겹줄(장식 이중선)도 한 논리 괘선으로 흡수된다.
 */
export function chainCollinearRules(horizontals: LineSegment[]): LineSegment[] {
  if (horizontals.length <= 1) return horizontals
  const sorted = [...horizontals].sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
  const rules: LineSegment[] = []
  let bandStart = 0
  const flushBand = (end: number) => {
    const band = sorted.slice(bandStart, end).sort((a, b) => a.x1 - b.x1)
    let cur = { ...band[0] }
    for (let i = 1; i < band.length; i++) {
      const seg = band[i]
      if (seg.x1 - cur.x2 <= CHAIN_GAP) {
        if (seg.x2 > cur.x2) cur.x2 = seg.x2
        if (seg.lineWidth > cur.lineWidth) cur.lineWidth = seg.lineWidth
      } else {
        rules.push(cur)
        cur = { ...seg }
      }
    }
    rules.push(cur)
  }
  for (let i = 1; i <= sorted.length; i++) {
    if (i === sorted.length || sorted[i].y1 - sorted[bandStart].y1 > CHAIN_Y_TOL) {
      flushBand(i)
      bandStart = i
    }
  }
  return rules
}

/**
 * 개방 변 표 테두리 합성 — 한국 행정문서 표는 좌/우 바깥 테두리를 생략하는
 * 스타일이 흔하다 (수평 괘선은 전폭으로 긋고 수직선은 내부 구분선만).
 * 교차점(Vertex) 기반 그리드 구성은 수직선 없는 변의 열을 통째로 잃으므로,
 * 끝점이 정렬된 수평 괘선 묶음(≥3줄)에 그 묶음 괘선 2개 이상과 교차하는 내부
 * 수직선이 실존할 때에 한해 끝점 x에 가상 수직 테두리를 합성해 그리드를 닫는다.
 * 판정은 체인 뷰(콜리니어 세그먼트를 이은 논리 괘선) 기준 — 셀 단위로 쪼개
 * 그은 중간 괘선도 끝점 정렬 그룹에 합류한다.
 *
 * 전역 끝점 그룹핑이라 폭이 비슷한 표가 위아래로 쌓인 페이지에선 그룹 하나로
 * 뭉쳐 y-범위가 넓어지고, 가장자리에 이미 수직선이 있는 경우가 많아 발동이
 * 보수적이다 — 의도된 안전 특성 (컴포넌트 단위 정밀화는 실측에서 demote 연쇄
 * 부작용으로 보류, 9차 세션 기록 참조).
 */
export function closeOpenTableEdges(
  horizontals: LineSegment[],
  verticals: LineSegment[],
  /** 변 근처 세로선이 다른 상자의 변일 때도 표 변을 닫는다 — 래스터를 돌리지 않은 OCR 쪽만 */
  fillPartialEdges = false,
): LineSegment[] {
  if (horizontals.length < EDGE_MIN_RULES) return verticals

  // 1) 끝점 정렬 그룹핑 (x1·x2 모두 근접) — 체인 뷰의 논리 괘선 기준
  const groups: LineSegment[][] = []
  for (const hl of chainCollinearRules(horizontals)) {
    let placed = false
    for (const g of groups) {
      if (Math.abs(g[0].x1 - hl.x1) <= EDGE_ALIGN_TOL && Math.abs(g[0].x2 - hl.x2) <= EDGE_ALIGN_TOL) {
        g.push(hl)
        placed = true
        break
      }
    }
    if (!placed) groups.push([hl])
  }

  // 1b) y-간격 상한 분할 — 폭이 같아 한 그룹에 묶인 상하 스택 표를, 표 사이의 큰 세로
  //     간격에서 쪼갠다(사이 본문을 관통하는 가상 테두리 용접 방지). 간격이 중앙값의
  //     EDGE_YGAP_SPLIT_K배를 넘고 양쪽이 각각 최소 괘선 수를 만족할 때만 분할하므로,
  //     행 간격이 균일한 연속 단일 표에는 발동하지 않는다(무회귀).
  const splitGroups: LineSegment[][] = []
  /** 표 사이로 가른 띠 — 다른 묶음도 이 띠를 넘어 변을 합성하지 않는다 */
  const cuts: Array<{ yLo: number; yHi: number; x1: number; x2: number }> = []
  for (const g of groups) {
    const sorted = [...g].sort((a, b) => a.y1 - b.y1)
    const gaps: number[] = []
    for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i].y1 - sorted[i - 1].y1)
    const median = gaps.length ? [...gaps].sort((a, b) => a - b)[gaps.length >> 1] : 0
    const threshold = median * EDGE_YGAP_SPLIT_K
    // 표마다 위·머리 아래·바닥 괘선만 그은 통계표는 본문 행 간격이 표 사이 간격보다 커 중앙값으로 못 가른다(1인당 지역내총생산
    // 만원 표 / 달러 표, 사이에 제목·단위 줄). 표 바깥 테두리만 굵고 안쪽 선은 가늘다 — 다리 없는 띠 양쪽이 각각 "굵은 테두리 ·
    // 가는 안쪽 선 · 굵은 테두리" 한 벌이면 표 사이다. 굵기가 들쭉날쭉한 스캔 서식(안쪽에도 굵은 선)은 걸리지 않는다
    const thin = minOf(sorted.map(l => l.lineWidth))
    const frame = (l: LineSegment) => thin > 0 && l.lineWidth >= thin * EDGE_FRAME_WIDTH_K
    /** sorted[from..] 이 굵은 선으로 시작해 가는 선들 뒤 굵은 선으로 닫히면 그 끝 번호 */
    const frameEnd = (from: number, step: 1 | -1) => {
      if (!frame(sorted[from])) return -1
      for (let j = from + step; j >= 0 && j < sorted.length; j += step) if (frame(sorted[j])) return Math.abs(j - from) >= EDGE_MIN_RULES - 1 ? j : -1
      return -1
    }
    let cur: LineSegment[] = sorted.length ? [sorted[0]] : []
    for (let i = 1; i < sorted.length; i++) {
      const yLo = sorted[i - 1].y1, yHi = sorted[i].y1
      const gap = yHi - yLo
      // 밴드 아래 행 수직선(위 끝이 밴드 하단에 닿음)과 위 행 수직선(아래 끝이 밴드 상단에
      // 닿음)이 같은 x 로 다리를 놓으면, 이 간격은 표 사이가 아니라 표 내부 병합 큰 행이므로
      // 분할하지 않는다 — 정당한 개방변 표를 두 표로 절단하던 회귀 방지 (pline-1).
      // 밴드 y구간을 관통하는 수직선(병합 셀 좌우변·내부 구분선)이 있으면 표 내부 병합 큰
      // 행이므로 분할하지 않는다. 표 사이 프로즈에는 관통 수직선이 없다 — 두 별개 표는 각자
      // 내부에서만 수직선이 끝나므로, 두 표 용접 방지(원 #3)와 양립한다 (pline-1).
      // 관통 수직선은 이 표의 가로 범위(밴드를 사이에 둔 괘선들의 x-구간) 안에 있어야
      // 다리로 인정한다 — 페이지 어디든 있는 무관한 수직선(좌측 여백선·변경바)이 정당한 표
      // 분할을 죽여 별개 표를 용접하던 것 방지 (pline-2: verticals 전역 스캔 over-reach).
      const gx1 = Math.min(sorted[i - 1].x1, sorted[i].x1)
      const gx2 = Math.max(sorted[i - 1].x2, sorted[i].x2)
      const bridged = verticals.some(vl =>
        vl.y1 <= yLo + EDGE_NEAR && vl.y2 >= yHi - EDGE_NEAR &&
        vl.x1 >= gx1 - EDGE_CONNECT_TOL && vl.x1 <= gx2 + EDGE_CONNECT_TOL)
      const between = gap > threshold || frameEnd(i - 1, -1) >= 0 && frameEnd(i, 1) >= 0
      if (median > 0 && between && gap > EDGE_YGAP_ABS_MIN && !bridged
          && cur.length >= EDGE_MIN_RULES && sorted.length - i >= EDGE_MIN_RULES) {
        splitGroups.push(cur)
        cur = []
        cuts.push({ yLo, yHi, x1: gx1, x2: gx2 })
      }
      cur.push(sorted[i])
    }
    if (cur.length) splitGroups.push(cur)
  }
  // 한 묶음이 표 사이로 가른 띠는 겹쳐 놓인 다른 묶음도 가른다 — 첫 열이 열린 안쪽 괘선 묶음은 아래 표 몫이 두 줄뿐이라 제 간격만으로는
  // 못 갈라, 그 묶음의 합성 변이 위아래 두 표를 한 격자로 용접했다(고용 동향 교육·보건복지 가입자 표: 바깥 전폭 괘선 묶음은 갈림)
  if (cuts.length) {
    const parts: LineSegment[][] = []
    for (const g of splitGroups) {
      const gx1 = minOf(g.map(l => l.x1)), gx2 = maxOf(g.map(l => l.x2))
      const own = cuts.filter(c => Math.min(c.x2, gx2) - Math.max(c.x1, gx1) >= (gx2 - gx1) * 0.5)
      let cur: LineSegment[] = []
      for (const l of g) {
        const prev = cur[cur.length - 1]
        if (prev && own.some(c => prev.y1 <= c.yLo + EDGE_CONNECT_TOL && l.y1 >= c.yHi - EDGE_CONNECT_TOL)) { parts.push(cur); cur = [] }
        cur.push(l)
      }
      if (cur.length) parts.push(cur)
    }
    splitGroups.length = 0
    pushAll(splitGroups, parts)
  }

  const synthesized: LineSegment[] = []
  for (const g of splitGroups) {
    if (g.length < EDGE_MIN_RULES) continue
    let yMin = Infinity, yMax = -Infinity, x1 = 0, x2 = 0
    for (const hl of g) {
      if (hl.y1 < yMin) yMin = hl.y1
      if (hl.y1 > yMax) yMax = hl.y1
      x1 += hl.x1
      x2 += hl.x2
    }
    x1 /= g.length
    x2 /= g.length
    if (yMax - yMin < EDGE_MIN_SPAN) continue

    // 2) 내부 수직선 실존 확인 — 그룹 괘선 2개 이상과 교차해야 표 기하
    const crossCount = (v: LineSegment) => {
      let n = 0
      for (const hl of g) {
        if (v.x1 >= hl.x1 - EDGE_CONNECT_TOL && v.x1 <= hl.x2 + EDGE_CONNECT_TOL &&
            hl.y1 >= v.y1 - EDGE_CONNECT_TOL && hl.y1 <= v.y2 + EDGE_CONNECT_TOL) n++
      }
      return n
    }
    const hasInterior = verticals.some(v =>
      v.x1 > x1 + EDGE_INSET && v.x1 < x2 - EDGE_INSET && crossCount(v) >= 2)
    if (!hasInterior) continue

    // 3) 변마다 근처에 기존 수직선이 없으면 가상 테두리 합성
    for (const edgeX of [x1, x2]) {
      const nearEdge = (v: LineSegment) =>
        Math.abs(v.x1 - edgeX) <= EDGE_NEAR &&
        v.y1 <= yMax + EDGE_CONNECT_TOL && v.y2 >= yMin - EDGE_CONNECT_TOL
      if (!fillPartialEdges && verticals.some(nearEdge)) continue
      const near = fillPartialEdges ? verticals.filter(nearEdge) : []
      if (!near.length) {
        synthesized.push({ x1: edgeX, y1: yMin, x2: edgeX, y2: yMax, lineWidth: 0.5 })
        continue
      }
      // 변 근처 세로선이 안쪽 세로선과 높이가 하나도 겹치지 않으면 그 세로선은 다른 상자의 변이다 — 그 안쪽 세로선 높이만큼 변을 닫는다.
      // 서식 맨 위 "접수번호" 상자가 본문 표와 같은 폭이라 한 괘선 묶음에 들고, 그 세로변이 본문 표의 열린 왼쪽 변을 닫은 것으로 쳐져
      // 행 머리 열("전에 살던 곳")이 격자 밖 글로 빠져 표 뒤에 나왔다. 이어 그을 변은 이미 있는 세로선 자리에(괘선 끝점 평균은 조금 어긋난다)
      const nearX = near.reduce((n, v) => n + v.x1, 0) / near.length
      const spans = verticals
        .filter(v => v.x1 > x1 + EDGE_INSET && v.x1 < x2 - EDGE_INSET && crossCount(v) >= 2 &&
          !near.some(n => Math.min(n.y2, v.y2) - Math.max(n.y1, v.y1) > EDGE_CONNECT_TOL))
        .map(v => [Math.max(yMin, v.y1), Math.min(yMax, v.y2)] as const)
        .sort((p, q) => p[0] - q[0])
      // 그 세로선이 안쪽 세로선 높이 사이에 끼어 있으면(위아래로 쌓인 표마다 머리 행만 양옆이 닫힌 묶음) 텍스트층과 같게 둔다
      if (!spans.length) continue
      const spanLo = spans[0][0], spanHi = spans.reduce((hi, sp) => Math.max(hi, sp[1]), -Infinity)
      if (near.some(n => n.y1 < spanHi - EDGE_CONNECT_TOL && n.y2 > spanLo + EDGE_CONNECT_TOL)) continue
      let open: [number, number] | null = null
      for (const [a, b] of [...spans, [Infinity, Infinity] as const]) {
        if (open && a <= open[1] + EDGE_CONNECT_TOL) { open[1] = Math.max(open[1], b); continue }
        // 가로 괘선 셋(두 행) 이상이 있는 띠만 표 몸통으로 본다 — 한 행 띠는 아래위 다른 상자(처리 절차 띠, 조직도 연결선)와 한 격자로 붙었다.
        // 행 사이 괘선은 행 머리 열에서 끊겨 묶음(전폭 괘선)에 안 들 수 있어 묶음 밖 괘선도 센다
        const body = open && new Set(horizontals
          .filter(hl => hl.y1 >= open![0] - EDGE_CONNECT_TOL && hl.y1 <= open![1] + EDGE_CONNECT_TOL && hl.x2 > x1 + EDGE_INSET && hl.x1 < x2 - EDGE_INSET)
          .map(hl => Math.round(hl.y1 / EDGE_CONNECT_TOL))).size >= EDGE_MIN_RULES
        if (open && body && open[1] - open[0] >= EDGE_MIN_SPAN) synthesized.push({ x1: nearX, y1: open[0], x2: nearX, y2: open[1], lineWidth: 0.5 })
        open = [a, b]
      }
    }
  }

  return synthesized.length ? [...verticals, ...synthesized] : verticals
}

/** 흰 채움·흰 획 윤곽 — 흰 바탕에 보이지 않는 변(nonRules 가운데 흰 것) */
const WHITE_EDGES = new WeakSet<LineSegment>()
/** 흰 채움으로 그린 보이지 않는 윤곽인가 (선 격자 칸 변 보임 판정, cell-extract) */
export const isWhiteFillEdge = (l: LineSegment): boolean => !!l.fromFill && WHITE_EDGES.has(l)

/**
 * 근접 평행 선 병합 — 같은 방향의 가까운 선을 하나로 합침.
 * 이중선, 인쇄 잔상, PDF 렌더링 미세 차이로 인한 중복 선 제거.
 */
function mergeParallelLines(lines: LineSegment[], dir: "h" | "v", nonRules?: Set<LineSegment>, perp?: LineSegment[]): LineSegment[] {
  if (lines.length <= 1) return lines

  // 수평선: y로 정렬, 수직선: x로 정렬
  const sorted = [...lines].sort((a, b) => {
    const posA = dir === "h" ? a.y1 : a.x1
    const posB = dir === "h" ? b.y1 : b.x1
    if (Math.abs(posA - posB) > 0.1) return posA - posB
    // 같은 위치면 시작 좌표로
    return dir === "h" ? (a.x1 - b.x1) : (a.y1 - b.y1)
  })

  const MERGE_TOL = 3 // 3pt 이내 평행 선 병합

  const result: LineSegment[] = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    const prev = result[result.length - 1]
    const curr = sorted[i]

    const prevPos = dir === "h" ? prev.y1 : prev.x1
    const currPos = dir === "h" ? curr.y1 : curr.x1

    if (Math.abs(prevPos - currPos) <= MERGE_TOL) {
      // 범위가 겹치는지 확인
      const prevStart = dir === "h" ? prev.x1 : prev.y1
      const prevEnd = dir === "h" ? prev.x2 : prev.y2
      const currStart = dir === "h" ? curr.x1 : curr.y1
      const currEnd = dir === "h" ? curr.x2 : curr.y2

      const overlap = Math.min(prevEnd, currEnd) - Math.max(prevStart, currStart)
      const minLen = Math.min(prevEnd - prevStart, currEnd - currStart)

      if (overlap > minLen * 0.3) {
        // A visible stroke sharing a background edge remains visible after merging.
        const bgPrev = !!nonRules?.has(prev) && !nonRules.has(curr), bgCurr = !!nonRules?.has(curr) && !nonRules.has(prev)
        const whPrev = bgPrev && WHITE_EDGES.has(prev), whCurr = bgCurr && WHITE_EDGES.has(curr)
        if (bgPrev) nonRules!.delete(prev)
        // 흰 윤곽이 보이는 가로 획보다 길게 뻗어 그 바깥에서 보이는 세로선을 둘 이상 지나면 행 배경이 넓은 것 —
        // 합쳐도 보이는 획 범위만(들여쓰기 빈 열까지 괘선이 늘어나지 않게)
        const clip = (w: LineSegment, o: LineSegment) => {
          if (dir !== "h" || !perp) return false
          let n = 0
          for (const c of perp) {
            if (nonRules!.has(c) || Math.min(c.y1, c.y2) >= w.y1 - 2 || Math.max(c.y1, c.y2) <= w.y1 + 2) continue
            if ((c.x1 > w.x1 + 1 && c.x1 < o.x1 - 1) || (c.x1 > o.x2 + 1 && c.x1 < w.x2 - 1)) n++
          }
          return n >= 2
        }
        if (whPrev && clip(prev, curr)) {
          prev.x1 = curr.x1; prev.x2 = curr.x2; prev.y1 = prev.y2 = curr.y1
          prev.lineWidth = curr.lineWidth
          continue
        }
        if (whCurr && clip(curr, prev)) continue
        // 병합: 범위 확장, lineWidth는 최대값 유지
        if (dir === "h") {
          prev.x1 = Math.min(prev.x1, curr.x1)
          prev.x2 = Math.max(prev.x2, curr.x2)
          prev.y1 = (prev.y1 + curr.y1) / 2
          prev.y2 = prev.y1
        } else {
          prev.y1 = Math.min(prev.y1, curr.y1)
          prev.y2 = Math.max(prev.y2, curr.y2)
          prev.x1 = (prev.x1 + curr.x1) / 2
          prev.x2 = prev.x1
        }
        prev.lineWidth = Math.max(prev.lineWidth, curr.lineWidth)
        continue
      }
    }
    result.push(curr)
  }
  return result
}

// ─── 페이지 경계(클립) 선 필터링 ──────────────────────

export function filterPageBorderLines(
  horizontals: LineSegment[],
  verticals: LineSegment[],
  pageWidth: number,
  pageHeight: number,
): { horizontals: LineSegment[]; verticals: LineSegment[] } {
  const margin = 5
  return {
    horizontals: horizontals.filter(l =>
      !(Math.abs(l.y1) < margin || Math.abs(l.y1 - pageHeight) < margin) ||
      (l.x2 - l.x1) < pageWidth * 0.9
    ),
    verticals: verticals.filter(l =>
      !(Math.abs(l.x1) < margin || Math.abs(l.x1 - pageWidth) < margin) ||
      (l.y2 - l.y1) < pageHeight * 0.9
    ),
  }
}
