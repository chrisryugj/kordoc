/**
 * HWPX 그림 교체 (#271): BinData 파트 바이트만 새 그림으로 바꾸고, 형식이 바뀌면 파트 이름 확장자와 content.hpf
 * 항목(href·media-type)을 함께 고친다. 개체(<hp:pic>)는 틀 크기·위치를 그대로 두고 원본 그림 크기(imgDim)와
 * 자르기(imgClip)만 새 그림 전체로 맞춘다. 옛 자르기 값을 남기면 새 그림의 일부만 보인다
 */

import type JSZip from "jszip"
import type { ExtractedImage, PatchSkip, PatchSkipCode } from "../types.js"
import { summarize, type MdUnit } from "./markdown-units.js"
import type { SpliceEdit } from "./source-map.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { imageUseCount, readSwapImage, settleSwapName, swapImageInfo, SWAP_SKIP, type ImageSwap, type PatchImageSource } from "./image-swap.js"

export interface HwpxSwapResult {
  /** 바꾼 ZIP 엔트리 (BinData 파트·content.hpf) */
  files: Map<string, Uint8Array>
  /** 확장자가 바뀐 BinData 파트 (원래 이름 → 새 이름) */
  renames: Map<string, string>
  applied: number
}

const ATTR = (tag: string, name: string): string | undefined => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]
const sameExt = (a: string, b: string): boolean => a.replace(/^jpeg$/, "jpg") === b.replace(/^jpeg$/, "jpg")

/**
 * 지운 행에만 있던 그림: ZIP 에서 뺄 파일과 고친 content.hpf. 남겨 두면 지운 사진이 파일 안에 그대로 있고, 어디에도 안 쓰인 그림이라
 * 다시 읽을 때 문서 끝에 나왔다. 머리말·배경 등 다른 곳에서 부르는 그림은 둔다
 */
export async function droppedPictures(zip: JSZip, sections: Array<{ name: string; before: string; after: string }>, replacements: Map<string, Uint8Array>): Promise<Set<string>> {
  const refs = (xmls: string[]) => new Set(xmls.flatMap(x => [...x.matchAll(/\bbinaryItemIDRef="([^"]+)"/g)].map(m => m[1])))
  const kept = refs(sections.map(s => s.after)), gone = [...refs(sections.map(s => s.before))].filter(id => !kept.has(id)), files = new Set<string>()
  const hpfName = zip.file(/(?:^|\/)content\.hpf$/i)[0]?.name
  if (!gone.length || !hpfName) return files
  const others: string[] = []
  for (const f of zip.file(/\.xml$/i)) if (!sections.some(s => s.name === f.name)) others.push(await readZipEntry(f, "text"))
  const elsewhere = refs(others), swapped = replacements.get(hpfName)
  let hpf = swapped ? new TextDecoder().decode(swapped) : await readZipEntry(zip.file(hpfName)!, "text")
  const items = [...hpf.matchAll(/<opf:item\b[^>]*?(?:\/>|>\s*<\/opf:item>)/g)].map(m => ({ tag: m[0], id: ATTR(m[0], "id"), href: ATTR(m[0], "href") }))
  for (const id of gone) {
    const item = items.find(i => i.id === id)
    if (!item?.href || elsewhere.has(id) || items.some(i => i !== item && i.href === item.href)) continue
    const file = zip.file(item.href)
    if (!file || replacements.has(file.name)) continue
    files.add(file.name)
    hpf = hpf.replace(item.tag, "")
  }
  if (files.size) replacements.set(hpfName, new TextEncoder().encode(hpf))
  return files
}

export async function applyHwpxImageSwaps(args: {
  swaps: ImageSwap[]
  zip: JSZip
  sections: Array<{ xml: string }>
  sectionSplices: SpliceEdit[][]
  images: ExtractedImage[]
  origMarkdown: string
  source?: PatchImageSource
  edited: MdUnit[]
  skipped: PatchSkip[]
}): Promise<HwpxSwapResult> {
  const { swaps, zip, sections, sectionSplices, images, origMarkdown, edited, skipped } = args
  const out: HwpxSwapResult = { files: new Map(), renames: new Map(), applied: 0 }
  if (!swaps.length) return out
  const hpfName = zip.file(/(?:^|\/)content\.hpf$/i)[0]?.name
  let hpf = hpfName ? await readZipEntry(zip.file(hpfName)!, "text") : ""
  // 섹션 밖에서 그림을 부르는 XML (header·바탕쪽 등). 거기서도 부르면 공유 그림
  const others: string[] = []
  for (const f of zip.file(/\.xml$/i)) if (!/section\d+\.xml$/i.test(f.name) && !/^META-INF\//i.test(f.name)) others.push(await readZipEntry(f, "text"))

  for (const swap of swaps) {
    const skip = (reasonCode: PatchSkipCode, reason: string) => { skipped.push({ reasonCode, reason, before: `![image](${swap.origName})`, after: summarize(`![image](${swap.url})`) }) }
    // 교체 단계에서 난 예외(새 그림 값 읽기 등)는 이 그림만 건너뛴다. 패치 전체가 예외로 끝나지 않게
    try {
      const img = images.find(i => i.filename === swap.origName)
      const item = img?.source && hpf ? [...hpf.matchAll(/<opf:item\b[^>]*>/g)].find(m => { const h = ATTR(m[0], "href"); return h !== undefined && (h === img.source || img.source!.endsWith(`/${h}`)) }) : undefined
      const id = item && ATTR(item[0], "id")
      if (!img?.source || !item || !id) { skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
      // id 는 글자 그대로 찾는다. 종전엔 정규식에 그대로 넣어 "img(1" 이면 SyntaxError, "a.b*" 면 못 찾았다
      const ref = `binaryItemIDRef="${id}"`
      const hits = sections.flatMap((s, si) => {
        const at: Array<{ si: number; at: number }> = []
        for (let p = s.xml.indexOf(ref); p >= 0; p = s.xml.indexOf(ref, p + ref.length)) at.push({ si, at: p })
        return at
      })
      const elsewhere = others.reduce((n, x) => n + x.split(ref).length - 1, 0)
      if (imageUseCount(origMarkdown, swap.origName) !== 1 || hits.length + elsewhere !== 1) { if (hits.length + elsewhere > 1) skip("IMAGE_SWAP_SHARED", SWAP_SKIP.shared); else skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
      const data = await readSwapImage(args.source, swap.url)
      if (!data) { skip("IMAGE_SWAP_NO_FILE", SWAP_SKIP.noFile); continue }
      const info = swapImageInfo(data)
      if (!info) { skip("IMAGE_SWAP_FORMAT", SWAP_SKIP.badFormat); continue }
      const hit = hits[0]
      if (!hit) { skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
      // 그 그림 개체 안의 원본 크기·자르기
      const xml = sections[hit.si].xml
      const picStart = xml.lastIndexOf("<hp:pic", hit.at), picEnd = xml.indexOf("</hp:pic>", hit.at)
      if (picStart < 0 || picEnd < 0) { skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
      const splices: SpliceEdit[] = []
      for (const [re, text] of [
        [/<hp:imgClip\b[^>]*\/>/, `<hp:imgClip left="0" right="${info.wHU}" top="0" bottom="${info.hHU}"/>`],
        [/<hp:imgDim\b[^>]*\/>/, `<hp:imgDim dimwidth="${info.wHU}" dimheight="${info.hHU}"/>`],
      ] as const) {
        const m = re.exec(xml.slice(picStart, picEnd))
        if (m) splices.push({ start: picStart + m.index, end: picStart + m.index + m[0].length, replacement: text })
      }
      const path = img.source
      const ext = path.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? ""
      if (!sameExt(ext, info.ext)) {
        const next = ext ? path.replace(/\.[A-Za-z0-9]+$/, `.${info.ext}`) : `${path}.${info.ext}`
        if (zip.file(next) || [...out.renames.values()].includes(next)) { skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
        const href = ATTR(item[0], "href")!
        const tag = item[0].replace(/\bhref="[^"]*"/, `href="${href.slice(0, href.length - (ext ? ext.length + 1 : 0))}.${info.ext}"`)
          .replace(/\bmedia-type="[^"]*"/, `media-type="${info.mime}"`)
        hpf = hpf.replace(item[0], () => tag)
        out.renames.set(path, next)
      }
      out.files.set(path, data)
      sectionSplices[hit.si].push(...splices)
      settleSwapName(edited, swap, sameExt(ext, info.ext) ? ext : info.ext)
      out.applied++
    } catch (err) {
      skip("IMAGE_SWAP_FAILED", `${SWAP_SKIP.failed}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (hpfName && out.renames.size) out.files.set(hpfName, new TextEncoder().encode(hpf))
  return out
}
