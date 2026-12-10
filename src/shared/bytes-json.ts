/**
 * 파싱 결과 JSON: 그림 바이트(Uint8Array)는 base64 문자열로 싣는다(CLI --format json·watch·parse-worker 공용).
 *
 * 파서는 같은 그림을 가리키는 블록들이 버퍼 하나를 함께 쓴다(HWP 도형 반복: 그림 하나를 블록 1만 6천 개가 가리킴).
 * JSON 에는 가리킴이 없어 블록마다 base64 가 다시 들어가므로 결과가 V8 문자열 한계를 넘는데, 한계에 닿을 때까지
 * 수백 MB 를 이어 붙인 뒤에야 실패했다(10MB HWP: 193초·RSS 2.5GB 뒤 OUTPUT_TOO_LARGE).
 * base64 합만으로 한계를 넘으면 이어 붙이기 전에 같은 RangeError 를 던진다. 한계 안이면 결과 글은 종전과 같다.
 */
import { constants } from "node:buffer"

export interface BytesJsonOptions {
  /** JSON.stringify 의 들여쓰기 */
  space?: number
  /** base64 합이 이 글자 수를 넘으면 직렬화 전에 RangeError (기본 V8 문자열 한계) */
  limit?: number
  /** 블록 imageData 의 바이트(data)는 싣지 않는다: 그림을 파일로 내는 참조 모드. 블록 text 가 images 의 파일 이름이다 */
  omitBlockBytes?: boolean
}

/** 값 안 Uint8Array 마다(같은 버퍼가 여러 번 나오면 나올 때마다) base64 글자 수의 합. 객체는 한 번만 걷는다(순환이 있어도 끝난다) */
function base64Total(value: unknown, omitBlockBytes: boolean): number {
  let total = 0
  const stack: unknown[] = [value]
  const seen = new Set<object>()
  while (stack.length) {
    const v = stack.pop()
    if (v instanceof Uint8Array) total += 4 * Math.ceil(v.byteLength / 3)
    else if (v && typeof v === "object" && !seen.has(v)) {
      seen.add(v)
      for (const [k, x] of Object.entries(v)) if (!(omitBlockBytes && k === "imageData")) stack.push(x)
    }
  }
  return total
}

export function stringifyWithBase64(value: unknown, opts: BytesJsonOptions = {}): string {
  const omit = opts.omitBlockBytes === true
  if (base64Total(value, omit) > (opts.limit ?? constants.MAX_STRING_LENGTH)) throw new RangeError("Invalid string length")
  return JSON.stringify(value, (key: string, v: unknown) => {
    if (omit && key === "imageData" && v && typeof v === "object") return { ...v, data: undefined }
    return v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v
  }, opts.space)
}
