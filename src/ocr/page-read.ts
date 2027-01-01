/**
 * 쪽 하나 읽기 (engine.ts recognizePage 의 본체): 검출 상자를 인식 작업으로 나누고, 읽은 글을 골라 기호를 되살리고, 수상한 상자를 다시 읽는다.
 * 인식은 엔진이 넘긴 ask 로만 한다. 문턱값은 engine-params.ts, 줄·행 표지는 row-marks.ts, 숫자 다시 읽기 판정은 number-reread.ts
 */

import type { OcrChar, OcrLineCandidate } from "../types.js"
import { bandBoxes, type Box, splitBoxAtCellRules, splitBoxAtRowRules } from "./crop.js"
import { type CharScore, joinChars, lineChars, median } from "./engine-decode.js"
import { above, DET_MAX_BOXES, DET_MIN_SIZE, FLIP_MIN_BOXES, FLIP_WIDE_RATIO, KEEP_MARGIN, LEADER_CONTEXT, LEADER_MIN_DOTS, type LeaderLine, type LineJob, LOW_MARK_SCORE, MARK_GLYPH, MIN_INK_RATIO, MULTI_LINE_RATIO, NUMBER_STRETCH, type OcrItem, type OcrPageStats, type OcrTuning, ORIENT_GAIN, ORIENT_MIN_TALL, ORIENT_MIN_CONF, ORIENT_SAMPLE, ORIENT_TALL_OVER_WIDE, RETRY_SCORE, ROTATE_RATIO, SOLE_BAND_RATIO, STACK_WORD_GAP, TALL_LINE_RATIO, TALL_LINE_SCORE, TALL_RATIO, WEAK_LINE_SCORE } from "./engine-params.js"
import { type FractionAsk, type FractionRead, fractionAsks, fractionText, sameSpot } from "./fractions.js"
import { restoreGlyphs, ringAsks, ringGlyph, type RingRead, trimInklessEnds } from "./glyph-restore.js"
import { arrowGlyph, edgeTrim, grayCrop, inkBounds, type InkStats, inkStats, leaderRuns, leadingBullet, leadingRing, leadingTriangle, splitRowBands, stackedGlyphBands, tallInkCount, tallInkRuns, valleyBands } from "./line-split.js"
import { badThousands, DECIMAL_PAIR, NUMBER_PAIR, rereadDecimalPair, rereadNumberText, singleNumberText } from "./number-reread.js"
import { dropNestedFragments, isDotFragment, joinLeaderItems, restoreBulletItems, restoreSymbols } from "./postprocess.js"
import { closingParens, footerInkBox, joinGapLeaders, midBlankRow, placeholderSquares, rowHeadBoxes, rowHeadDashes, rowTailBoxes, tocPageNumber, valleyRow } from "./row-marks.js"
import { findOcrTextGaps, type LetterGaps, measureLetterGaps, rememberOcrTextGaps, spaceItem, wordSpaces } from "./text-gaps.js"

/** 쪽 하나를 읽는 동안: limit 은 받아들일 신뢰도 오차(0 이면 CPU 로만), slack 은 지금까지 읽은 것의 오차 상한(engine-params above) */
export interface Reading { limit: number; slack: number; each: Map<number, number> }
/** 줄 하나를 읽은 결과 — stepPx 는 CTC 시점 하나가 덮는 원본 픽셀 폭 */
export interface LineRead { text: string; confidence: number; steps: number[]; stepPx: number; candidates?: OcrLineCandidate[]; charScores?: CharScore[] }
export type CellRule = { x1: number; y1: number; y2: number; thicknessPx: number }
export type RowRule = { x1: number; x2: number; y1: number; thicknessPx: number }

type Ask = (jobs: LineJob[], nBest?: number, nAlternatives?: number) => Promise<Array<LineRead | null>>
type Best = LineRead & { job: LineJob }

/** 키 큰 잉크 덩어리(tallInkCount)로 세어지는 글자: 점·쉼표·따옴표·붙임표 말고 전부 */
export const tallCh = (c: string) => !/[\s.,:;\u00b7\u2026'"\u2018-\u201d`\-_~]/.test(c)
const hangul = (text: string) => (text.match(/[가-힣]/g) ?? []).length
const squash = (text: string) => text.replace(/\s/g, "")
const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0
/** 두 상자가 겹친 넓이 */
export const shared = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
/** 상자를 빈 행 [시작, 끝) 의 위아래로 가른다 */
const halves = (b: Box, [from, to]: [number, number]): Box[] => [{ ...b, h: from }, { ...b, y: b.y + to, h: b.h - to }]
const isInk = ({ darkInk, threshold }: InkStats) => (v: number) => v <= threshold === darkInk

/** 리더 점 무리 가장자리에 걸친 점·쌍점 조각은 리더의 일부다("행정지원국 : … 419", "추진방향· … 7") */
const LEADER_TAIL = /[\s.:\u00b7\u2022\u2024\u2025\u2026\u2219\u22c5\u318d]+$/u
const LEADER_HEAD = /^[\s.:\u00b7\u2022\u2024\u2025\u2026\u2219\u22c5\u318d]+/u
/** 쪽 번호 꼴 */
const PAGE_NUMBER = /^[-\u2013\u2014]?\s*(?:\d{1,4}|[ivxIVXⅰ-ⅹⅠ-Ⅹ]{1,4})\s*[-\u2013\u2014]?$/
/**
 * 글머리 기호를 모델이 잘못 읽는 글자 — 그 글자 자리에 있을 때만 바꾼다. ◎ 는 "O" 로 읽은 자리만(장식 아이콘에 끼워 넣지 않게, 1° 기울인 함평
 * 목차에서는 ©). □·▣ 는 모델이 내지 않고 빠뜨리기만 한다. 마름모는 사전 밖이라 다른 기호(√ 등)로, ❐ 는 자모 ㅁ 으로 읽는다
 */
const MISREAD: Partial<Record<string, RegExp>> = {
  "◎": /^[Oo0○©]/, "□": /(?!)/, "▣": /(?!)/, "‣": /^→/, "❐": /^[ㅁ口]/, "❏": /^[ㅁ口]/,
  "◆": /^[\p{S}\p{P}]/u, "◇": /^[\p{S}\p{P}]/u, "◈": /^[\p{S}\p{P}]/u,
}

/** 줄 상자를 읽을 작업 — 위아래 이웃 줄 끝자락·좌우 상자 테두리를 배경으로 지운 crop 과 그대로를 한 그룹으로 */
export function lineJobs(box: Box, group: number, gray: Uint8Array, ink: InkStats, tuning: Readonly<OcrTuning>): LineJob[] {
  // 인식기가 끝자락을 받침·"|" 로 읽는다(line-split edgeTrim). 박스를 줄이면 입력 배율이 바뀌어 가운뎃점이 "•" 로 커 보였다 — 좌표는 그대로 둔다.
  // 끝자락이 글자 획과 붙었거나 조각 없이도 흔들리는 줄(아이콘·로고 칸)은 지우기가 오히려 틀리게 해서 신뢰도가 높은 쪽을 쓴다
  const trim = tuning.trimEdges ? edgeTrim(gray, box.w, box.h, ink) : null, plain: LineJob = { box, rot: 0, group }
  return trim ? [{ ...plain, keep: { ...trim, bg: median(gray) } }, plain] : [plain]
}

export class PageRead {
  private items: OcrItem[] = []
  /** 아이템을 읽은 검출 상자 (그대로 읽은 줄만) — 숫자·두 줄 상자를 다시 읽을 때 쓴다 */
  private boxOf = new Map<OcrItem, Box>()
  /** 아이템의 글자 사이 빈 폭 — 모델이 빠뜨린 띄어쓰기를 찾을 때 쓴다 */
  private gapsOf = new Map<OcrItem, LetterGaps>()
  private looks = new WeakMap<Box, { gray: Uint8Array; ink: InkStats }>()
  /** 쪽 한 줄 높이 — 모르면 0 */
  private lineH = 0

  constructor(private ask: Ask, private rgba: Uint8Array, private width: number, private height: number, private tuning: Readonly<OcrTuning>, private page: Reading, private cellRules: CellRule[] = []) {}

  /** 상자 안 회색조와 잉크 */
  private look(b: Box) {
    let seen = this.looks.get(b)
    if (!seen) {
      const gray = grayCrop(this.rgba, this.width, b)
      this.looks.set(b, seen = { gray, ink: inkStats(gray) })
    }
    return seen
  }

  /** 결과 좌표 — det 박스 그대로 또는 박스 안 잉크 외곽 (tightBoxes) */
  private item(text: string, b: Box, confidence: number): OcrItem {
    if (!this.tuning.tightBoxes) return { text, ...b, confidence }
    const { gray, ink } = this.look(b), t = inkBounds(gray, b.w, b.h, ink)
    return { text, x: b.x + t.x0, y: b.y + t.y0, w: t.x1 - t.x0, h: t.y1 - t.y0, confidence }
  }

  private letterGaps(b: Box, r: Pick<LineRead, "text" | "steps" | "stepPx">): LetterGaps | undefined {
    const { gray, ink } = this.look(b)
    return this.tuning.postprocess ? measureLetterGaps(gray, b, ink, r.text, r.steps, r.stepPx) : undefined
  }

  /** 갈라 다시 읽은 줄 */
  private reread(text: string, b: Box, r: LineRead): OcrItem {
    const it = this.item(text, b, r.confidence), gaps = this.letterGaps(b, r)
    if (gaps) this.gapsOf.set(it, gaps)
    return it
  }

  private async readBoxes(boxes: Box[], stretch?: number): Promise<Array<LineRead | null>> {
    return boxes.length ? this.ask(boxes.map((box, group) => ({ box, rot: 0, group, stretch }))) : []
  }

  /** 묶음마다 상자들을 읽는다 */
  private async readGroups(groups: Box[][]): Promise<Array<Array<LineRead | null>>> {
    const res = await this.readBoxes(groups.flat())
    let k = 0
    return groups.map(g => res.slice(k, k += g.length))
  }

  private clean(b: Box, r: LineRead): string {
    return restoreSymbols(restoreGlyphs(this.rgba, this.width, b, r.text, r.steps, r.stepPx).trim())
  }

  /** 다른 아이템이 상자를 반 넘게 덮나 */
  private covered(b: Box, except?: OcrItem, like = (_: OcrItem) => true): boolean {
    return this.items.some(o => o !== except && like(o) && shared(b, o) * 2 > b.w * b.h)
  }

  /** 갈라 읽은 줄이 이미 있나 — 검출 상자 둘이 한 줄을 함께 물면 같은 자리의 같은 글이 양쪽에서 나온다 */
  private repeated(it: OcrItem, except?: OcrItem): boolean {
    return this.covered(it, except, o => squash(o.text) === squash(it.text))
  }

  /**
   * 눕히거나(90·270) 거꾸로(180) 찍은 쪽이면 돌릴 각. 가로 표를 눕혀 찍은 쪽(통계 간행물)은 상자 대부분이 세로로 길고, 뒤집은 영수증은 검출 상자가
   * 같은 자리에 나온다. 표본 상자 몇 개를 돌려 읽어 확실히 더 잘 읽힐 때만 — 상자 하나씩 돌려 읽으면(ROTATE_RATIO) 글은 나와도 표 행·열이 뒤바뀐다.
   * 남은 표본을 모두 1 로 읽어도 문턱에 못 미치면 거기서 멈춘다. 바로 선 쪽은 셋쯤 읽고 끝난다
   */
  async turned(boxes: Box[]): Promise<OcrPageStats["pageRotation"]> {
    const { tuning, page } = this
    const better = async (sample: Box[], turns: Array<90 | 180 | 270>) => {
      const n = sample.length, mean = async (rot: LineJob["rot"], need = 0) => {
        let sum = 0
        for (let i = 0; i < n; i += need ? 3 : n) {
          // 0.01 은 GPU 신뢰도 오차와 덧셈 반올림의 몫이다
          if (sum + n - i < (need - 0.01) * n) return 0
          for (const r of await this.ask(sample.slice(i, need ? i + 3 : n).map((box, group) => ({ box, rot, group })))) sum += r?.confidence ?? 0
        }
        return sum / n
      }
      const flat = await mean(0), need = Math.max(ORIENT_MIN_CONF, flat + ORIENT_GAIN), means: number[] = []
      for (const rot of turns) means.push(await mean(rot, need))
      const [a, b = 0] = means, best = Math.max(a, b)
      if (above(ORIENT_MIN_CONF, best, page) || above(flat + ORIENT_GAIN, best, page)) return undefined
      return above(b, a, page) ? turns[1] : turns[0]
    }
    const tall = boxes.filter(b => b.h >= b.w * TALL_RATIO), wide = boxes.filter(b => b.w >= b.h * FLIP_WIDE_RATIO)
    return (tuning.orientPage && tall.length >= ORIENT_MIN_TALL && tall.length >= boxes.filter(b => b.w >= b.h * TALL_RATIO).length * ORIENT_TALL_OVER_WIDE
      ? await better(tall.sort((a, b) => b.h - a.h).slice(0, ORIENT_SAMPLE), [90, 270]) : undefined)
      ?? (tuning.flipProbe && wide.length >= FLIP_MIN_BOXES ? await better(wide.sort((a, b) => b.w - a.w).slice(0, ORIENT_SAMPLE), [180]) : undefined)
  }

  /** 검출 상자들 → 글줄 */
  async lines(found: Box[], rowRules: RowRule[], stats?: OcrPageStats): Promise<OcrItem[]> {
    const { rgba, width, height, tuning } = this
    const boxes = found.flatMap(b => splitBoxAtRowRules(b, rowRules)).flatMap(b => splitBoxAtCellRules(b, this.cellRules))
    const jobs = this.plan(boxes), footer = tuning.postprocess ? footerInkBox(rgba, width, height, boxes) : null
    if (footer) jobs.push({ box: footer, rot: 0, group: jobs.length, footer: true })
    const best = await this.readBest(jobs)
    if (tuning.postprocess && tuning.retryWatermarkRows && jobs.length <= DET_MAX_BOXES) await this.narrowEmptyRows(jobs, best)
    const rings = tuning.postprocess ? await this.readRings([...best.values()]) : undefined
    const fractions = tuning.postprocess ? await this.readFractions([...best.values()]) : undefined

    /** 상자 하나를 읽은 그대로의 글에만 다는 읽기 후보와 글자 — 이어 붙이거나 다시 읽어 고친 줄은 그 상자의 것이 아니다 */
    const extras = new Map<OcrItem, { text: string; candidates?: OcrLineCandidate[]; chars?: OcrChar[] | null }>()
    const attach = (it: OcrItem) => {
      const { text, candidates, chars } = extras.get(it)!, fit = chars && joinChars(chars, it.text)
      if (candidates && text === it.text) it.candidates = candidates
      if (fit) it.chars = fit
    }
    /** 신뢰도에 걸려 버린 상자와, 그 가운데 한 글자 표시 기호(○·× 등)와 버린 줄 */
    const lost: Box[] = [], lowMarks: Array<[mark: OcrItem, dropped: OcrItem]> = []
    for (const r of best.values()) {
      const { job, confidence } = r, { box, join } = job, restored = this.restore(job, r, rings?.get(job), fractions?.get(job))
      let { text } = restored
      if (job.footer) {
        // 막대는 붙임표로(OCR 코퍼스 정답 쪽 번호 31곳 모두 "-")
        if (!PAGE_NUMBER.test(text.trim())) continue
        text = text.replace(/[\u2013\u2014]/g, "-")
      }
      if (!text.trim() || (tuning.postprocess && isDotFragment(text))) continue
      // 모양으로 정한 ◎ 하나만 든 상자(목차 ◎ 열)는 신뢰도와 상관없이 받는다 — 기울기 보정 뒤 0.27~0.43 으로 읽어 열 절반이 빠졌다
      const sure = confidence >= tuning.textScore || (restored.ring && text.trim() === "◎")
      if (join && sure) {
        if (job.trimDots) text = text.replace(LEADER_TAIL, "")
        if (text) join.parts.push({ x: box.x, text, dotsBefore: job.dotsBefore === true, confidence, gaps: this.letterGaps(box, { text: restored.read, steps: restored.steps, stepPx: r.stepPx }) })
        continue
      }
      const item = this.item(text, box, confidence)
      if (!join) extras.set(item, { text, candidates: r.candidates, chars: r.charScores && job.rot === 0 ? lineChars(r.text, r.steps, r.charScores, box.x, r.stepPx, item) : null })
      if (sure) {
        if (job.rot === 0) {
          rememberOcrTextGaps(item, findOcrTextGaps(rgba, width, box, restored.read, text, restored.steps, r.stepPx))
          const gaps = this.letterGaps(box, { text: restored.read, steps: restored.steps, stepPx: r.stepPx })
          if (gaps) this.gapsOf.set(item, gaps)
        }
        if (job.rot === 0 && !job.keep) this.boxOf.set(item, box)
        this.items.push(item)
        continue
      }
      if (tuning.postprocess && job.rot === 0 && !join && !job.footer) {
        lost.push(box)
        if (MARK_GLYPH.test(text.trim()) && confidence >= LOW_MARK_SCORE) lowMarks.push([{ ...item, text: text.trim() }, item])
      }
      if (!stats) continue
      stats.droppedLowConf++
      if (!join) attach(item)
      stats.dropped?.push(item)
    }

    if (tuning.postprocess) {
      await this.rereadNumbers()
      await this.splitTallLines()
      // 확신해 읽은 가로 줄 상자 높이의 중앙값(여덟 줄 이상일 때)
      const sure = [...this.boxOf].filter(([it, b]) => it.confidence >= RETRY_SCORE && b.w >= b.h * 1.5).map(([, b]) => b.h)
      if (sure.length >= 8) this.lineH = middle(sure)
      await this.splitWeakLines()
      // 빈 글로 읽힌 상자도 — 세로로 쌓인 글자 상자는 한 줄로 읽으면 아무것도 안 나오기도 한다
      await this.rereadLost(lost, jobs.filter(j => j.rot === 0 && !j.join && !j.footer && !j.keep && !best.has(j.group)).map(j => j.box))
    }
    // 표 칸 하나만 든 "○" 를 .44 로 읽어 버려 칸이 비었다(topik 신분증 표 — 같은 열 다른 칸 "○" 는 같은 25px 상자로 .88~.94). 같은 기호를
    // 문턱 넘게 읽은 상자가 같은 크기(±20%)로 같은 열이나 같은 행에 있고 그 자리에 다른 아이템이 없을 때만 받는다
    for (const [m, dropped] of lowMarks) {
      const near = (o: OcrItem) => Math.abs(o.x + o.w / 2 - (m.x + m.w / 2)) <= m.w / 2 || Math.abs(o.y + o.h / 2 - (m.y + m.h / 2)) <= m.h / 2
      if (this.items.some(o => o.text.trim() === m.text && o.confidence >= tuning.textScore && Math.abs(o.w - m.w) <= m.w * 0.2 && Math.abs(o.h - m.h) <= m.h * 0.2 && near(o))
        && !this.items.some(o => shared(m, o))) {
        this.items.push(m)
        if (stats) stats.droppedLowConf--
        stats?.dropped?.splice(stats.dropped.indexOf(dropped), 1)
      }
    }
    const leaders = new Set(jobs.flatMap(j => j.join ?? []))
    // 띄어쓰기는 갈라 다시 읽기를 마친 뒤, 조각을 잇기 전에 넣는다
    const own = [...this.gapsOf.values(), ...[...leaders].flatMap(l => l.parts.flatMap(p => p.gaps ?? []))].flatMap(g => g.own ?? []), usual = own.length ? middle(own) : undefined
    for (const it of this.items) {
      const gaps = this.gapsOf.get(it), extra = extras.get(it), spaces = gaps ? wordSpaces(gaps, it.text, usual) : []
      if (!spaces.length) continue
      const same = extra?.text === it.text, chars = extra?.chars && joinChars(extra.chars, it.text), spaced = { text: it.text, ...(chars && { chars }) }
      spaceItem(spaced, spaces)
      spaceItem(it, spaces)
      if (extra) extras.set(it, { ...extra, text: same ? it.text : extra.text, chars: spaced.chars })
    }
    for (const p of [...leaders].flatMap(l => l.parts)) if (p.gaps) spaceItem(p, wordSpaces(p.gaps, p.text, usual))
    this.joinLeaders(leaders)
    if (tuning.postprocess) await this.addMarks()
    for (const it of this.items) if (extras.has(it)) attach(it)
    return this.items.sort((a, b) => (a.y - b.y) || (a.x - b.x))
  }

  /** 상자 픽셀 분석 → 인식 작업. group = 한 결과로 합칠 후보 묶음(회전 후보·끝자락 지운 crop) */
  private plan(boxes: Box[]): LineJob[] {
    const { tuning } = this, jobs: LineJob[] = []
    let group = 0
    const add = (box: Box, more?: Partial<LineJob>) => jobs.push({ box, rot: 0, group: group++, ...more })
    for (const b of boxes) {
      const { gray, ink } = this.look(b)
      // 잉크가 박스의 1% 미만이면 가는 선·티끌이다 — 연한 배경 도안 띠를 가로지르는 파란 세로선이 대비 검사를 통과시키고 인식기가 도안을
      // "D D D … O" 로 읽었다(ice-election-cases 표지, 잉크 0.4%). 가장 가는 글자("-")도 여백 포함 박스의 1.5% 안팎이라 남는다.
      // 점 하나("·")는 여기서 빠지지만 isDotFragment 가 어차피 버린다
      if (tuning.minInkContrast > 0 && (ink.contrast < tuning.minInkContrast || ink.inkRatio < MIN_INK_RATIO)) continue
      if (tuning.splitTall && b.h >= b.w * TALL_RATIO) {
        const bands = splitRowBands(gray, b.w, b.h, ink, 0.45), [band] = bands, h = band ? band.y1 - band.y0 : 0, inked = isInk(ink)
        // 글자 하나가 위아래 이웃 줄 글자 조각을 문 상자 — 띠 나누기가 끝의 조각을 버려 띠 하나만 남으면 그 띠만 읽는다. 기울기 보정한
        // 자간 넓은 목차에서 "보" 상자(높이 106)가 윗줄 "산" 아래끝·아랫줄 "농" 위끝을 물어 "본" 으로 읽혔다. 글자 꼴(폭이 높이의 절반
        // 이상, 높이 12px·상자의 25% 이상)이고 띠 밖에 버린 조각 잉크가 있을 때만 — 가는 세로 조각·점 무리를 읽으면 "4" 같은
        // 잡음이 됐고(손글씨 줄), 진한 원 속 흰 장 번호 "6" 처럼 채운 도형(잉크 35% 이상)은 띠가 바탕을 가리켜 그대로 읽어야 남았다(정보화 계획 목차)
        if (bands.length > 1 || (h < b.h * SOLE_BAND_RATIO && h >= Math.max(12, b.h * 0.25) && band.x1 - band.x0 >= h * 0.5 && ink.inkRatio < 0.35
          && gray.some((v, i) => (i < band.y0 * b.w || i >= band.y1 * b.w) && inked(v)))) {
          for (const sub of bandBoxes(b, bands, this.height)) add(sub)
          continue
        }
        if (b.h >= b.w * ROTATE_RATIO) {
          for (const rot of [0, 90, 270] as const) jobs.push({ box: b, rot, group })
          group++
          continue
        }
      }
      // 목차 리더 점 무리는 인식하지 않고 앞뒤 글만 따로 인식한 뒤, 검출 박스 하나로 다시 합쳐 "제목 … 쪽번호" 아이템
      // 하나를 낸다 — 텍스트층도 목차 줄을 리더 글자까지 한 줄로 준다. 조각을 따로 두면 줄 기하가 바뀌어 뒤 단계가
      // 흔들렸다: 리더 자리를 비우면 속기록 1면 목차 줄이 2단 본문 줄로 잡혀 단 판정이 무너졌고(assembly-minutes-1179),
      // 리더를 따로 세우면 클러스터 표가 그것을 열로 삼았다(gwd-info-plan 목차). 리더 앞 조각은 점 한두 개까지 물려
      // 인식하고 물린 점은 결과 끝에서 지운다 — 끝 글자 바로 뒤에서 자르면 인식기가 오른쪽 맥락을 잃어 로마 숫자 Ⅰ 를
      // 1 로 읽었다(eval-rda "전략목표 Ⅰ"·"성과목표 Ⅰ-1", 박스 높이 0.5배 물림으로 Ⅰ·Ⅱ·Ⅲ 11줄 복원)
      const leaders = tuning.splitLeaders ? leaderRuns(gray, b.w, b.h, ink, LEADER_MIN_DOTS) : []
      if (leaders.length) {
        const join: LeaderLine = { box: b, parts: [], trailDots: false }
        let from = 0
        for (const [a, c] of [...leaders, [b.w, b.w]]) {
          const bare = { ...b, x: b.x + from, w: a - from }, end = Math.min(c, a + Math.round(b.h * LEADER_CONTEXT))
          if (bare.w >= DET_MIN_SIZE && this.look(bare).ink.contrast >= Math.max(1, tuning.minInkContrast)) {
            add({ ...bare, w: end - from }, { join, dotsBefore: join.trailDots, trimDots: end > a })
            join.trailDots = false
          }
          if (c > a) join.trailDots = true
          from = c
        }
        continue
      }
      jobs.push(...lineJobs(b, group++, gray, ink, tuning))
    }
    return jobs
  }

  /** 작업을 읽어 그룹마다 가장 확실한 결과 하나 */
  private async readBest(jobs: LineJob[]): Promise<Map<number, Best>> {
    // 지운 crop 은 원본이 이만큼 확실하면 KEEP_MARGIN 때문에 이기지 못하고, 한글로 열지 않으면 아래 "·" 도 붙이지 않는다 — 읽지 않는다
    const settled = (r: LineRead | null) => r && r.confidence > 1.005 - KEEP_MARGIN && !/^\s*[가-힣]/.test(r.text)
    const { lineCandidates, chars } = this.tuning, first = await this.ask(jobs.filter(j => !j.keep), lineCandidates, chars), of = new Map(jobs.filter(j => !j.keep).map((j, i) => [j, first[i]]))
    const trimmed = jobs.filter((j, i) => j.keep && !settled(of.get(jobs[i + 1])!)), second = trimmed.length ? await this.ask(trimmed, lineCandidates, chars) : []
    trimmed.forEach((j, i) => of.set(j, second[i]))
    const res = jobs.map(j => of.get(j)), best = new Map<number, Best>()
    // 끝자락을 지운 crop 은 원본보다 신뢰도가 KEEP_MARGIN 넘게 높을 때만 — 받침 조각 오독은 원본 0.46~0.89 → 지운 쪽 0.99 로
    // 차이가 크고, 차이가 작은 쪽은 띄어쓰기·대시 길이 같은 잡음이었다(과학영재 안내문 "gifted" → "gifed" +0.015)
    const score = (job: LineJob, r: LineRead) => r.confidence - (job.keep ? KEEP_MARGIN : 0)
    jobs.forEach((job, i) => {
      const r = res[i], cur = best.get(job.group)
      if (r && (!cur || above(score(job, r), score(cur.job, cur), this.page))) best.set(job.group, { job, ...r })
    })
    // 지운 crop 만 줄 머리 가운뎃점을 읽은 그룹 — 원본 crop 은 윗줄 끝자락에 묻혀 "·" 를 놓쳤다("·군의원" → "군의원", 선관위 사례집 표
    // 칸). 공백 빼고 나머지 글이 같으면 원본 결과 앞에 "·" 를 붙인다
    jobs.forEach((job, i) => {
      const r = res[i], cur = best.get(job.group)
      if (!job.keep || !r || !cur || cur.job === job) return
      const bare = squash(cur.text), dot = [...r.text].indexOf("\u00b7")
      if (/^[가-힣]/.test(bare) && squash(r.text) === "\u00b7" + bare) best.set(job.group, { ...cur, text: "\u00b7" + cur.text, steps: [Math.min(r.steps[dot], cur.steps[0]), ...cur.steps], ...(cur.charScores && r.charScores && { charScores: [r.charScores[dot], ...cur.charScores] }) })
    })
    return best
  }

  /**
   * 워터마크 보정 뒤 촘촘한 글줄이 긴 상자 하나씩으로 이어지면 위아래 줄까지 물어 빈 글로 읽힌다. 이웃 줄도 비었거나 확실히 읽힌 경우에만 빈 줄의
   * 가운데를 다시 읽는다. 같은 자리에 다른 검출이 있으면 중복을 피한다
   */
  private async narrowEmptyRows(jobs: LineJob[], best: Map<number, Best>): Promise<void> {
    const wide = jobs.filter(j => !j.keep && !j.footer && !j.join && j.rot === 0 && j.box.h >= 12 && j.box.w >= j.box.h * 5)
    const empty = wide.filter(j => !best.get(j.group)?.text.trim())
    // 빈 검출이 많은 쪽은 겹침 검사 전에 건너뛴다. 추가 crop 은 최대 16×3200×48 RGB
    if (!empty.length || empty.length > 16) return
    const narrow = empty.flatMap(job => {
      const b = job.box
      const gap = (o: Box) => Math.abs(b.y + b.h / 2 - (o.y + o.h / 2)), across = (o: Box) => Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x)
      if (jobs.some(j => j.group !== job.group && across(j.box) > 0 && gap(j.box) < Math.max(b.h, j.box.h) / 3)) return []
      const adjacent = ({ box: o }: LineJob) => o !== b && across(o) >= Math.max(b.w, o.w) / 2 && gap(o) <= Math.min(b.h, o.h) * 2 / 3
      // 둘 다 비었으면 자기 높이의 2/3, 잘 읽힌 이웃이 기준이면 더 낮은 쪽의 2/3만 남긴다
      const anchor = empty.some(adjacent) ? job : wide.find(j => adjacent(j) && (best.get(j.group)?.confidence ?? 0) >= RETRY_SCORE)
      if (!anchor) return []
      const pad = Math.round(b.h / 2 - Math.min(b.h, anchor.box.h) / 3)
      return [{ ...job, box: { ...b, y: b.y + pad, h: b.h - pad * 2 } }]
    })
    const res = narrow.length ? await this.ask(narrow, this.tuning.lineCandidates, this.tuning.chars) : []
    res.forEach((r, i) => {
      if (r && r.confidence >= RETRY_SCORE && (r.text.match(/\p{L}/gu) ?? []).length >= 4) best.set(narrow[i].group, { job: narrow[i], ...r })
    })
  }

  /** 원문자 고리 속 글자만 따로 다시 읽는다(glyph-restore ringAsks) — 사전 밖 ㉠·ⓐ 를 모델이 빠뜨리거나 ①~⑨ 로 바꿔 읽은 자리 */
  private async readRings(best: Best[]): Promise<Map<LineJob, RingRead[]>> {
    const asks = best.flatMap(r => r.job.rot === 0 ? ringAsks(this.rgba, this.width, r.job.box, r.text, r.steps, r.stepPx).map(a => ({ ...a, job: r.job })) : [])
    const res = await this.readBoxes(asks.map(a => a.box)), out = new Map<LineJob, RingRead[]>()
    asks.forEach(({ job, x0, x1, jamo }, k) => {
      const r = res[k], glyph = r && ringGlyph(r.text, jamo, r.confidence)
      if (glyph) out.set(job, [...out.get(job) ?? [], { x0, x1, glyph }])
    })
    return out
  }

  /** 한 글자 크기 분수의 두 수를 따로 읽는다 — 한 줄로 읽으면 "½" 이 "2" 가 되거나 빠진다 */
  private async readFractions(best: Best[]): Promise<Map<LineJob, FractionRead[]>> {
    const asks = best.flatMap(r => {
      if (r.job.rot !== 0) return []
      const { gray, ink } = this.look(r.job.box)
      return fractionAsks(gray, r.job.box, ink, r.text, r.steps, r.stepPx).map(ask => ({ job: r.job, ask }))
    })
    const res = await this.readGroups(asks.map(a => a.ask.parts)), out = new Map<LineJob, FractionRead[]>()
    const found = asks.flatMap(({ job, ask }, k) => {
      const text = fractionText(ask, res[k], this.tuning.textScore)
      return text ? [{ job, ask, text }] : []
    })
    // 이웃한 상자 둘이 분수에서 겹치면 더 온전히 보이는 상자에만 적는다 — 둘 다 적으면 "1/4 1/4" 이 된다
    const width = (f: FractionAsk) => f.x1 - f.x0
    found.forEach(({ job, ask, text }, k) => {
      const shared = found.some((o, i) => o.job !== job && sameSpot(o.ask, ask) && (width(o.ask) > width(ask) || (width(o.ask) === width(ask) && i < k)))
      out.set(job, [...out.get(job) ?? [], { ...ask, text: shared ? "" : text }])
    })
    return out
  }

  /** 읽은 글에 모델이 내지 못하는 기호를 글자 모양으로 되살린다. ring: 맨 앞 ◎ 를 모양으로 정했다 */
  private restore(job: LineJob, r: LineRead, rings?: RingRead[], fractions?: FractionRead[]): { text: string; read: string; steps: number[]; ring?: boolean } {
    const { rgba, width, tuning } = this, { box } = job
    if (!tuning.postprocess) return { text: r.text, read: r.text, steps: r.steps }
    if (job.rot !== 0) return { text: restoreSymbols(r.text.trim()), read: r.text, steps: r.steps }
    const { text: read, steps } = trimInklessEnds(rgba, width, box, r.text, r.steps, r.stepPx), note: { ringLead?: boolean } = {}
    const plain = restoreSymbols(restoreGlyphs(rgba, width, box, read, steps, r.stepPx, note, rings, fractions).trim(), note.ringLead), { gray, ink } = this.look(box)
    // 빗금 하나만 든 칸을 "(/:"·"(/" 로 지어 읽었다(여수 인원표 "현원/정원" 칸) — 키 큰 잉크 덩어리가 하나뿐이면 "/"
    const lone = /^[(:;/)]+$/.test(plain) && plain.includes("/") && tallInkCount(gray, box.w, box.h, ink) === 1
    const marked = this.headMark(lone ? "/" : plain, box, read, steps, r.stepPx)
    // 숫자 앞 △·▲ 는 사전 밖이라 빈칸으로 사라지고, 화살표는 사전에 → 만 있다
    const text = /^\d/.test(marked) ? (leadingTriangle(gray, box.w, box.h, ink) ?? "") + marked
      : marked === "\u2192" && !job.join ? arrowGlyph(gray, box.w, box.h, ink) ?? marked : marked
    return { text, read, steps, ring: marked !== plain && marked.startsWith("◎") }
  }

  /**
   * 사전 밖이거나 작은 점으로 읽히거나 빠지는 글머리 — 첫 글리프 모양으로 되살린다. 빠진 자리에 붙이는 것과 ●▪■ 로 바꾸는 것은 본문 줄(한글 4음절
   * 이상)에서만 — 표 칸의 큰 가운뎃점("·수학"·"·승합", 글꼴에 따라 네모·원으로 그려짐)은 정답도 "·" 다
   */
  private headMark(text: string, box: Box, read: string, steps: number[], stepPx: number): string {
    const chars = [...read], k = chars.findIndex(c => c.trim())
    if (/^[◎●▪□■▣❐❏○ㅇ◆◇◈]/.test(text) || k < 0 || steps.length !== chars.length) return text
    const { gray, ink } = this.look(box), firstX = (steps[k] + 0.5) * stepPx, body = hangul(text) >= 4
    const b = leadingBullet(gray, box.w, box.h, ink, firstX)
    // 통째로 빠진 고리 글머리 ○ — 첫 글자 앞 맨 왼쪽 조각이 도형 ○ 일 때만 (line-split leadingRing)
    if (!b) return body && /^[가-힣]/.test(chars[k]) && leadingRing(gray, box.w, box.h, ink, firstX) ? "\u25cb " + text : text
    if (!b.covers) return body && b.mark !== "◎" ? b.mark + " " + text : text
    if (!(MISREAD[b.mark]?.test(text) ?? (body && /^[Oo0•·ㆍ∙‧○]/.test(text)))) return text
    return b.mark + (/[❐❏]/.test(b.mark) ? text.slice(1) : " " + text.slice(1).trimStart())
  }

  /** 잘못 읽힌 수를 가로로 늘려 다시 읽는다 — mend 가 낸 글로 바꾼다 */
  private async restretch(wrong: (text: string) => boolean, mend: (old: string, now: string) => string | null, done?: (it: OcrItem, r: LineRead) => void): Promise<void> {
    for (const stretch of NUMBER_STRETCH) {
      const fix = this.items.filter(it => this.boxOf.has(it) && wrong(it.text.trim())), res = await this.readBoxes(fix.map(it => this.boxOf.get(it)!), stretch)
      fix.forEach((it, k) => {
        const r = res[k], text = r && mend(it.text, r.text)
        if (!r || text === null || above(it.confidence - 0.05, r.confidence, this.page)) return
        it.text = text
        done?.(it, r)
      })
    }
  }

  private async rereadNumbers(): Promise<void> {
    // 천 단위 쉼표 뒤 자릿수가 3 이 아닌 수("37,369,00"·"2,618,631,00,000") — 자간 좁은 숫자 글꼴에서 같은 숫자 연속을 CTC 가 한 자로
    // 합쳤다(관보 계속비). 수 하나만 든 상자만, 다시 읽어도 수 하나일 때만 — 여러 값이 붙은 상자("7,3022,6071,364…")는 틈 정보가 바뀌거나 그
    // 줄만 모양이 달라져 칸 가르기와 행 펼치기가 깨졌다(통계표)
    await this.restretch(t => singleNumberText(t) && badThousands(t), (old, now) => /\s/.test(now.trim()) || badThousands(now) ? null : rereadNumberText(old, now), (it, r) =>
      rememberOcrTextGaps(it, findOcrTextGaps(this.rgba, this.width, this.boxOf.get(it)!, r.text, it.text, r.steps, r.stepPx)))
    // 소수 짝("12.1/18.1", 기온 최저/최고) — 좁은 숫자 글꼴에서 점이 앞뒤 숫자에 붙어 빠졌다("121/18.1"·"124/188", 날씨 표). 쪽의 수 짝
    // 다섯 이상에 60% 넘게 양쪽이 소수일 때만 점이 빠진 짝을 다시 읽는다
    const pairs = this.items.filter(it => this.boxOf.has(it) && NUMBER_PAIR.test(it.text.trim()))
    if (pairs.length >= 5 && pairs.filter(it => DECIMAL_PAIR.test(it.text.trim())).length >= pairs.length * 0.6) {
      await this.restretch(t => NUMBER_PAIR.test(t) && !DECIMAL_PAIR.test(t), rereadDecimalPair)
    }
  }

  /** 여러 줄을 문 아이템을 줄 상자들로 갈라 다시 읽고, accept 가 낸 글줄로 바꾼다 */
  private async resplit(split: (it: OcrItem, b: Box) => Box[] | null | undefined, accept: (it: OcrItem, parts: Box[], reads: Array<LineRead | null>) => OcrItem[]): Promise<void> {
    const found = this.items.flatMap(it => {
      const b = this.boxOf.get(it), parts = b && split(it, b)
      return parts && parts.length > 1 ? [{ it, parts }] : []
    })
    const res = await this.readGroups(found.map(f => f.parts))
    found.forEach(({ it, parts }, k) => {
      const lines = accept(it, parts, res[k])
      if (lines.length) this.items.splice(this.items.indexOf(it), 1, ...lines.filter(line => !this.repeated(line, it)))
    })
  }

  /**
   * 두 줄을 한 상자로 잡았지만 문턱은 넘긴 줄 — 줄 간격 좁은 여러 줄 칸에서 윗줄 상자가 아랫줄까지 덮어(높이 60px, 쪽 상자 높이 중앙값 51 의
   * 1.1배 넘게) "서울특별시 은평구, 대전광역시 …" 를 "서울시은평구대전광역시…" 0.60 으로 읽었다(복지사업 우수기관 표). 가운데 빈 행에서
   * 두 줄로 갈라 다시 읽고, 두 줄 모두 원래보다 0.1 넘게 확신하고 0.85 이상일 때만 바꾼다(한글 두 자 넘게 읽힌 줄만 — 영문 손글씨 그림은 갈라도 쓰레기였다)
   */
  private async splitTallLines(): Promise<void> {
    const usual = middle([...this.boxOf.values()].map(b => b.h))
    await this.resplit((it, b) => {
      if (b.h < usual * TALL_LINE_RATIO || it.confidence >= TALL_LINE_SCORE || b.w < b.h * 3 || hangul(it.text) < 2) return null
      // 상자 끝까지 이어진 빈 행은 두 줄을 가르지 못한다(한 조각의 높이가 0)
      const { gray, ink } = this.look(b), blank = midBlankRow(gray, b.w, b.h, ink), cut = blank && blank[0] > 0 && blank[1] < b.h ? blank : valleyRow(gray, b.w, b.h, ink)
      return cut && halves(b, cut)
    }, (it, parts, reads) => {
      const need = Math.max(it.confidence + 0.1, 0.85), out: OcrItem[] = []
      for (const [i, box] of parts.entries()) {
        const r = reads[i]
        if (r && !above(need, r.confidence, this.page) && r.text.trim()) out.push(this.reread(this.clean(box, r), box, r))
        // 확신 못 한 조각은 그 자리를 다른 아이템이 반 넘게 덮을 때만 버린다 — 앞뒤 줄 글자 끝자락을 또 읽은 조각이다
        else if (!this.covered(box, it)) return []
      }
      return out
    })
  }

  /** 여러 줄을 문 상자를 문턱 넘게만 읽은 줄 — 줄마다 확신하고 평균이 뚜렷이 오르면 바꾼다(촘촘한 표 칸 "신경계 / 두통" → "실걸계" .57) */
  private async splitWeakLines(): Promise<void> {
    await this.resplit((it, b) => it.confidence < WEAK_LINE_SCORE ? this.valleySplit(b) : null, (it, parts, reads) => {
      const sure = reads.flatMap(r => r && r.confidence >= RETRY_SCORE && r.text.trim() ? [r] : [])
      if (sure.length < parts.length || above(it.confidence + 0.15, sure.reduce((s, r) => s + r.confidence, 0) / sure.length, this.page)) return []
      return parts.map((box, i) => this.reread(this.clean(box, sure[i]), box, sure[i]))
    })
  }

  /**
   * 쪽 한 줄 높이의 MULTI_LINE_RATIO 배 넘는 상자(세로 상자 가르기에 안 걸리는 꼴)를 골짜기 행에서 줄 수만큼 가른 상자들. 줄 수는 높이÷한 줄 높이를
   * 반올림한 값부터 하나 적은 값까지(상자가 이웃 줄 끝자락을 물어 높이가 부풀기도 한다). 못 가르면 null
   */
  private valleySplit(b: Box): Box[] | null {
    const { lineH, cellRules } = this
    // 한 줄 높이 두 배보다 좁은 상자는 글자를 세로로 쌓은 칸이다(통계표 머리 "대/구". 갈라 읽으면 한 글자 띠라 버려졌다)
    if (!lineH || b.h >= b.w * TALL_RATIO || b.h < lineH * MULTI_LINE_RATIO || b.w < lineH * 2) return null
    // 표 칸 안(양옆 칸 세로 괘선 조각이 상자 높이 80% 이상을 덮음)만. 수식 줄(수능 수학)·손글씨 줄은 위아래로 큰 글자가 골짜기를 만들어
    // 줄을 잘못 갈랐다. 여러 줄 상자는 칸 행 경계를 넘어 잡히기도 해 한 칸 괘선이 상자 전체를 덮기를 요구하지 않는다
    const ruled = (rules: CellRule[]) => rules.reduce((s, r) => s + Math.max(0, Math.min(r.y2, b.y + b.h) - Math.max(r.y1, b.y)), 0) >= b.h * 0.8
    if (!ruled(cellRules.filter(r => r.x1 <= b.x + 2)) || !ruled(cellRules.filter(r => r.x1 >= b.x + b.w - 2))) return null
    const { gray, ink } = this.look(b), n = Math.min(4, Math.round(b.h / lineH))
    const bands = valleyBands(gray, b.w, b.h, ink, n) ?? valleyBands(gray, b.w, b.h, ink, n - 1)
    return bands && bandBoxes(b, bands, this.height)
  }

  /**
   * 버린 상자와 빈 상자 — 두 줄을 한 상자로 잡아 인식이 무너진 표 칸은 넓어서 세로로 긴 상자 가르기(splitTall)에 안 걸린다(여수 인원표 "산 단 환 경 /
   * 관 리 과" 가 "살다까" 로 읽혀 버려짐). 가운데 빈 행, 골짜기 행, 세로로 쌓인 글자 띠 차례로 갈라 다시 읽어 확신하는 줄만 받는다
   */
  private async rereadLost(lost: Box[], blank: Box[]): Promise<void> {
    const { cellRules, items } = this, valleyed = new Set<Box>(), stacks: Array<{ box: Box; parts: Box[]; word: boolean }> = []
    const subs = [...lost, ...blank].flatMap((b, i) => {
      const { gray, ink } = this.look(b), again = i < lost.length, cut = again && midBlankRow(gray, b.w, b.h, ink)
      // 가로 글줄만 — 좁은 세로쓰기 조직도 칸("중앙노동위원회")의 두 글자 조각("원회")은 순서가 섞여 들어갔다(web068). 표 칸 안(양옆에 칸
      // 세로 괘선) 상자는 줄 폭이 줄 높이 두 배면 가로 글줄이다 — 세 배를 요구하면 머리 칸 두 줄 "연금 / 수급자"(줄 높이 36·상자 폭 105)가
      // 갈리지 않고 "주자"로 읽혀 버려졌다. 칸 밖(그림 이름표 "주사바늘")은 정답이 그림 글을 빼므로 세 배
      const walls = cellRules.filter(r => r.y1 <= b.y && r.y2 >= b.y + b.h), inCell = walls.some(r => r.x1 <= b.x + 2) && walls.some(r => r.x1 >= b.x + b.w - 2)
      if (cut && b.w >= (inCell ? 2 : 3) * Math.max(cut[0], b.h - cut[1])) return halves(b, cut)
      // 빈 행 없이 줄끼리 맞닿은 여러 줄 상자(촘촘한 표 칸 "구역 / 설사" 가 한 상자로 .10)
      const valley = again && this.valleySplit(b)
      if (valley) {
        for (const v of valley) valleyed.add(v)
        return valley
      }
      const bands = stackedGlyphBands(gray, b.w, b.h, ink)
      // 띠 사이 틈이 글자 높이 0.3배 안이면 세로쓰기 낱말("서/울" 틈 4px·글자 21px) — 한 아이템으로. 더 벌어지면 위아래 두 줄 끝 글자
      // ("자주식 대 / 기계식 대" 틈 8px·글자 22px)라 띠마다 아이템으로 둔다(붙이면 "대대" 가 한 줄에 갔다)
      if (bands) stacks.push({ box: b, parts: bandBoxes(b, bands, this.height), word: bands.every(({ y0, y1 }, k) => !k || y0 - bands[k - 1].y1 <= STACK_WORD_GAP * Math.max(y1 - y0, bands[k - 1].y1 - bands[k - 1].y0)) })
      return []
      // 이미 읽힌 아이템과 반 넘게 겹치는 줄은 뺀다 — 검출기가 두 줄 상자와 아랫줄 상자를 함께 내 "봉림동" 이 두 번 들어갔다(창원 계획)
    }).filter(b => b.h >= 8 && !this.covered(b))
    const res = await this.readBoxes(subs)
    subs.forEach((box, k) => {
      const r = res[k]
      // 문턱은 본 인식보다 높게 — 그림 속 작은 글("e-learning" → "eleanig" 0.79)이 붙었다(나라배움터 계획)
      if (!r || r.confidence < RETRY_SCORE) return
      let text = this.clean(box, r)
      // 골짜기로 가른 띠 끝의 짝 없는 닫는 따옴표는 칸 모서리 조각이다(여수 계획 현원표 머리 "전문 경력관’")
      if (valleyed.has(box) && !/[‘'"“]/u.test(text)) text = text.replace(/(?<=[가-힣])[’”]$/u, "")
      // 글자·숫자가 두 자 이상이어야 — 장식 띠를 "---" 로 읽었고(경기 학교 매뉴얼 머리), 그림 세로 축 글자 한 자("s")가 끼어 줄 묶음이 바뀌었다(ODL 134)
      if ((text.match(/[\p{L}\p{N}]/gu) ?? []).length < 2) return
      // 골짜기로 가른 띠는 겹치는 줄에 이미 든 글이면 버린다. 띠가 이웃 줄 낱말("간식")을 다시 읽어 두 번 들어갔다(수능 국어 표)
      if (valleyed.has(box) && items.some(o => shared(box, o) && squash(o.text).includes(squash(text)))) return
      const it = this.reread(text, box, r)
      if (!this.repeated(it)) items.push(it)
    })
    const free = stacks.filter(st => !this.covered(st.box)), glyphs = await this.readGroups(free.map(st => st.parts))
    free.forEach(({ box, parts, word }, k) => {
      // 띠마다 한글 한 자를 확신할 때만 — 쌍점·괄호 같은 기호 상자는 띠가 갈려도 한 자 꼴이 아니다
      const sure = glyphs[k].flatMap(r => r && r.confidence >= RETRY_SCORE && /^[가-힣]$/.test(r.text.trim()) ? [{ text: r.text.trim(), confidence: r.confidence }] : [])
      if (sure.length < parts.length) return
      const found = word ? [this.item(sure.map(r => r.text).join(""), box, Math.min(...sure.map(r => r.confidence)))] : sure.map((r, i) => this.item(r.text, parts[i], r.confidence))
      items.push(...found.filter(it => !this.repeated(it)))
    })
  }

  /** 리더로 가른 조각들을 한 줄로 잇는다 */
  private joinLeaders(joins: Iterable<LeaderLine>): void {
    const ends = new Map<OcrItem, { lead: boolean; trail: boolean }>()
    for (const { box, parts, trailDots } of joins) {
      if (!parts.length) continue
      let text = ""
      for (const p of parts.sort((a, b) => a.x - b.x)) {
        if (!p.dotsBefore) { text += (text && " ") + p.text; continue }
        text = text.replace(LEADER_TAIL, "")
        const tail = p.text.replace(LEADER_HEAD, ""), rest = tocPageNumber(tail) || tail
        if (rest) text += (text && " ") + "\u2026" + (text && " ") + rest
      }
      if (trailDots) text = text.replace(LEADER_TAIL, "") + " \u2026"
      if (!(text = text.trim())) continue
      const item = this.item(text, box, Math.min(...parts.map(p => p.confidence)))
      this.items.push(item)
      // 첫 조각이 점·쌍점 잡티였다 지워졌으면 박스는 리더로 시작한다
      ends.set(item, { lead: text.startsWith("\u2026"), trail: trailDots })
    }
    if (ends.size) this.items = joinLeaderItems(this.items, ends)
  }

  /** 검출기가 놓친 표지(□ · 닫는 괄호 · 빈칸 네모 · 줄표 · 쪽 번호 · 장 번호)를 더하고 줄을 정리한다 */
  private async addMarks(): Promise<void> {
    const { rgba, width } = this, items = this.items = dropNestedFragments(this.items, (a, b) => above(a, b, this.page))
    for (const it of items) this.outerSquare(it)
    items.push(...closingParens(rgba, width, items))
    items.push(...placeholderSquares(rgba, width, this.height, items))
    items.push(...rowHeadDashes(rgba, width, items))
    // 줄 끝 쪽 번호 — 목차 줄 오른쪽 끝의 홑 숫자("1. 사업 개요 … 1")는 획이 가늘고 홀로 서서 검출기가 놓친다(같은 열의 "9" 는 잡힌다).
    // 줄 머리 장 번호("Ⅱ."·"III."·"3.")도 같다. 줄 밖 잉크 무리가 하나뿐이면 다시 인식해 번호 꼴만 받는다
    for (const [outside, form] of [[rowTailBoxes, /^\d{1,4}$/], [rowHeadBoxes, /^(?:[IVXⅠ-Ⅻ]{1,4}|\d{1,2})\s?\.$/]] as const) {
      const boxes = outside(rgba, width, items), res = await this.readBoxes(boxes)
      boxes.forEach((box, k) => {
        const r = res[k], text = r?.text.trim() ?? ""
        if (r && form.test(text) && r.confidence >= this.tuning.textScore) items.push(this.item(text, box, r.confidence))
      })
    }
    // 줄 끝 쪽 번호까지 들어온 뒤에 잇는다
    this.items = joinGapLeaders(rgba, width, items)
    restoreBulletItems(this.items)
  }

  /**
   * 박스 바깥 줄 머리 □ — 가는 테두리 □ 는 검출기가 글줄 박스에 넣지 않아 박스 왼쪽에 따로 남고 통째로 빠진다(장흥 계획 "□ 비전 및 목표",
   * 함평 "□ 국내외 여건"). 한글 넷 이상 줄의 박스 왼쪽 높이 1.6배 띠에 다른 박스가 없고, 넓힌 crop 의 맨 앞 덩어리가 속 빈 □ 인데
   * 박스 첫 글자에 걸치지 않으면 붙인다. 이 □ 는 글자 높이만큼 커(1.0배) 박스 안 판정 상한(0.92)을 1.05 로 푼다
   */
  private outerSquare(it: OcrItem): void {
    const x = Math.max(0, it.x - Math.round(it.h * 1.6)), lead = it.x - x
    if (/^[◎●▪□■▣❐❏○ㅇ‣\u2022·]/.test(it.text) || hangul(it.text) < 4 || lead < it.h * 0.8) return
    if (this.items.some(o => shared({ x, y: it.y, w: lead, h: it.h }, o))) return
    const w = lead + it.w, { gray, ink } = this.look({ x, y: it.y, w, h: it.h }), b = leadingBullet(gray, w, it.h, ink, lead, 1.05), inked = isInk(ink)
    if (b?.mark !== "□" || b.covers) return
    // 박스 왼끝을 □ 왼끝(띠의 첫 잉크 열)으로 넓힌다
    let left = lead
    gray.forEach((v, i) => { if (i % w < left && inked(v)) left = i % w })
    it.text = "□ " + it.text
    it.w = w - left
    it.x = x + left
  }

  /**
   * 주어진 줄 상자를 그대로 읽는다: 괘선 상자 안을 줄 띠로 가른 쪽이 부른다(stacked-cell-lines). 글이 안 나왔거나 부호를 못 읽은 상자는
   * null. 신뢰도 문턱은 부르는 쪽이 건다
   */
  async signedLines(boxes: Box[]): Promise<Array<OcrItem | null>> {
    const res = await this.readBoxes(boxes)
    return boxes.map((box, k) => {
      const r = res[k]
      let text = r ? this.clean(box, r) : ""
      if (!r || !text) return null
      if (/\d/.test(text)) {
        const { gray, ink } = this.look(box), runs = tallInkRuns(gray, box.w, box.h, ink)
        // 숫자 앞 △·▲ 는 사전 밖이라 빈칸으로 빠진다: 맨 앞 모양으로 되살린다
        if (/^\d/.test(text)) text = (leadingTriangle(gray, box.w, box.h, ink) ?? "") + text
        // 그래도 못 읽은 키 큰 글자가 남았으면 부호를 모르는 줄이라 버린다: 부호 빠진 감액은 확신해 읽은 그럴듯한 증액이 된다("△26.7%" → "26.7%").
        // 첫 숫자 앞에 읽힌 글자(여는 괄호)보다 많은 덩어리나 괄호 하나치고 넓은 덩어리(괄호와 △ 가 붙음)가 서 있거나("(△3명)" → "(3명)"), 줄 전체의
        // 덩어리가 글자보다 많으면 못 읽은 것이다. 줄 전체 비교는 한글 없는 줄만: 한글은 한 글자가 여러 덩어리다
        const chars = [...r.text], at = chars.findIndex(c => /\d/.test(c)), left = (r.steps[at] + 0.5) * r.stepPx - box.h * 0.4
        const head = runs.filter(x => (x.x0 + x.x1) / 2 < left)
        if (/^[([]?\s*\d/.test(text) && (head.length > chars.slice(0, at).filter(tallCh).length || head.some(x => x.x1 - x.x0 > box.h * 0.5))) return null
        if (!/[가-힣]/.test(text) && runs.length > [...text].filter(tallCh).length) return null
      }
      return this.item(text, box, r.confidence)
    })
  }
}
