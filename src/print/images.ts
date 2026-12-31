/**
 * PDF 에 문서의 그림을 싣는다. 본문은 "![image](image_001.png)" 처럼 이름만 적고, 인쇄 페이지는 파일과 네트워크를 읽지 않으므로
 * 넘겨받은 바이트를 data URI 로 바꿔 그 자리에 넣는다.
 */

import { detectImageMime } from "../hwp5/images.js"
import { drawableImage, imageDataUri } from "../render/page-images.js"
import { newWmfBudget } from "../render/wmf-svg.js"
import type { ExtractedImage, IRBlock } from "../types.js"

/** 그림 주소 → 바이트, 또는 parse() 결과의 images */
export type PrintImages = Record<string, Uint8Array | ArrayBuffer> | readonly Pick<ExtractedImage, "filename" | "data">[]

/** HTML 하나에 싣는 data URI 글자 수의 합: 그림 하나를 여러 번 가리키면 그때마다 센다. 넘으면 나머지는 이름만 남는다 */
const MAX_URI_CHARS = 192 * 1024 * 1024
/** kordoc 이 붙인 그림 이름. CLI 는 앞에 문서별 폴더를 적는다(images/<문서>/image_001.png) */
const KORDOC_IMAGE = /^images\/(?:[^/]+\/)?(image_\d+\.\w+)$/

/** 브라우저가 그리는 그림의 형식. TIFF 처럼 못 그리는 형식은 undefined */
function mimeOf(b: Uint8Array): string | undefined {
  const head = String.fromCharCode(...b.subarray(0, 256))
  if (/^RIFF[\s\S]{4}WEBP/.test(head)) return "image/webp"
  if (/^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml"
  return detectImageMime(b) ?? undefined
}

/** 그림 주소를 data URI 로 바꾸는 함수. 바이트가 없거나 그릴 수 없으면 undefined. EMF·WMF 는 SVG 로 바꾼다 */
export function imageSource(images: PrintImages | undefined): (src: string) => string | undefined {
  if (!images) return () => undefined
  const bytes = new Map<string, Uint8Array | ArrayBuffer>(Array.isArray(images) ? images.map(i => [i.filename, i.data]) : Object.entries(images))
  const made = new Map<string, string | undefined>(), wmf = newWmfBudget()
  let left = MAX_URI_CHARS
  const make = (key: string): string | undefined => {
    const raw = bytes.get(key)!, data = raw instanceof Uint8Array ? raw : new Uint8Array(raw), mime = mimeOf(data)
    if (!mime || data.length > left) return undefined
    const file = drawableImage({ bytes: data, mime }, wmf, left)
    return /tiff|emf|wmf/.test(file.mime) || file.bytes.length > left ? undefined : imageDataUri(file)
  }
  return src => {
    let key = src
    if (!bytes.has(key)) {
      try { key = decodeURI(src) } catch { /* 퍼센트 표기가 깨진 주소는 그대로 찾는다 */ }
      if (!bytes.has(key)) key = KORDOC_IMAGE.exec(key)?.[1] ?? key
      if (!bytes.has(key)) return undefined
    }
    if (!made.has(key)) made.set(key, make(key))
    const uri = made.get(key)
    if (!uri || uri.length > left) return undefined
    left -= uri.length
    return uri
  }
}

/** 블록 트리(자식·각주·표 칸·캡션)의 그림 블록이 들고 있는 바이트. HWP·HWPX 파서가 넣는다 */
export function blockImages(blocks: IRBlock[]): Record<string, Uint8Array> {
  const found = new Map<string, Uint8Array>()
  const walk = (list: IRBlock[] | undefined, depth: number): void => {
    if (!list || depth > 64) return
    for (const b of list) {
      if (b.type === "image" && b.text && b.imageData?.data) found.set(b.text, b.imageData.data)
      walk(b.children, depth + 1)
      walk(b.footnoteBlocks, depth + 1)
      for (const row of b.table?.cells ?? []) for (const cell of row) walk(cell.blocks, depth + 1)
      walk(b.table?.captionBlocks, depth + 1)
    }
  }
  walk(blocks, 0)
  return Object.fromEntries(found)
}
