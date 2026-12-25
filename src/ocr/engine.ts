/**
 * 내장 텍스트 OCR 엔진 — PP-OCRv5 korean (det DBNet + rec SVTR/CTC) ONNX 추론.
 *
 * 파이프라인: 페이지 RGBA → det(선 검출) → 박스 픽셀 분석(대비·행 밴드) → 라인 crop
 *   → rec 배치(CTC 인식) → 표기 후처리 → OcrItem[]
 * (좌표는 입력 픽셀 기준 top-left origin — 호출자가 PDF 좌표계로 변환).
 *
 * 전·후처리는 공식 inference.yml 스펙 그대로:
 *  - det: BGR, 긴 변 960 리사이즈(32 배수), mean/std [0.485,0.456,0.406]/[0.229,0.224,0.225],
 *         DBPostProcess thresh 0.3 / box_thresh 0.6 / unclip_ratio 1.5
 *  - rec: BGR, 높이 48 고정 비율 리사이즈 + 우측 zero-pad(최소 폭 320), (x/255-0.5)/0.5,
 *         CTC 디코드 (blank=0, 1..N=사전, N+1=공백), text_score 0.5.
 *         줄마다 따로 계산한다(ort-pool.ts). 공식처럼 여러 줄을 최대 폭까지 채워 묶으면 결과가 달라지고 CPU 에서는 더 느렸다
 * DB 후처리의 contour+minAreaRect 는 축정렬 connected-component bbox 로 근사
 * (공문서 스캔은 수평 텍스트가 지배적).
 *
 * 공식 파이프라인 밖의 보강 (근거는 bench/ocr-accuracy.mjs 코퍼스 실측, 각 모듈 주석):
 *  - 키 큰 박스(세로로 쌓인 글자)는 행 밴드로 갈라 밴드마다 인식 (line-split.ts)
 *  - 잉크 대비가 낮은 박스(배경 도안)는 인식하지 않음 — 환각 방지
 *  - 사전 밖 공문서 기호(○ △)·둥근 따옴표·천 단위 숫자 공백 복원, 점류 조각 폐기 (postprocess.ts)
 *  - 결과 좌표는 det 박스(unclip 여백) 대신 박스 안 잉크 외곽 — 텍스트층 아이템과 같은 기하
 *
 * 의존성(onnxruntime-node, sharp)은 optional — 미설치 시 create()가 명확한 에러.
 * 모델 미다운로드 시에도 즉시 실패 — 호출자가 ensureOcrModels() 먼저.
 *
 * 나눈 모듈: 읽은 글을 고르고 되살리고 다시 읽는 본체는 page-read.ts, 타입·조율 값·문턱값은 engine-params.ts, CTC 디코드·연결 성분 박스는 engine-decode.ts, 줄·행 표지는 row-marks.ts,
 * 숫자 다시 읽기 판정은 number-reread.ts, 의존성·모델 파일 읽기는 engine-load.ts(공개 이름은 여기서 다시 내보낸다)
 */

import type { InferenceSession } from "onnxruntime-node"
import { createHash } from "crypto"
import { readFile } from "fs/promises"
import { basename } from "path"
import { KordocError } from "../utils.js"
import { DEFAULT_OCR_MODELS, OCR_DET_MODEL, type OcrModelSelection, type OcrModelSource, ocrSelectionKey, ocrSourcePath, parseCharacterDict } from "./models.js"
import { forgetInk, grayCrop, inkStats } from "./ink.js"
import { tallInkCount } from "./line-split.js"
import { lineCrop, detInput, fillRecInput, type Box, type LineCrop, REC_HEIGHT } from "./crop.js"
import { giveUpOrtPool, LineError, type LineInput, type LineOutput, type ModelRef, ortPool } from "./ort-pool.js"
import { mergeRowOverlaps, mergedParts } from "./row-merge.js"
import { createOrtSession, disableOrtTelemetry, ortProvidersSetting } from "./runtime-env.js"
import { ctcCandidates } from "./ctc-beam.js"
import type { OcrLineCandidate } from "../types.js"
import { type OcrItem, type OcrPageStats, type OcrTuning, DEFAULT_OCR_TUNING, DET_MIN_SIZE, DET_MAX_BOXES, REC_MIN_WIDTH, MAX_READS, KEEP_MARGIN, detInputSize, DET_MEAN, DET_STD, type SharpFactory, type LineJob, above, nearScore } from "./engine-params.js"
import { type CellRule, lineJobs, type LineRead, PageRead, type Reading, type RowRule, tallCh } from "./page-read.js"
import { ctcDecode, certainBoxes, componentBoxes, decodeSteps, topSteps } from "./engine-decode.js"
import { tryImport, verifiedBytes } from "./engine-load.js"
export { DEFAULT_OCR_TUNING, DET_MAX_LONG_SIDE, detInputSize, above, CloseCall } from "./engine-params.js"
export type { OcrItem, OcrPageStats, OcrTuning } from "./engine-params.js"
export { badThousands, singleNumberText, rereadDecimalPair, rereadNumberText } from "./number-reread.js"
export { rowHeadDashes, rowTailBoxes, joinGapLeaders, rowHeadBoxes, valleyRow, midBlankRow, placeholderSquares, footerInkBox, closingParens } from "./row-marks.js"
export { lineChars, ctcDecode, componentBoxes } from "./engine-decode.js"
export type { CharScore } from "./engine-decode.js"

export type PageRecognizer = Pick<OcrEngine, "recognizePage">

export class OcrEngine {
  /** 읽은 crop — 화소가 같으면 다시 계산하지 않는다 (readCrop) */
  private reads = new Map<string, Promise<CropRead | null>>()
  /** GPU 로 검출한 쪽 수 */
  private gpuPages = 0

  private constructor(
    private det: InferenceSession,
    /** 이 스레드에서 읽을 때만 여는 rec 세션 */
    private recSession: { opened?: Promise<InferenceSession>; open: () => Promise<InferenceSession> },
    private recModel: ModelRef,
    private dict: string[],
    private ort: typeof import("onnxruntime-node"),
    private sharp: SharpFactory,
    /** GPU 로도 검출할 내장 det 모델 — 로컬 모델은 GPU 오차를 재 보지 않아 CPU 로만 돈다 */
    private detModel?: ModelRef & { gpuArea: number },
  ) {}

  static async create(models: OcrModelSelection = DEFAULT_OCR_MODELS): Promise<OcrEngine> {
    disableOrtTelemetry()
    const [ortMod, sharpModRaw] = await Promise.all([
      tryImport<typeof import("onnxruntime-node")>("onnxruntime-node", () => import("onnxruntime-node")),
      tryImport<{ default?: SharpFactory } & SharpFactory>(
        "sharp",
        () => import("sharp") as unknown as Promise<{ default?: SharpFactory } & SharpFactory>,
      ),
    ])
    const sharpAny = sharpModRaw as { default?: SharpFactory } | SharpFactory
    const sharpMod: SharpFactory =
      typeof sharpAny === "function" ? sharpAny : (sharpAny.default ?? (sharpAny as unknown as SharpFactory))

    const sessionOpts: import("onnxruntime-node").InferenceSession.SessionOptions = {
      graphOptimizationLevel: "all",
      logSeverityLevel: 3, // paddle2onnx 변환 잔여물 W 로그 폭주 억제
    }
    // 내장 모델은 캐시 경로에서 바로(ensureOcrModelsFor 가 검증), 로컬 파일은 한 번 읽은 바이트를 대조해 그 바이트로 연다 —
    // 대조 뒤 파일이 바뀌어도 검증하지 않은 바이트를 올리지 않는다. 로컬 파일을 모두 대조한 뒤에 세션을 만든다(하나가 틀리면 아무것도 안 올린다)
    const local = (s: OcrModelSource) => "spec" in s ? Promise.resolve(null) : verifiedBytes(s)
    const [detBytes, recBytes, dictBytes] = await Promise.all([local(models.det), local(models.rec), local(models.dict)])
    const eps = ortProvidersSetting()
    const session = (s: OcrModelSource, bytes: Uint8Array | null) =>
      bytes
        ? createOrtSession(o => ortMod.InferenceSession.create(bytes, o), sessionOpts).catch((e: unknown) => {
          // KORDOC_ORT_PROVIDERS 로 지정한 EP 를 못 쓸 때도 여기로 온다 — 원인을 함께 보여 준다
          throw new KordocError(`OCR 모델을 열지 못했습니다: ${basename(ocrSourcePath(s))} — ONNX 모델이 아니거나 손상됐거나 EP(${eps ?? "cpu"})를 쓸 수 없습니다: ${(e as Error).message}`)
        })
        : createOrtSession(o => ortMod.InferenceSession.create(ocrSourcePath(s), o), sessionOpts).catch((e: unknown) => {
          // 기본값은 기존 오류 그대로 두고, EP 를 직접 지정했을 때만 원인을 보여 준다
          if (!eps) throw e
          throw new KordocError(`OCR 세션을 만들지 못했습니다 — KORDOC_ORT_PROVIDERS(${eps}) 를 확인하세요: ${(e as Error).message}`)
        })
    const rec: OcrEngine["recSession"] = { open: () => rec.opened ??= session(models.rec, recBytes) }
    const [det, dictYml] = await Promise.all([
      session(models.det, detBytes),
      dictBytes ? new TextDecoder().decode(dictBytes) : readFile(ocrSourcePath(models.dict), "utf-8"),
      // 로컬 모델과 직접 지정한 EP 는 열어 봐야 맞는지 안다. 내장 모델은 워커가 연다
      recBytes || eps ? rec.open() : undefined,
    ])
    const dict = parseCharacterDict(dictYml)
    if (dict.length === 0) {
      throw "spec" in models.dict
        ? new Error("OCR 사전 파싱 실패 — 모델 캐시를 삭제 후 재다운로드하세요")
        : new KordocError(`OCR 사전 파싱 실패 — ${basename(models.dict.file.path)} 에 PostProcess.character_dict 목록이 없습니다`)
    }

    // 내장 rec 모델은 그래프 끝이 Softmax 라 출력이 확률이다. 로컬 모델은 모른다
    const ref = (s: OcrModelSource, bytes: Uint8Array | null): ModelRef => ({ softmax: "spec" in s, key: ocrSelectionKey({ det: s, rec: s, dict: s }), source: bytes ?? ocrSourcePath(s) })
    return new OcrEngine(det, rec, ref(models.rec, recBytes), dict, ortMod, sharpMod,
      "file" in models.det ? undefined : { ...ref(models.det, null), gpuArea: models.det.spec === OCR_DET_MODEL ? GPU_DET_AREA : GPU_DET_AREA_OTHER })
  }

  /** onnxruntime-node 1.14+ InferenceSession.release() — 구버전은 무시 */
  async destroy(): Promise<void> {
    this.reads.clear()
    for (const s of [this.det, await this.recSession.opened]) {
      const rel = (s as unknown as { release?: () => Promise<void> } | undefined)?.release
      if (typeof rel === "function") {
        try { await rel.call(s) } catch { /* ignore */ }
      }
    }
  }

  /**
   * 페이지 RGBA 픽셀 → 텍스트 라인 인식. 반환 좌표는 입력 픽셀 기준, 라인은 위→아래·좌→우 정렬.
   * @param stats 버린 줄 수·돌릴 각 같은 관측값 출력. 돌려야 할 쪽이면 pageRotation 만 적고 빈 목록을 낸다
   */
  async recognizePage(
    rgba: Uint8Array, width: number, height: number, stats?: OcrPageStats, tuning: Readonly<OcrTuning> = DEFAULT_OCR_TUNING,
    cellRules: CellRule[] = [], rowRules: RowRule[] = [],
  ): Promise<OcrItem[]> {
    if (width < DET_MIN_SIZE || height < DET_MIN_SIZE) return []
    forgetInk(rgba)
    const page: Reading = { limit: tuning.slack ?? 0, slack: 0, each: new Map() }
    const detected = await this.detect(rgba, width, height, tuning, stats)
    const reader = new PageRead((jobs, nBest = 0, nAlternatives) => this.recognizeJobs(rgba, width, jobs, nBest, nAlternatives, page), rgba, width, height, tuning, page, cellRules)
    if (stats) {
      stats.detected = detected.length
      const turn = await reader.turned(detected)
      if (turn) { stats.pageRotation = turn; return [] }
    }
    // 검출기가 글자 중간에서 끊은 글줄은 가르기 전에 다시 잇는다(row-merge.ts) — 칸 경계를 넘어 이어진 상자는 경계선에서 다시 갈린다
    const items = await reader.lines(tuning.postprocess ? await this.confirmRowMerges(rgba, width, detected, mergeRowOverlaps(rgba, width, detected), tuning, page) : detected, rowRules, stats)
    if (stats) stats.slack = { worst: page.slack, each: page.each }
    return items
  }

  /** 주어진 줄 상자를 검출 없이 읽는다 (page-read signedLines) */
  async recognizeLines(rgba: Uint8Array, width: number, boxes: Box[], tuning: Readonly<OcrTuning> = DEFAULT_OCR_TUNING): Promise<Array<OcrItem | null>> {
    return new PageRead(jobs => this.recognizeJobs(rgba, width, jobs), rgba, width, rgba.length / 4 / width, tuning, CPU_ONLY).signedLines(boxes)
  }

  // ─── det ─────────────────────────────────────────────

  /** 글줄 상자. 손글씨 rec 로 다시 읽거나 오차 큰 줄만 다시 읽을 때 같은 래스터를 또 검출하지 않는다(forgetDetections) */
  private async detect(rgba: Uint8Array, width: number, height: number, tuning: Readonly<OcrTuning>, stats?: OcrPageStats): Promise<Box[]> {
    const key = [this.detModel?.key, width, height, tuning.detLongSide, tuning.detThresh, tuning.detBoxThresh, tuning.detUnclip].join("|"), known = detections.get(rgba)
    const found = this.detModel && known?.key === key ? known : { key, ...await this.findBoxes(rgba, width, height, tuning) }
    if (this.detModel) detections.set(rgba, found)
    if (stats) stats.truncatedBoxes = found.truncated
    return found.boxes
  }

  private async findBoxes(rgba: Uint8Array, width: number, height: number, tuning: Readonly<OcrTuning>): Promise<{ boxes: Box[]; truncated: number }> {
    const { dw, dh } = detInputSize(width, height, tuning.detLongSide), sx = width / dw, sy = height / dh
    const rgb = await this.sharp(rgba, { raw: { width, height, channels: 4 } }).resize(dw, dh, { fit: "fill" }).removeAlpha().raw().toBuffer()
    const raw = await this.gpuBoxes(rgb, dw, dh, tuning) ?? componentBoxes(await this.detMap(rgb, dw, dh), dw, dh, tuning.detThresh, tuning.detBoxThresh)
    const boxes = raw.slice(0, DET_MAX_BOXES).flatMap(rb => {
      // unclip: DB 는 학습 시 텍스트 영역을 수축시키므로 검출 박스를 되팽창
      const bw = rb.x2 - rb.x1 + 1, bh = rb.y2 - rb.y1 + 1, delta = (bw * bh * tuning.detUnclip) / (2 * (bw + bh))
      const x = Math.max(0, Math.floor((rb.x1 - delta) * sx)), y = Math.max(0, Math.floor((rb.y1 - delta) * sy))
      const w = Math.min(width, Math.ceil((rb.x2 + 1 + delta) * sx)) - x, h = Math.min(height, Math.ceil((rb.y2 + 1 + delta) * sy)) - y
      return w < DET_MIN_SIZE || h < DET_MIN_SIZE ? [] : [{ x, y, w, h }]
    })
    return { boxes, truncated: Math.max(0, raw.length - DET_MAX_BOXES) }
  }

  /** 검출 확률맵 — 이 스레드의 CPU 세션으로 */
  private async detMap(rgb: Uint8Array, dw: number, dh: number): Promise<Float32Array> {
    const tensor = new this.ort.Tensor("float32", detInput(rgb, dw * dh, DET_MEAN, DET_STD), [1, 3, dh, dw])
    const map = (await this.det.run({ [this.det.inputNames[0]]: tensor }))[this.det.outputNames[0]].data as Float32Array
    // 확률맵을 줄여 내는 로컬 모델은 상자가 엉뚱한 자리에 난다
    if (map.length < dw * dh) throw new KordocError(`OCR det 출력 ${map.length}칸이 입력 ${dw}×${dh} 보다 작습니다 — 입력과 같은 크기의 확률맵을 내는 모델을 지정하세요(ocrDet)`)
    return map
  }

  /** 켜져 있는 GPU 로 잰 검출 상자. GPU 가 없거나, 그 오차로 상자가 달라질 수 있으면 null — CPU 로 잰다 */
  private async gpuBoxes(rgb: Uint8Array, dw: number, dh: number, tuning: Readonly<OcrTuning>): Promise<ReturnType<typeof certainBoxes>> {
    const model = this.detModel, pool = model && ortPool()
    if (!pool?.ready || dw * dh > model!.gpuArea) return null
    const map = await pool.read(model!, { rgb, w: dw, width: dw, height: dh }, false).then(r => r.data!, () => null)
    if (!map) return null
    // 처음 쪽과 GPU_DET_AUDIT 쪽마다 CPU 로도 재어 오차가 상한 안인지 본다
    if (this.gpuPages++ % GPU_DET_AUDIT === 0) {
      const cpu = await this.detMap(rgb, dw, dh)
      if (map.some((v, i) => !(Math.abs(v - cpu[i]) <= GPU_DET_ERROR))) pool.dropGpu(new Error("CPU 와 다른 검출값을 냈습니다"))
      return componentBoxes(cpu, dw, dh, tuning.detThresh, tuning.detBoxThresh)
    }
    return certainBoxes(map, dw, dh, tuning.detThresh, tuning.detBoxThresh, GPU_DET_ERROR)
  }

  // ─── rec ─────────────────────────────────────────────

  /**
   * 합친 상자(row-merge.ts)를 읽어 보고 받는다. 잉크가 겹쳐도 따로 읽어 멀쩡한 줄은 합치면 오히려 틀렸다: 글자 크기가 다른 이름표와
   * 설명("PDF" + "스캔 · 도장 · 서식" 에서 가운뎃점 탈락), 작은 글 스캔("홀수형" 0.97 + "(Odd number type)" → "수_(Odd…" 0.95),
   * 목차 줄과 리더 뒤 쪽 번호("[표 Ⅱ-19] …" 의 Ⅱ 가 II 로). 합친 줄이 이음매에서 먼 바깥 글자와 띄어쓰기를 그대로 읽고,
   * 원 상자 어느 것보다 또렷하거나(함평 목차 "부서를" 0.79 + "별" 0.99 → "부서별" 1.00), 원 상자들의 글을 이음매 글자만 빼고 그대로
   * 담으면서 가장 흐린 원 상자보다 또렷할 때만("02-01-01 고" 0.91 + "교통수단별 …" → "02-01-01 교통수단별 …" 0.98) 받는다.
   * 원 상자도 본 경로처럼 끝자락 지운 crop 과 그대로를 둘 다 읽어 높은 쪽으로 견준다
   */
  private async confirmRowMerges(rgba: Uint8Array, width: number, detected: Box[], merged: Box[], tuning: Readonly<OcrTuning>, page: Reading = CPU_ONLY): Promise<Box[]> {
    const parts = mergedParts(detected, merged)
    if (!parts.size) return merged
    const jobs = [...new Set([...parts.keys(), ...[...parts.values()].flat()])].flatMap((b, group) => {
      const gray = grayCrop(rgba, width, b)
      return lineJobs(b, group, gray, inkStats(gray), tuning)
    })
    const res = await this.recognizeJobs(rgba, width, jobs, 0, undefined, page), best = new Map<Box, { text: string; spaces: number; score: number }>()
    jobs.forEach(({ box, keep }, i) => {
      const raw = res[i]?.text.trim() ?? "", text = raw.replace(/\s/g, ""), score = text ? res[i]!.confidence - (keep ? KEEP_MARGIN : 0) : 0, cur = best.get(box)
      // 둘 다 못 읽었으면 견줄 것이 없다
      if (!cur || (text || cur.text) && above(score, cur.score, page)) best.set(box, { text, spaces: raw.length - text.length, score })
    })
    return merged.flatMap(u => {
      const own = parts.get(u)
      if (!own) return [u]
      // 안 읽힌 원 상자(점·선 조각)는 신뢰도 견줌에서 뺀다 — 넣으면 가장 흐린 쪽이 0 이 되어 무엇이든 받는다
      const whole = best.get(u)!, each = own.map(b => ({ b, ...best.get(b)! })), scores = each.map(r => r.score).filter(v => v !== 0 && above(v, 0, page))
      if (!scores.length) return [u]
      // 이음매에서 먼 바깥 절반은 합쳐 읽어도 그대로여야 한다 — 맨 왼쪽 상자 글의 앞 절반으로 시작하고 맨 오른쪽 상자 글의 뒤 절반으로 끝난다
      const first = each.reduce((a, r) => (r.b.x < a.b.x ? r : a)), last = each.reduce((a, r) => (r.b.x > a.b.x ? r : a))
      const ends = whole.text.startsWith(first.text.slice(0, Math.ceil(first.text.length / 2))) && whole.text.endsWith(last.text.slice(last.text.length >> 1))
      // 이음매에 닿는 끝 글자는 조각을 읽은 것일 수 있다 — 왼쪽에 이웃이 있으면 첫 글자, 오른쪽에 있으면 끝 글자를 빼고 견준다
      const kept = each.every(({ b, text }) => whole.text.includes(text.slice(b.x > first.b.x ? 1 : 0, b.x < last.b.x ? -1 : undefined)))
      // 합친 crop 은 원 상자보다 높아 글자가 작게 들어간다 — 낱말 사이가 붙어 읽히면(이음매마다 하나는 조각 글자 옆 공백일 수 있다) 되돌린다
      const spaced = whole.spaces >= each.reduce((n, r) => n + r.spaces, 0) - (own.length - 1)
      return ends && spaced && (above(whole.score, Math.max(...scores), page) || (kept && above(whole.score, Math.min(...scores), page))) ? [u] : own
    })
  }

  /** 라인 작업들을 인식한다 — 결과는 jobs 순서 */
  private async recognizeJobs(
    rgba: Uint8Array,
    pageW: number,
    jobs: LineJob[],
    /** 줄마다 읽기 후보를 이 개수까지 함께 구한다 (0 이면 구하지 않는다) */
    nBest = 0,
    /** 글자마다 신뢰도와 대안 이 개수까지를 함께 구한다 (없으면 구하지 않는다) */
    nAlternatives?: number,
    page: Reading = CPU_ONLY,
  ): Promise<Array<LineRead | null>> {
    const crops = jobs.map(j => lineCrop(rgba, pageW, j.box, j.rot, j.keep, j.stretch))
    const results: Array<LineRead | null> = new Array(jobs.length).fill(null)
    // 긴 줄부터 맡겨야 여러 워커가 엇비슷하게 끝난다
    const order = crops.map((_, i) => i).sort((a, b) => crops[b].w - crops[a].w)
    await Promise.all(order.map(async i => {
      const r = await this.readCrop(crops[i], nBest, nAlternatives, page.limit)
      if (!r) return
      if (r.slack > page.slack) page.slack = r.slack
      // 신뢰도가 같은 줄이 또 있으면 큰 오차를 남긴다
      if (page.limit) page.each.set(r.confidence, Math.max(r.slack, page.each.get(r.confidence) ?? 0))
      results[i] = placeRead(r, rgba, pageW, jobs[i], crops[i].w)
    }))
    return results
  }

  /**
   * crop 하나의 글. 방향 표본·이어 붙이기 판정이 읽은 crop 을 본 인식이 또 읽으므로(영수증 줄의 25%) 같은 화소는 한 번만 계산한다.
   * GPU 로 읽어 둔 것은 오차가 limit 안일 때만 쓴다
   */
  private async readCrop(crop: LineCrop, nBest: number, nAlternatives: number | undefined, limit: number): Promise<CropRead | null> {
    const key = `${crop.w}:${nBest}:${nAlternatives}:${createHash("sha1").update(crop.rgb).digest("base64")}`
    let read = this.reads.get(key)
    if (!read || ((await read)?.slack ?? 0) > limit) {
      read = this.inferCrop(crop, nBest, nAlternatives, limit)
      read.catch(() => this.reads.delete(key))
      this.reads.set(key, read)
      if (this.reads.size > MAX_READS) this.reads.delete(this.reads.keys().next().value!)
    }
    return read
  }

  private async inferCrop({ rgb, w }: LineCrop, nBest: number, nAlternatives: number | undefined, limit: number): Promise<CropRead | null> {
    const width = Math.max(REC_MIN_WIDTH, w), full = nBest > 0 || nAlternatives !== undefined
    const { T, C, steps, data, approx } = await this.computeLine({ rgb, w, width, full }, !limit)
    // CTC 클래스 = blank + 사전 + 공백 — 사전과 짝이 아닌 rec 모델은 글자를 엉뚱하게 옮긴다(로컬 모델 교체 시 실수)
    if (C !== this.dict.length + 2) throw new KordocError(`OCR rec 출력 클래스 ${C}개가 사전 ${this.dict.length}자 + 2 와 다릅니다 — 모델에 맞는 사전(ocrRecDict)을 지정하세요`)
    const read = steps ? decodeSteps(steps, this.dict) : { spread: 0, ...ctcDecode(data!, T, C, this.dict, nAlternatives, this.recModel.softmax) }
    const { spread = 0, text, confidence = 0 } = read ?? {}, slack = approx ? GPU_SLACK * spread + 2e-6 : 0
    // GPU 로 읽은 줄은 빈 줄이거나(고장 난 GPU 의 NaN 도 빈 줄로 읽힌다) 글자가 갈릴 수 있거나 오차가 크거나 신뢰도가 문턱에 붙었으면 CPU 로 다시 읽는다
    if (approx && (!text || steps!.close || slack > limit || nearScore(confidence, slack))) return this.inferCrop({ rgb, w }, nBest, nAlternatives, 0)
    if (!text) return null
    const candidates = nBest > 0 ? ctcCandidates(data!, T, C, this.dict, nBest) : undefined
    const { spread: _, ...rest } = read as NonNullable<ReturnType<typeof decodeSteps>>
    return { ...rest, slack, stepW: width / T, end: (w * T) / width + 1, ...(candidates?.length ? { candidates } : {}) }
  }

  /** rec 모델 계산 — 워커 풀에서, 풀을 못 쓰면 이 스레드에서 */
  private async computeLine(line: LineInput, exact: boolean): Promise<LineOutput> {
    try {
      const out = await ortPool()?.read(this.recModel, line, exact)
      if (out) return out
    } catch (e) { if (!(e instanceof LineError)) giveUpOrtPool(e) } // 모델이 틀렸으면 아래에서 같은 오류가 난다
    const rec = await this.recSession.open(), x = new Float32Array(3 * REC_HEIGHT * line.width)
    fillRecInput(line.rgb, line.w, line.width, x)
    const out = (await rec.run({ [rec.inputNames[0]]: new this.ort.Tensor("float32", x, [1, 3, REC_HEIGHT, line.width]) }))[rec.outputNames[0]]
    const data = out.data as Float32Array, [, T, C] = out.dims
    return line.full ? { T, C, data } : { T, C, steps: topSteps(data, 0, T, C, this.recModel.softmax) }
  }
}

const CPU_ONLY: Reading = Object.freeze({ limit: 0, slack: 0, each: new Map() })

/** 래스터마다 마지막으로 검출한 상자 */
const detections = new WeakMap<Uint8Array, { key: string; boxes: Box[]; truncated: number }>()
/** 래스터를 고쳐 썼을 수 있을 때 — 기억한 상자를 잊는다 */
export const forgetDetections = (rgba: Uint8Array): void => { detections.delete(rgba) }

/** GPU 신뢰도의 오차 상한 = 이 값 × p(1-p) 의 평균 + 2e-6 — 실제 줄 3,575개에서 CPU 와의 차가 이 상한의 19% 를 넘지 않았다 */
const GPU_SLACK = 0.015

/** GPU 검출 확률의 오차 상한 — CPU 와의 차가 가장 큰 화소가 긴 변 960 인 250쪽에서 0.00014, 1600 인 420쪽에서 0.00034 였다 */
const GPU_DET_ERROR = 5e-4
/** GPU 로 검출하는 입력 넓이의 상한(긴 변 1600 인 A4). 오차는 입력이 클수록 커져 1920 부터 위 상한을 넘는 쪽이 있다(4096 은 0.013).
 *  골라 쓰는 검출 모델은 긴 변 960 까지만 맡긴다: v6 medium 은 1600 에서 38쪽 가운데 3쪽이 0.0008 까지 어긋났다 */
const GPU_DET_AREA = 1600 * 1152
const GPU_DET_AREA_OTHER = 960 * 704
const GPU_DET_AUDIT = 32

/** crop 하나를 읽은 결과 — stepW 는 CTC 시점 하나가 덮는 모델 입력 폭, end 는 crop 이 끝나고 채운 자리가 시작하는 시점, slack 은 신뢰도 오차 상한(CPU 로 읽었으면 0) */
type CropRead = NonNullable<ReturnType<typeof ctcDecode>> & { stepW: number; end: number; slack: number; candidates?: OcrLineCandidate[] }

/** crop 결과를 쪽의 줄로 옮긴다: 시점 폭을 원본 픽셀로 바꾸고, 채운 자리(crop 폭 밖)에 지어낸 글자를 버린다. 남은 글자가 없으면 못 읽은 줄(null)이다 */
function placeRead({ stepW, end, slack: _, ...r }: CropRead, rgba: Uint8Array, pageW: number, job: LineJob, cropW: number): LineRead | null {
  // crop 은 높이 48 로 줄인 뒤 모델 입력 폭까지 오른쪽을 채웠다 (회전 crop 은 세로 축)
  const placed: LineRead = { ...r, stepPx: stepW * ((job.rot === 0 ? job.box.w : job.box.h) / cropW) }
  // CTC 는 짧은 박스의 진짜 끝 글자도 마지막 시점에 찍어("54" → 시점 36·39) 자리만으로는 못 가른다. crop 안 키 큰 잉크 덩어리보다 키 큰 글자가 많을
  // 때 남는 것만 지어낸 것으로 버린다 — 칸에 "/" 하나만 든 박스가 "/)"·"(/:)" 로 읽혔다(여수 인원표). 점·쉼표류는 덩어리로 안 세니 그대로 둔다.
  // "(cid:9)" 환각은 restoreSymbols 가 통째로 걷도록 손대지 않는다. crop 안 글자가 두 자 이하인 작은 박스만 — 긴 낱말은 그림 성분이 글자 높이를
  // 부풀려 소문자를 덩어리로 못 세었다("ToContent" → "ToCont")
  const chars = [...r.text]
  if (job.rot !== 0 || chars.length !== r.steps.length || !r.steps.some(t => t > end) || r.text.includes("(cid:")) return placed
  const inside = chars.filter((c, i) => r.steps[i] <= end && tallCh(c)).length
  if (inside > 2) return placed
  const g = grayCrop(rgba, pageW, job.box)
  let budget = tallInkCount(g, job.box.w, job.box.h, inkStats(g)) - inside
  const keep = chars.map((c, i) => r.steps[i] <= end || !tallCh(c) || budget-- > 0)
  if (!keep.includes(true)) return null
  return { ...placed, text: chars.filter((_, i) => keep[i]).join(""), steps: r.steps.filter((_, i) => keep[i]), ...(r.charScores && { charScores: r.charScores.filter((_, i) => keep[i]) }) }
}

// ─── 엔진 캐시 (watch/서버 장기 실행에서 세션 재사용) — 모델 선택마다 하나 ───
const engines = new Map<string, Promise<OcrEngine>>()

export function getOcrEngine(models: OcrModelSelection = DEFAULT_OCR_MODELS): Promise<OcrEngine> {
  const key = ocrSelectionKey(models)
  let p = engines.get(key)
  if (!p) {
    p = OcrEngine.create(models).catch(err => {
      engines.delete(key) // 실패는 캐시하지 않음 — 모델 설치 후 재시도 가능
      throw err
    })
    engines.set(key, p)
  }
  return p
}
