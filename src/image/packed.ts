/**
 * 압축된 채로 두고 쓸 때 푸는 그림. 렌더가 구역이 참조하는 그림을 모두 풀어 들면 압축 안 된 BMP 가 많은 문서는 수백 MB 라, 합계 상한에 걸린
 * 뒤 그림이 빠졌다. 조판은 앞 조각(head)만 보고, 쪽 SVG 를 조립할 때 그 쪽이 쓰는 그림만 풀어 싣고 놓는다
 */

import { constants, inflateRawSync } from "zlib"

export interface PackedImage {
  /** 앞 바이트(형식 판정용, 64바이트까지) */
  head: Uint8Array
  /** 눌린 바이트의 앞 n 바이트에 든 만큼(JPEG 크기처럼 head 뒤에 적힌 것을 볼 때). 들고 있지 않고 부를 때마다 푼다 */
  front: (n: number) => Uint8Array
  /** 푼 바이트: 들고 있지 않고 부를 때마다 푼다. 풀린 크기가 max 를 넘으면 그 크기(모르면 Infinity), 풀 수 없으면 null */
  read: (max: number) => Uint8Array | number | null
}

/**
 * budget 에 남은 만큼까지 풀고 푼 양을 뺀다. max 를 넘은 그림은 max 만큼 푼 것으로 세고(적힌 크기만 보고 풀지 않았어도 같다), 깨진 그림은
 * 푼 양을 알 수 없어 걸린 시간으로 센다(1ms 를 1MB 로): 끝만 깨뜨린 200MB 그림 수백 장도 상한에 걸린다
 */
export function readWithin(img: PackedImage, budget: { left: number }, max = Infinity): Uint8Array | number | null {
  const cap = Math.min(max, budget.left), t0 = performance.now(), r = img.read(cap)
  budget.left -= r === null ? (performance.now() - t0) * 1048576 : typeof r === "number" ? Math.min(r, cap) : r.length
  return r
}

const HEAD_BYTES = 64

/** 이미 풀려 있는 그림 */
export function plainImage(bytes: Uint8Array): PackedImage {
  return { head: bytes.subarray(0, HEAD_BYTES), front: n => bytes.subarray(0, n), read: max => bytes.length > max ? bytes.length : bytes }
}

/** 눌린 바이트의 앞 n 바이트만 풀어 낸 조각. 풀 수 없거나 1MB 넘게 풀리면(그림 머리가 아니라 같은 값을 눌러 담은 것) 빈 조각 */
export function inflatedFront(packed: Uint8Array, n: number, inflate: (data: Uint8Array, options: { finishFlush: number; maxOutputLength: number }) => Uint8Array = inflateRawSync): Uint8Array {
  try {
    return inflate(packed.subarray(0, n), { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 1 << 20 })
  } catch {
    return new Uint8Array(0)
  }
}

/** 그림 머리(head): 눌린 앞 512바이트를 풀어 낸 조각의 앞부분. 풀 수 없으면 빈 조각 */
export const inflatedHead = (packed: Uint8Array, inflate?: Parameters<typeof inflatedFront>[2]): Uint8Array =>
  new Uint8Array(inflatedFront(packed, 512, inflate).subarray(0, HEAD_BYTES))
