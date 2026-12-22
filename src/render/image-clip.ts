/**
 * 기준 크기(imgDim)가 없는 그림의 자르기 상자(imgClip)를 재는 공간. 옛 한글이 저장한 HWP 와 그것을 바꾼 HWPX 에는 기준 크기가 없는데, 상자는
 * 개체의 원래 크기(orgSz)가 아니라 그림의 제 크기에서 잰 값이다. 그림은 압축된 채로 들고 있으므로 크기를 알 만큼만 푼다
 */

import { probeImageSize } from "../hwpx/gen-image.js"
import { emfClipSpace, isEmf } from "../image/emf.js"
import { readWithin } from "../image/packed.js"
import type { RenderImage } from "./svg-content.js"
import { isWmf, wmfClipSpace, wmfOwnSize } from "./wmf-svg.js"

/** 한글이 적는 크기의 단위(HWPUNIT) */
const UNIT = 60
/**
 * 래스터 그림의 제 크기: 화소 하나를 75 HWPUNIT(96 dpi)로 보고 60 단위로 반올림한다. 파일에 적힌 해상도는 보지 않는다
 * (기준 크기가 적힌 코퍼스 그림의 66,536값 가운데 64,141값이 이 식과 같다)
 */
const pixelSize = (px: number): number => Math.round(px * 75 / UNIT) * UNIT
/** JPEG 크기를 찾느라 먼저 풀어 보는 눌린 바이트. 그 앞의 부가 정보(EXIF·색 프로필)가 더 길면 그림을 다 푼다 */
const FRONT_BYTES = 64 * 1024

/** 다 푼 바이트. 문서가 크기를 보려고 푸는 양의 상한을 넘거나 풀 수 없으면 빈 조각 */
const unpacked = (img: RenderImage): Uint8Array => { const b = readWithin(img, img.wmf.peek); return b instanceof Uint8Array ? b : new Uint8Array(0) }

/** 래스터 그림의 화소 크기(그림마다 한 번 구한다). 모르면 null */
export function imagePixels(img: RenderImage): { w: number; h: number } | null {
  if (img.px === undefined) {
    const h = img.head
    const px = h[0] === 0xff && h[1] === 0xd8 ? probeImageSize(img.front(FRONT_BYTES)) ?? probeImageSize(unpacked(img))
      : h[0] === 0x42 && h[14] === 12 ? null // 12바이트 머리 BMP 는 크기 자리가 다르다
      : probeImageSize(h)
    img.px = px && px.w > 0 && px.h > 0 ? px : null
  }
  return img.px
}

/**
 * 자르기 상자의 오른쪽·아래 끝으로 고른 기준 공간. 제 크기를 모르거나 상자가 그 밖으로 한 단위 넘게 나가면 null(부르는 쪽이 개체 원래
 * 크기로 잰다). 상자가 한 단위나 그보다 적게 작아도 자른 것이다: 한컴 PDF 는 그만큼 크게 놓은 그림을 상자로 가리거나, 끝의 한 화소를 잘라
 * 싣는다
 */
export function imageClipSpace(img: RenderImage, right: number, bottom: number): [number, number] | null {
  if (isEmf(img.head)) return emfClipSpace(img.head, right, bottom)
  // WMF 는 창 크기 레코드가 비트맵 뒤 수 MB 자리에 있기도 해 다 푼다
  if (isWmf(img.head)) return wmfClipSpace((img.wmfSize ??= { v: wmfOwnSize(unpacked(img)) }).v, right, bottom)
  const px = imagePixels(img)
  if (!px) return null
  const w = pixelSize(px.w), h = pixelSize(px.h)
  if (right > w + UNIT || bottom > h + UNIT) return null
  return [Math.max(right, w), Math.max(bottom, h)]
}
