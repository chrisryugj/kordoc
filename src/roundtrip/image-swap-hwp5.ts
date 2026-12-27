/**
 * HWP 5.x 그림 교체 (#271): BinData 스트림 바이트만 새 그림으로 바꾸고(문서 정보 BIN_DATA 의 압축 설정을 따름),
 * 형식이 바뀌면 스트림 이름 확장자와 BIN_DATA 확장자 글을 함께 고친다. 그림 개체 레코드(SHAPE_COMPONENT_PICTURE)는
 * 틀을 그대로 두고 자르기(@44~59)와 원본 그림 크기(@82·86)만 새 그림 전체로 맞춘다.
 *
 * 확장자 길이가 같을 때만 이름을 바꾼다: OLE 형제 트리가 이름 길이 순으로 정렬돼 있어서다(png·jpg·gif·bmp 는 모두 3글자)
 */

import { deflateRawSync } from "zlib"
import type { ExtractedImage, PatchSkip, PatchSkipCode } from "../types.js"
import { summarize, type MdUnit } from "./markdown-units.js"
import { TAG_BIN_DATA, TAG_BULLET, TAG_SHAPE_COMPONENT_PICTURE } from "../hwp5/record.js"
import { fillPicture } from "../hwp5/to-hwpx/shapes.js"
import { BLANK_DOT } from "../hwp5/images.js"
import { imageUseCount, readSwapImage, settleSwapName, swapImageInfo, SWAP_SKIP, type ImageSwap, type PatchImageSource } from "./image-swap.js"

interface Rec { tagId: number; data: Buffer }

export interface Hwp5SwapResult {
  /** 바꿀 BinData 스트림 ("/BinData/BIN0001.bmp" → 새 내용, 새 이름) */
  streams: Array<{ path: string; content: Buffer; rename?: string }>
  /** BIN_DATA 확장자를 고쳐 문서 정보를 다시 써야 함 */
  docInfoDirty: boolean
  applied: number
}

/**
 * 지운 행에만 있던 그림의 스트림을 빈 1×1 그림으로 바꾼다. 남겨 두면 지운 사진이 파일 안에 그대로 있고, 어디에도 안 쓰인 그림이라
 * 다시 읽을 때 문서 끝에 나왔다. BIN_DATA 는 순서가 곧 번호라 뺄 수 없다. 남은 그림·배경·도형 채우기가 쓰는 번호와 그림 글머리표가 쓸지 모르는 번호는 둔다
 */
export function blankDroppedPictures(args: {
  sections: Array<{ records: Rec[]; repl: Map<number, Buffer | null> }>
  docInfo: Rec[]
  docCompressed: boolean
  /** BinData 스트림 이름들 */
  names: string[]
}): Hwp5SwapResult["streams"] {
  const picture = (r: Rec) => r.tagId === TAG_SHAPE_COMPONENT_PICTURE && r.data.length >= 73 ? r.data.readUInt16LE(71) : 0
  const gone = new Set(args.sections.flatMap(s => s.records.flatMap((r, i) => s.repl.get(i) === null && picture(r) ? [picture(r)] : [])))
  if (!gone.size) return []
  const live = args.sections.flatMap(s => s.records.filter((_, i) => s.repl.get(i) !== null))
  const used = new Set([...live.map(picture), ...[...args.docInfo, ...live].map(r => fillPicture(r.tagId, r.data))])
  // 그림 글머리표(@14 그림 여부): 번호 자리를 풀지 않고 그 값이 있으면 쓰는 것으로 본다
  const bullets = args.docInfo.filter(r => r.tagId === TAG_BULLET && r.data.length >= 18 && r.data.readInt32LE(14) !== 0)
  const bins = args.docInfo.filter(r => r.tagId === TAG_BIN_DATA)
  return [...gone].flatMap(id => {
    const bin = bins[id - 1]?.data
    if (!bin || bin.length < 4 || (bin.readUInt16LE(0) & 0xf) !== 1 || used.has(id) || bullets.some(r => r.data.includes(Buffer.from([id & 0xff, id >> 8]), 18))) return []
    const storage = bin.readUInt16LE(2), name = args.names.find(n => parseInt(/^BIN([0-9A-Fa-f]{4,8})/.exec(n)?.[1] ?? "", 16) === storage)
    if (!name || bins.filter(r => r.data.length >= 4 && (r.data.readUInt16LE(0) & 0xf) !== 0 && r.data.readUInt16LE(2) === storage).length > 1) return []
    return [{ path: `/BinData/${name}`, content: packBin(bin, BLANK_DOT, args.docCompressed) }]
  })
}

/** BIN_DATA 속성 비트 4~5 에 맞춘 스트림 바이트: 0 = 문서 압축 설정, 1 = 압축, 2 = 압축 안 함 */
function packBin(bin: Buffer, data: Uint8Array, docCompressed: boolean): Buffer {
  const mode = (bin.readUInt16LE(0) >> 4) & 0x3
  return mode === 1 || (mode === 0 && docCompressed) ? deflateRawSync(data) : Buffer.from(data)
}

export async function applyHwp5ImageSwaps(args: {
  swaps: ImageSwap[]
  readBin: (path: string) => Buffer | undefined
  /** 바이트 그대로 다시 쓸 수 있는 문서 정보 레코드. 없으면 형식이 같은 그림만 바꾼다 */
  docInfo?: Rec[]
  /** BIN_DATA 를 읽을 문서 정보 레코드 (쓰기 불가여도) */
  docInfoRead: Rec[]
  docCompressed: boolean
  sections: Array<{ records: Rec[]; repl: Map<number, Buffer | null> }>
  images: ExtractedImage[]
  origMarkdown: string
  source?: PatchImageSource
  edited: MdUnit[]
  skipped: PatchSkip[]
}): Promise<Hwp5SwapResult> {
  const { swaps, sections, images, edited, skipped } = args
  const out: Hwp5SwapResult = { streams: [], docInfoDirty: false, applied: 0 }
  const bins = args.docInfoRead.filter(r => r.tagId === TAG_BIN_DATA)
  for (const swap of swaps) {
    const skip = (reasonCode: PatchSkipCode, reason: string) => { skipped.push({ reasonCode, reason, before: `![image](${swap.origName})`, after: summarize(`![image](${swap.url})`) }) }
    const name = images.find(i => i.filename === swap.origName)?.source
    const storageId = name ? parseInt(name.match(/^BIN([0-9A-Fa-f]{4,8})/)?.[1] ?? "", 16) : NaN
    const binIdx = bins.findIndex(r => r.data.length >= 6 && (r.data.readUInt16LE(0) & 0xf) !== 0 && r.data.readUInt16LE(2) === storageId)
    const raw = name ? args.readBin(`/BinData/${name}`) : undefined
    if (!name || binIdx < 0 || !raw) { skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
    const binDataId = binIdx + 1
    const pics = sections.flatMap(s => s.records.flatMap((r, i) => (r.tagId === TAG_SHAPE_COMPONENT_PICTURE && r.data.length >= 73 && r.data.readUInt16LE(71) === binDataId ? [{ s, i, r }] : [])))
    if (imageUseCount(args.origMarkdown, swap.origName) !== 1 || pics.length !== 1) { if (pics.length > 1) skip("IMAGE_SWAP_SHARED", SWAP_SKIP.shared); else skip("IMAGE_SWAP_NOT_FOUND", SWAP_SKIP.notFound); continue }
    const data = await readSwapImage(args.source, swap.url)
    if (!data) { skip("IMAGE_SWAP_NO_FILE", SWAP_SKIP.noFile); continue }
    const info = swapImageInfo(data)
    if (!info) { skip("IMAGE_SWAP_FORMAT", SWAP_SKIP.badFormat); continue }
    const ext = name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? ""
    const same = ext.toLowerCase().replace(/^jpeg$/, "jpg") === info.ext
    const rename = same ? undefined : name.slice(0, name.length - ext.length) + info.ext
    if (rename && (!ext || ext.length !== info.ext.length || !args.docInfo)) { skip("IMAGE_SWAP_FORMAT", `그림 교체: 이 문서는 원본과 같은 형식(${ext.toUpperCase() || "?"})의 그림만 바꿀 수 있음`); continue }
    out.streams.push({ path: `/BinData/${name}`, content: packBin(bins[binIdx].data, data, args.docCompressed), rename })
    if (rename) {
      // 쓰기용 레코드 사본의 같은 BIN_DATA 확장자 글 (u16 길이 @4, UTF-16 @6)
      const w = args.docInfo!.filter(r => r.tagId === TAG_BIN_DATA)[binIdx]
      const nd = Buffer.from(w.data)
      if (nd.readUInt16LE(4) === info.ext.length) nd.write(info.ext, 6, "utf16le")
      w.data = nd
      out.docInfoDirty = true
    }
    const { s, i, r } = pics[0]
    const pd = Buffer.from(s.repl.get(i) ?? r.data)
    pd.writeInt32LE(0, 44); pd.writeInt32LE(0, 48); pd.writeInt32LE(info.wHU, 52); pd.writeInt32LE(info.hHU, 56)
    if (pd.length >= 90) { pd.writeUInt32LE(info.wHU, 82); pd.writeUInt32LE(info.hHU, 86) }
    s.repl.set(i, pd)
    settleSwapName(edited, swap, info.ext)
    out.applied++
  }
  return out
}
