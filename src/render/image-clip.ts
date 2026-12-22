/**
 * 기준 크기(imgDim)가 없는 그림의 자르기 상자(imgClip)를 재는 공간. 그림은 압축된 채로 들고 있으므로 크기를 봐야 하는 WMF 만 푼다
 */

import { readWithin } from "../image/packed.js"
import type { RenderImage } from "./svg-content.js"
import { isWmf, wmfClipSpace, wmfOwnSize } from "./wmf-svg.js"

/** 다 푼 바이트. 문서가 크기를 보려고 푸는 양의 상한을 넘거나 풀 수 없으면 빈 조각 */
const unpacked = (img: RenderImage): Uint8Array => { const b = readWithin(img, img.wmf.peek); return b instanceof Uint8Array ? b : new Uint8Array(0) }

/** 자르기 상자의 오른쪽·아래 끝으로 고른 기준 공간. WMF 가 아니거나 고를 수 없으면 null(부르는 쪽이 개체 원래 크기로 잰다) */
export function imageClipSpace(img: RenderImage, right: number, bottom: number): [number, number] | null {
  // WMF 는 창 크기 레코드가 비트맵 뒤 수 MB 자리에 있기도 해 다 푼다
  return isWmf(img.head) ? wmfClipSpace((img.wmfSize ??= { v: wmfOwnSize(unpacked(img)) }).v, right, bottom) : null
}
