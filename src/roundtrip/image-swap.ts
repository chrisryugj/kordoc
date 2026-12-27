/**
 * patch 그림 교체 (#271): 편집본에서 그림 경로만 바뀐 곳(본문 그림 줄·표 칸 그림)은 개체 틀(크기·위치·테두리)을
 * 그대로 두고 그림 데이터만 바꾼다. 형식별 적용(HWPX BinData 파트·HWP BinData 스트림)은 각 패처가 한다.
 *
 * 같은 그림 데이터를 문서 여러 곳에서 부르면(로고 반복 등) 한 곳만 바꿀 수 없어 건너뛴다.
 */

import type { ExtractedImage } from "../types.js"
import type { MdUnit } from "./markdown-units.js"
import type { AlignedPair } from "./markdown-units.js"
import { probeImageSize } from "../hwpx/gen-image.js"

/** 새 그림 바이트: 마크다운 경로 → 바이트, 또는 경로를 받아 읽는 함수 */
export type PatchImageSource = Record<string, Uint8Array> | ((url: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined)

export interface ImageSwap {
  /** 원본 추출 그림 이름 (image_001.bmp) */
  origName: string
  /** 편집본에 쓴 새 그림 경로 */
  url: string
  /** 편집 유닛 번호·그 유닛 안 몇 번째 그림인지 (검증용 이름 맞추기) */
  ei: number
  nth: number
}

// 마크다운 그림 ![..](경로) 과 병합 표(HTML)의 <img src="경로">
const IMG_RE = /!\[[^\]]*\]\(([^)\s]+)\)|<img\s[^>]*?\bsrc="([^"]+)"/g
const urlOf = (m: RegExpMatchArray): string => m[1] ?? m[2]
const baseName = (u: string): string => u.slice(Math.max(u.lastIndexOf("/"), u.lastIndexOf("\\")) + 1)

/** k 번째 그림 경로를 f(경로) 로 바꾼 글 */
function mapNth(text: string, f: (k: number, url: string) => string | null): string {
  let k = 0
  return text.replace(IMG_RE, (all, a?: string, b?: string) => {
    const url = (a ?? b)!
    const to = f(k++, url)
    return to === null ? all : all.replace(a !== undefined ? `(${url})` : `"${url}"`, () => (a !== undefined ? `(${to})` : `"${to}"`))
  })
}

/**
 * 짝지은 유닛에서 그림 경로만 바뀐 자리를 모으고, 편집 유닛의 그 경로는 원본 경로로 되돌린다
 * (남은 글 편집은 기존 경로가 처리. 그림이 바뀌어 "이미지 변경 미지원"으로 유닛 전체가 건너뛰지 않게).
 * 그림 수가 다르면(추가·삭제) 손대지 않는다
 */
export function takeImageSwaps(pairs: Iterable<AlignedPair>, orig: MdUnit[], edited: MdUnit[]): ImageSwap[] {
  const swaps: ImageSwap[] = []
  for (const [oi, ei] of pairs) {
    if (oi === null || ei === null) continue
    const o = [...orig[oi].raw.matchAll(IMG_RE)].map(urlOf), e = [...edited[ei].raw.matchAll(IMG_RE)].map(urlOf)
    if (!o.length || o.length !== e.length) continue
    const changed = new Set(o.flatMap((u, k) => (baseName(u) !== baseName(e[k]) ? [k] : [])))
    if (!changed.size) continue
    for (const k of changed) swaps.push({ origName: baseName(o[k]), url: e[k], ei, nth: k })
    const restore = (s: string) => mapNth(s, (k) => (changed.has(k) ? o[k] : null))
    edited[ei] = { ...edited[ei], raw: restore(edited[ei].raw), lines: restoreLines(edited[ei].lines, restore) }
  }
  return swaps
}

/** 줄마다 따로 바꾸면 그림 순번이 줄마다 0 부터 다시 센다. 줄을 이어 바꾼 뒤 다시 나눈다 */
function restoreLines(lines: string[], f: (s: string) => string): string[] {
  return f(lines.join("\n")).split("\n")
}

/** 교체를 마친 그림의 편집본 이름 확장자를 새 형식으로. 패치본 재파싱(image_001.png)과 견줄 검증용 */
export function settleSwapName(edited: MdUnit[], swap: ImageSwap, ext: string): void {
  const f = (s: string) => mapNth(s, (k, url) => (k === swap.nth ? url.replace(/\.[A-Za-z0-9]+$/, `.${ext}`) : null))
  edited[swap.ei] = { ...edited[swap.ei], raw: f(edited[swap.ei].raw), lines: restoreLines(edited[swap.ei].lines, f) }
}

/** 그림을 지우면 남은 그림의 이름(순번)이 당겨진다: 편집본의 이름을 같은 그림 자료의 다시 읽은 이름으로. 검증용 */
export function renumberImages(units: MdUnit[], before: ExtractedImage[] = [], after: ExtractedImage[] = []): MdUnit[] {
  const now = new Map(after.map(i => [i.source, i.filename]))
  const names = new Map(before.map(i => [i.filename, (i.source && now.get(i.source)) || i.filename]))
  if ([...names].every(([a, b]) => a === b)) return units
  const f = (s: string) => s.replace(/image_\d{3,}\.\w+/g, n => names.get(n) ?? n)
  return units.map(u => ({ ...u, raw: f(u.raw), lines: u.lines.map(f) }))
}

/** 원본 마크다운에서 그 그림 이름을 부르는 수 (본문·표 칸) */
export function imageUseCount(markdown: string, name: string): number {
  let n = 0
  for (const m of markdown.matchAll(IMG_RE)) if (baseName(urlOf(m)) === name) n++
  return n
}

export async function readSwapImage(source: PatchImageSource | undefined, url: string): Promise<Uint8Array | undefined> {
  if (!source) return undefined
  const key = url.replace(/&amp;/g, "&")
  try {
    return typeof source === "function" ? await source(key) : Object.hasOwn(source, key) ? source[key] : undefined
  } catch {
    return undefined
  }
}

/** 교체 가능한 그림 형식: 한/글이 그림 파트로 받는 래스터만. 크기는 HWPUNIT(96dpi: 1px = 75) */
export function swapImageInfo(data: Uint8Array): { mime: string; ext: string; wHU: number; hHU: number } | null {
  const b = data
  const kind = b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? { mime: "image/png", ext: "png" }
    : b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { mime: "image/jpeg", ext: "jpg" }
      : b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 ? { mime: "image/gif", ext: "gif" }
        : b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d ? { mime: "image/bmp", ext: "bmp" } : null
  const size = kind ? probeImageSize(b) : null
  if (!kind || !size || size.w <= 0 || size.h <= 0) return null
  return { ...kind, wHU: size.w * 75, hHU: size.h * 75 }
}

export const SWAP_SKIP = {
  noFile: "그림 교체: 새 그림 파일을 읽지 못함 (patch 는 편집 마크다운 파일 폴더 기준 경로)",
  badFormat: "그림 교체: PNG·JPG·GIF·BMP 그림만 바꿀 수 있음",
  shared: "그림 교체: 같은 그림을 문서 여러 곳에서 씀. 한 곳만 바꿀 수 없어 원본 유지",
  notFound: "그림 교체: 원본 그림 위치를 찾지 못함",
  failed: "그림 교체: 바꾸는 중 오류라 원본 유지",
} as const
