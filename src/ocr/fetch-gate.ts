/**
 * 문서 하나의 선택 모델 받기(손글씨 다시 읽기)와 쪽 제한 시간.
 *
 * 종전엔 확신도 낮은 쪽마다 손글씨 rec 를 받으러 갔고(빈 쪽 2개면 두 번), 받기가 쪽 제한 시간(120초) 안에서 돌아 받기가 멈추면
 * 쪽이 OCR_FAILED 로 버려지면서 다 읽은 기본 인식 결과까지 사라졌다. 문지기(ModelFetchGate)는 모델 선택마다 문서에 한 번만 받아 보고
 * 실패도 기억하며, 받기를 기다린 시간을 재어 둔다. 쪽 제한 시간(withPageTimeout)은 그 시간을 빼고 잰다.
 */

import { ocrSelectionKey, type OcrModelSelection } from "./models.js"

export class ModelFetchGate {
  private readonly tried = new Map<string, Promise<boolean>>()
  private holding = 0
  private holdStart = 0
  private heldTotal = 0
  constructor(private readonly fetchModels: (sel: OcrModelSelection) => Promise<void>) {}

  /** 받았으면(이미 있으면) true, 받지 못했으면 false. 같은 모델 선택은 문서에서 처음 결과를 그대로 돌려준다 */
  async ensure(sel: OcrModelSelection): Promise<boolean> {
    const key = ocrSelectionKey(sel)
    let p = this.tried.get(key)
    if (!p) {
      p = this.fetchModels(sel).then(() => true, () => false)
      this.tried.set(key, p)
    }
    if (this.holding++ === 0) this.holdStart = Date.now()
    try { return await p } finally {
      if (--this.holding === 0) this.heldTotal += Date.now() - this.holdStart
    }
  }

  /** 받기를 기다린 시간 합(ms), 기다리는 중이면 지금까지 */
  heldMs(now = Date.now()): number {
    return this.heldTotal + (this.holding ? now - this.holdStart : 0)
  }
}

/** 함께 읽는 쪽들의 시계. 쪽 하나의 시간은 함께 읽는 쪽 수로 나눈 몫만 흐른다: 서로 기다린 시간으로 멀쩡한 쪽을 버리지 않고,
 *  멎은 쪽은 다른 쪽이 끝난 뒤 제 속도로 재어 끊는다 */
export class SharedClock {
  private at = Date.now()
  private fetched = 0
  private lost = 0
  private reading = 0
  constructor(private readonly gate: Pick<ModelFetchGate, "heldMs">) { this.fetched = gate.heldMs(this.at) }

  /** 쪽 하나를 읽는다. 끝날 때까지 함께 읽는 쪽으로 센다 */
  async count<T>(read: Promise<T>): Promise<T> {
    this.heldMs()
    this.reading++
    try { return await read } finally {
      this.heldMs()
      this.reading--
    }
  }

  /** 제 쪽을 읽는 데 쓰지 못한 시간 합(ms) — 모델을 받은 시간과 다른 쪽의 몫 */
  heldMs(now = Date.now()): number {
    const fetched = this.gate.heldMs(now), passed = now - this.at, own = Math.max(0, passed - (fetched - this.fetched))
    this.lost += passed - own / Math.max(1, this.reading)
    this.at = now
    this.fetched = fetched
    return this.lost
  }
}

/** 쪽 하나의 제한 시간. gate 가 받기를 기다린 시간은 빼고 잰다(받는 동안은 쪽 시간이 흐르지 않는다) */
export async function withPageTimeout<T>(promise: Promise<T>, ms: number, msg: string, gate?: Pick<ModelFetchGate, "heldMs">): Promise<T> {
  // 제한 시간으로 끝난 뒤의 원 promise 실패가 unhandled rejection 이 되지 않게 흡수
  promise.catch(() => {})
  const start = Date.now(), held0 = gate?.heldMs(start) ?? 0
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        const check = () => {
          const now = Date.now(), left = ms - (now - start - ((gate?.heldMs(now) ?? 0) - held0))
          if (left <= 0) reject(new Error(msg))
          else timer = setTimeout(check, Math.ceil(left))
        }
        timer = setTimeout(check, ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
