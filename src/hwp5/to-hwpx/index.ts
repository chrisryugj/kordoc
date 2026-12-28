/**
 * HWP 5.x → HWPX 변환 — 서식 그대로 옮긴다.
 *
 * 문서 모델이 같은 두 직렬화(이진 레코드 ↔ OWPML XML)라 값을 1:1 로 옮긴다: DocInfo → header.xml, BodyText 섹션 → sectionN.xml,
 * BinData 스토리지 → BinData/imageN.확장자, 요약 정보·미리보기 글 → content.hpf·Preview. 한글이 같은 문서를 .hwpx 로 저장한 짝을
 * 정답으로 속성 단위 일치를 잰다(bench/hwp2hwpx.mjs). 암호 문서는 password 로 연다. 배포용 문서는 복호한 ViewText 본문으로
 * 보통 HWPX 를 쓴다.
 */

import { joinedSections, openHwp5Container, readHwp5DocInfoRecords, readHwp5SectionStreams, readHwp5SectionRecords, readHwp5BinData, sectionLimitWarning, collectSections, type Hwp5Container } from "../parser.js"
import { decompressStream, readRecords, FLAG_TRACK_CHANGES, TAG_SHAPE_COMPONENT_PICTURE } from "../record.js"
import { isHwp5TableCtrl } from "../table-ids.js"
import { zipHwpxParts, type HwpxPart } from "./zip-out.js"
import { recordTree, Cur, el, esc, type Rec } from "./util.js"
import { headerXml, docProps, paraShapeIds, printInfoXml, XML_DECL, NS } from "./header.js"
import { memoGroups, sectionXml } from "./section.js"
import type { ConvertContext } from "./controls.js"
import { VERSION, KordocError } from "../../utils.js"
import type { ParseWarning } from "../../types.js"
import { oleChartXml } from "../ole-chart.js"
import { binPackedSize, packedBin } from "../images.js"

export interface HwpToHwpxOptions {
  /** 암호 문서의 열기 암호 */
  password?: string
  /** 변환 엔진 (convertToHwpx 만 본다). "kordoc"(기본): 자체 변환 — 어디서나. "hancom": 한/글 자체 저장(Windows + 한/글, 팝업 없이) —
   *  HWP 3.x·HWPML 도 서식 그대로. "auto": 한/글이 있으면 hancom, 없으면 kordoc */
  engine?: "kordoc" | "hancom" | "auto"
}

const TAG_BIN_DATA = 0x12
const TAG_MEMO_SHAPE = 0x5c

/** BIN_DATA 항목 → 패키지 이름·미디어 형식 (스토리지 id 순서) */
function binItems(docInfo: Rec[]): Array<{ index: number; storageId: number; ext: string; ole: boolean }> {
  const out: Array<{ index: number; storageId: number; ext: string; ole: boolean }> = []
  docInfo.filter(r => r.tagId === TAG_BIN_DATA).forEach((r, i) => {
    const c = new Cur(r.data)
    const a = c.u16()
    const type = a & 0x0f
    if (type === 0) return // 연결 그림 — 파일 밖
    const storageId = c.u16()
    const ext = type === 1 ? c.str() : "OLE"
    out.push({ index: i + 1, storageId, ext, ole: type === 2 })
  })
  return out
}

/** BinData 항목 확장자: 영숫자 8자까지만, 아니면 bin. BIN_DATA 확장자 글("png/../../evil")이 ZIP 항목 이름에 경로로 들어갔다 */
const safeExt = (ext: string): string => (/^[A-Za-z0-9]{1,8}$/.test(ext) ? ext : "bin")

/** 스크립트 스트림(길이 u32 + UTF-16 글이 머리·본문 순으로) → headerScripts.js · sourceScripts.js */
function scriptParts(data: Buffer | null): [Buffer, Buffer] | null {
  if (!data || data.length < 8) return null
  const parts: Buffer[] = []
  let o = 0
  for (let i = 0; i < 2; i++) {
    if (o + 4 > data.length) return null
    const n = data.readUInt32LE(o) * 2
    o += 4
    if (o + n > data.length) return null
    parts.push(data.subarray(o, o + n))
    o += n
  }
  return [parts[0], parts[1]]
}

/** 메모 확장(MemoExtended 스트림의 0x65 기록: 개수 u32 + 메모 id·부모 id u32 쌍) → Contents/memoExtended.xml, 없으면 null */
function memoExtendedXml(raw: Buffer | null, compressed: boolean): string | null {
  if (!raw) return null
  let rec: Rec | undefined
  try { rec = readRecords(compressed ? decompressStream(raw) : raw).find(r => r.tagId === 0x65) } catch { return null }
  if (!rec || rec.data.length < 4) return null
  const c = new Cur(rec.data)
  const memos: string[] = []
  for (let n = c.u32(); n > 0 && c.rest >= 8; n--) memos.push(el("he:memo", [["id", c.u32()], ["parentId", c.u32()]]))
  return memos.length ? XML_DECL + `<he:memosEx xmlns:he="http://www.hancom.co.kr/hwpml/2021/extended">${memos.join("")}</he:memosEx>` : null
}

/** 한글이 테두리 0번 참조를 메우려고 1번에 끼우는 빈 테두리 */
const EMPTY_BORDER_FILL = '<hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">'
  + '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>'
  + ["left", "right", "top", "bottom"].map(s => `<hh:${s}Border type="NONE" width="0.1 mm" color="#000000"/>`).join("")
  + '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill>'

/** 태그 안 borderFillIDRef 속성만 고친다. 글 마디는 < > 를 이스케이프하므로 < … > 는 태그뿐이다(본문 글에 적힌 같은 글은 건드리지 않는다) */
const ZERO_BORDER_REF = /<[^<>]*\sborderFillIDRef="0"/
const TAG_WITH_BORDER_REF = /<[^<>]*\sborderFillIDRef="\d+"[^<>]*>/g

/**
 * 없는 테두리 0번(테두리는 1번부터)을 가리키는 문서 — 한글이 아닌 도구로 쓴 HWP 다. 한글처럼 빈 테두리를 1번에 끼우고 기존 번호와
 * 모든 참조를 하나씩 민다(0 → 1)
 */
function shiftZeroBorderFill(parts: Map<string, string>): Map<string, string> {
  if (![...parts.values()].some(x => ZERO_BORDER_REF.test(x))) return parts
  const out = new Map<string, string>()
  for (const [name, xml] of parts) {
    let x = xml.replace(TAG_WITH_BORDER_REF, tag => tag.replace(/(\s)borderFillIDRef="(\d+)"/g, (_, s: string, n: string) => `${s}borderFillIDRef="${Number(n) + 1}"`))
    if (name === "Contents/header.xml") {
      x = x.replace(/<hh:borderFill id="(\d+)"/g, (_, n: string) => `<hh:borderFill id="${Number(n) + 1}"`)
      x = x.includes("<hh:borderFills ")
        ? x.replace(/<hh:borderFills itemCnt="(\d+)">/, (_, n: string) => `<hh:borderFills itemCnt="${Number(n) + 1}">${EMPTY_BORDER_FILL}`)
        : x.replace("</hh:fontfaces>", `</hh:fontfaces><hh:borderFills itemCnt="1">${EMPTY_BORDER_FILL}</hh:borderFills>`)
    }
    out.set(name, x)
  }
  return out
}

/**
 * 변경 내용 추적 문서(FileHeader 속성 비트 14) — BodyText 는 변경을 반영한 지금 내용이고, ViewText 가 지운 내용과 변경 추적 영역
 * 태그를 함께 담은 사본이다. 한글은 이 사본을 HWPX 로 저장한다(지운 구간은 deleteBegin·deleteEnd 로 남는다). 배포용은 ViewText 가
 * 암호화돼 있어 따로 다룬다. ViewText 가 없으면 null(BodyText 로)
 */
function trackChangeSections(c: Hwp5Container): Array<Buffer | null> | null {
  if (c.distribution || !(c.header.flags & FLAG_TRACK_CHANGES)) return null
  const out = collectSections(i => c.findStream(`/ViewText/Section${i}`), c.warnings, Infinity)
  return out.length ? out : null
}

/**
 * 이 HWP 를 저장한 한글 판 — HwpSummaryInformation 9번 속성(VT_LPWSTR "12, 0, 0, 4204 WIN32LEWindows_10", HWPX version.xml appVersion 과 같은 꼴).
 * 사본에 적어 두면 렌더가 그 판의 조판 규칙(2024 이전 판의 어울림 개체 옆 줄 폭 등)을 쓴다. 못 읽으면 undefined
 */
function hwpAppVersion(c: Hwp5Container): string | undefined {
  try {
    const d = c.findStream("/\u0005HwpSummaryInformation")
    if (!d || d.length < 48) return undefined
    const set = d.readUInt32LE(44), n = d.readUInt32LE(set + 4)
    for (let i = 0; i < n && i < 100; i++) {
      if (d.readUInt32LE(set + 8 + i * 8) !== 9) continue
      const at = set + d.readUInt32LE(set + 12 + i * 8)
      if (d.readUInt32LE(at) !== 31) return undefined // VT_LPWSTR
      const len = d.readUInt32LE(at + 4)
      const s = d.toString("utf16le", at + 8, Math.min(d.length, at + 8 + len * 2)).replace(/\u0000[\s\S]*$/, "")
      return /^\d+, \d+, \d+, \d+/.test(s) ? s : undefined
    }
  } catch { /* 요약 정보가 없거나 깨짐 — 판을 모르는 사본으로 */ }
  return undefined
}

const V13_DEFAULT_SCRIPT = "function OnDocument_New()\r\n{\r\n\t//todo : \r\n}\r\n\r\n"

export async function hwpToHwpx(input: Uint8Array | ArrayBuffer, options?: HwpToHwpxOptions): Promise<Uint8Array> {
  return (await hwpToHwpxWithWarnings(input, options)).data
}

/** 내용을 빠뜨린 경고: 구역 읽기 실패·구역 수/레코드 수 상한(PARTIAL_PARSE), BinData 압축 해제 상한(SKIPPED_IMAGE) */
const LOSS_CODES = new Set(["PARTIAL_PARSE", "SKIPPED_IMAGE"])

/**
 * hwpToHwpx 본체: 변환본과 함께 읽으면서 생긴 경고(c.warnings)를 돌려준다. 경고 없이 구역 글이 빠진 사본을 내지 않게 convertToHwpx 와
 * 변환본을 쓰는 렌더·대체본·도장·양식 채우기가 이 경고를 제 결과 경고로 옮긴다. 공개 API 는 hwpToHwpx·convertToHwpx 뿐이다
 */
export async function hwpToHwpxWithWarnings(input: Uint8Array | ArrayBuffer, options?: HwpToHwpxOptions): Promise<{ data: Uint8Array; warnings: ParseWarning[] }> {
  const pkg = hwpToHwpxParts(input, options)
  return { data: await zipHwpxParts(pkg.parts), warnings: pkg.warnings }
}

/** 변환본을 ZIP 으로 묶기 전의 파트(넣은 차례가 ZIP 항목 차례)와 경고. objects: 레코드의 표·그림 수(countObjects 일 때) */
export interface HwpxParts {
  parts: Map<string, HwpxPart>
  warnings: ParseWarning[]
  objects?: { tables: number; pictures: number }
  /** 변경 추적 사본(ViewText)으로 만든 변환본: 지운 표·그림이 지움 표지와 함께 들어 있다 */
  tracked?: boolean
}

/**
 * hwpToHwpxWithWarnings 의 파트 단계. 렌더는 이 파트를 ZIP 으로 묶지 않고 바로 받는다(묶고 다시 열어 표 id 를 바꾸고 또 묶던 일을 뺀다).
 * countObjects 면 렌더 어댑터가 변환이 빠뜨린 개체를 보려고 세던 레코드의 표·그림 수도 낸다(BodyText 구역 레코드 기준).
 * lazyBins 면 BinData 파트는 data 를 처음 읽을 때 푼다(packed 는 압축 바이트 수). 렌더는 압축된 채로 든 그림(image)으로 쓰는 그림만 푼다
 */
export function hwpToHwpxParts(input: Uint8Array | ArrayBuffer, options?: HwpToHwpxOptions, countObjects = false, lazyBins = false): HwpxParts {
  // 입력은 복사하지 않고 보기로 연다(96MB HWP 에서 한 벌 96MB). 컨테이너는 입력을 읽기만 한다
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const c = openHwp5Container(buffer, options)
  // DocInfo 를 못 읽으면 글꼴·글자 모양·문단 모양이 빈 header 가 된다. 그런 사본은 내지 않는다
  const docInfo = readHwp5DocInfoRecords(c) as Rec[] | null
  if (!docInfo) throw new KordocError("DocInfo 스트림을 읽지 못해 HWPX 로 바꿀 수 없습니다 (스트림 없음 또는 압축 손상)")
  // 배포용 문서는 본문이 ViewText 에 암호화돼 있다 — readHwp5SectionStreams 가 복호한 섹션을 주므로 보통 문서와 같은 길로 옮긴다
  const secCnt = docProps(docInfo).secCnt
  const tracked = trackChangeSections(c)
  const streams = tracked ?? readHwp5SectionStreams(c)
  if (streams.length === 0) throw new KordocError("섹션 스트림을 찾을 수 없습니다")
  const sections = readHwp5SectionRecords(c, streams, c.warnings)
  const sectionCap = tracked && tracked.length >= secCnt ? null : sectionLimitWarning(c, streams.length, secCnt)
  if (sectionCap) c.warnings.push(sectionCap)
  let objects: HwpxParts["objects"]
  if (countObjects) {
    // 변경 추적 문서도 BodyText 구역으로 센다(렌더 어댑터가 따로 열어 세던 그대로)
    let recs = sections
    if (tracked) {
      const body = readHwp5SectionStreams(c, []), joined = joinedSections(c, body)
      recs = readHwp5SectionRecords(c, body.filter((_, i) => !joined.has(i)), [])
    }
    objects = { tables: 0, pictures: 0 }
    for (const rs of recs) for (const r of rs ?? []) { if (isHwp5TableCtrl(r)) objects.tables++; else if (r.tagId === TAG_SHAPE_COMPONENT_PICTURE) objects.pictures++ }
  }
  // 푼 BinData 의 압축 바이트(컨테이너가 쥔 스트림 사본)는 놓는다: 이 변환은 같은 항목을 다시 읽지 않는다
  const bins = readHwp5BinData(c, true)

  const linkDoc = c.findStream("/DocOptions/_LinkDoc")
  const link = { path: "", pageInherit: 0, footnoteInherit: 0 }
  if (linkDoc && linkDoc.length >= 520) {
    const path = linkDoc.toString("utf16le", 0, 520).replace(/\u0000[\s\S]*$/, "")
    link.path = path
    link.pageInherit = linkDoc.readUInt32LE(520) & 1
    link.footnoteInherit = linkDoc.length >= 524 ? linkDoc.readUInt32LE(520) >>> 1 & 1 : 0
  }

  const items = binItems(docInfo)
  const charts: Array<{ name: string; xml: Buffer }> = []
  const chartByBin = new Map<number, string | null>()
  // BinData 이름 — 한글처럼 처음 참조한 차례로 번호를 매긴다(header 의 그림 채우기 → 본문). OLE 스토리지는 차트든 아니든 oleN, 그 밖은 imageN
  const refs = new Map<number, { id: string; kind: "image" | "ole" }>()
  const refer = (binId: number, kind: "image" | "ole"): string => {
    let r = refs.get(binId)
    if (!r) refs.set(binId, (r = { id: `${kind}${refs.size + 1}`, kind }))
    return r.id
  }
  const lastTree = recordTree((sections.at(-1) ?? []) as Rec[])
  const ctx: ConvertContext = {
    memoShapes: docInfo.filter(r => r.tagId === TAG_MEMO_SHAPE).length,
    paraIds: paraShapeIds(docInfo),
    fields: { stack: [] },
    masterPages: [],
    tailMasters: [],
    memos: new Map(),
    lastMemos: memoGroups(lastTree),
    linkedParas: new Map(),
    trackMarks: 0,
    chartOf(binId) {
      if (chartByBin.has(binId)) return chartByBin.get(binId)!
      const item = items.find(b => b.index === binId)
      const xml = item?.ole ? oleChartXml(bins.get(item.storageId)?.data) : null
      const name = xml ? `Chart/chart${charts.length + 1}.xml` : null
      if (xml && name) charts.push({ name, xml })
      chartByBin.set(binId, name)
      return name
    },
    binRef: binId => refer(binId, "image"),
    oleRef: binId => refer(binId, "ole"),
  }

  // ZIP 항목 차례대로 파트를 모은다(글은 묶을 때 UTF-8 로)
  const out = new Map<string, HwpxPart>()
  const put = (name: string, data: Uint8Array | string, store?: boolean): void => { out.set(name, store ? { data, store } : { data }) }
  put("mimetype", "application/hwp+zip", true)
  put("version.xml", XML_DECL + el("hv:HCFVersion", [["xmlns:hv", "http://www.hancom.co.kr/hwpml/2011/version"], ["tagetApplication", "WORDPROCESSOR"],
    ["major", 5], ["minor", 1], ["micro", 1], ["buildNumber", 0], ["os", 1], ["xmlVersion", "1.5"], ["application", "kordoc"], ["appVersion", hwpAppVersion(c) ?? VERSION]]),
  true)
  const parts = new Map<string, string>([["Contents/header.xml", headerXml(docInfo, link, ctx.binRef, sections.length)]])

  const sectionNames: string[] = []
  const sectionItems: string[] = []
  sections.forEach((recs, i) => {
    const name = `Contents/section${i}.xml`
    const mp0 = ctx.masterPages.length
    parts.set(name, sectionXml(i === sections.length - 1 ? lastTree : recordTree((recs ?? []) as Rec[]), ctx))
    // 구역의 바탕쪽은 매니페스트에서 그 구역 앞에 둔다(한글 저장 꼴)
    for (let k = mp0; k < ctx.masterPages.length; k++) {
      parts.set(`Contents/masterpage${k}.xml`, ctx.masterPages[k])
      sectionItems.push(el("opf:item", [["id", `masterpage${k}`], ["href", `Contents/masterpage${k}.xml`], ["media-type", "application/xml"]]))
    }
    sectionNames.push(name)
    sectionItems.push(el("opf:item", [["id", `section${i}`], ["href", name], ["media-type", "application/xml"]]))
  })
  for (const [name, xml] of shiftZeroBorderFill(parts)) put(name, xml)
  // 참조 차례로 BinData — 확장자는 스토리지 이름(BIN0001.jpg)을 따른다. 참조 없는 항목은 뒤에 붙인다
  for (const b of items) if (!refs.has(b.index)) refer(b.index, b.ole ? "ole" : "image")
  const manifest: string[] = [el("opf:item", [["id", "header"], ["href", "Contents/header.xml"], ["media-type", "application/xml"]])]
  const memoEx = memoExtendedXml(c.findStream("/MemoExtended"), c.compressed)
  if (memoEx) {
    put("Contents/memoExtended.xml", memoEx)
    manifest.push(el("opf:item", [["id", "memoextended"], ["href", "Contents/memoExtended.xml"], ["media-type", "application/xml"]]))
  }
  for (const [binId, r] of refs) {
    const b = items.find(x => x.index === binId)
    const data = b && bins.get(b.storageId)
    if (!b) continue
    const packed = data && binPackedSize(data)
    if (!data || (packed ?? data.data.length) === 0) {
      c.warnings.push({ message: `BinData ${b.storageId} 바이트가 없어 ${r.kind === "ole" ? "개체를" : "그림을"} 옮기지 못했습니다`, code: "SKIPPED_IMAGE" })
      continue
    }
    const ext = r.kind === "ole" ? "ole" : safeExt(/\.([^.]+)$/.exec(data.name)?.[1] ?? b.ext)
    const name = `BinData/${r.id}.${ext}`
    // 이미 눌린 그림은 누르지 않는다
    const store = /^(png|jpe?g|gif)$/i.test(ext)
    if (lazyBins && packed !== undefined) out.set(name, { get data() { return data.data }, packed, get image() { return packedBin(data) }, ...(store ? { store } : {}) })
    else put(name, data.data, store)
    manifest.push(el("opf:item", [["id", r.id], ["href", name],
      ["media-type", r.kind === "ole" ? "application/ole" : `image/${ext.toLowerCase()}`], ["isEmbeded", r.kind === "ole" ? 0 : 1]]))
  }
  manifest.push(...sectionItems)
  for (const ch of charts) put(ch.name, ch.xml)
  const scripts = scriptParts((() => {
    const raw = c.findStream("/Scripts/DefaultJScript")
    if (!raw) return null
    try { return c.compressed ? decompressStream(raw) : raw } catch { return null }
  })())
  // 한글 2024 기본 스크립트(끝 빈 줄 하나 더)는 한글이 HWPX 에 옮기지 않는다
  const js = "application/x-javascript ;charset=utf-16"
  if (scripts && scripts[1].length && scripts[1].toString("utf16le") !== V13_DEFAULT_SCRIPT) {
    put("Scripts/headerScripts.js", scripts[0])
    put("Scripts/sourceScripts.js", scripts[1])
    manifest.push(el("opf:item", [["id", "headersc"], ["href", "Scripts/headerScripts.js"], ["media-type", js]]),
      el("opf:item", [["id", "sourcesc"], ["href", "Scripts/sourceScripts.js"], ["media-type", js]]))
  } else if (scripts && scripts[0].length && !scripts[1].length && Number(/^\d+/.exec(hwpAppVersion(c) ?? "")?.[0] ?? 99) <= 9) {
    // 본문 스크립트가 빈 문서: 한글 2014(9.x) 이하가 저장한 HWP 는 머리 스크립트만 옮긴다(한글 2022·2024 저장본은 둘 다 뺀다)
    put("Scripts/headerScripts.js", scripts[0])
    manifest.push(el("opf:item", [["id", "headersc"], ["href", "Scripts/headerScripts.js"], ["media-type", js]]))
  }
  manifest.push(el("opf:item", [["id", "settings"], ["href", "settings.xml"], ["media-type", "application/xml"]]))

  const prvText = c.findStream("/PrvText")
  put("Preview/PrvText.txt", prvText ? prvText.toString("utf16le").replace(/\u0000+$/, "") : "")
  const prvImage = c.findStream("/PrvImage")
  if (prvImage && prvImage.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) put("Preview/PrvImage.png", prvImage, true)

  const caret = docProps(docInfo).caret
  put("settings.xml", XML_DECL + '<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" '
    + 'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0">'
    + el("ha:CaretPosition", [["listIDRef", caret[0]], ["paraIDRef", caret[1]], ["pos", caret[2]]]) + printInfoXml(docInfo) + "</ha:HWPApplicationSetting>")

  const rdfPart = (name: string, type: string): string => '<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" '
    + `rdf:resource="${name}"/></rdf:Description><rdf:Description rdf:about="${name}"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#${type}"/></rdf:Description>`
  put("META-INF/container.rdf", XML_DECL + '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' + rdfPart("Contents/header.xml", "HeaderFile")
    + sectionNames.map(n => rdfPart(n, "SectionFile")).join("")
    + '<rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description></rdf:RDF>')
  put("META-INF/container.xml", XML_DECL + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">'
    + '<ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>'
    + '<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/><ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/>'
    + "</ocf:rootfiles></ocf:container>")
  put("META-INF/manifest.xml", XML_DECL + '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>')
  put("Contents/content.hpf", XML_DECL + `<opf:package ${NS} version="" unique-identifier="" id="">`
    + `<opf:metadata><opf:title>${esc("")}</opf:title><opf:language>ko</opf:language></opf:metadata>`
    + `<opf:manifest>${manifest.join("")}</opf:manifest><opf:spine>`
    + el("opf:itemref", [["idref", "header"], ["linear", "yes"]]) + sectionNames.map((_, i) => el("opf:itemref", [["idref", `section${i}`], ["linear", "yes"]])).join("")
    + "</opf:spine></opf:package>")

  return { parts: out, warnings: c.warnings, ...(objects ? { objects } : {}), ...(tracked ? { tracked: true } : {}) }
}

export interface ConvertToHwpxResult {
  data: Uint8Array
  /** preserve: 서식 그대로(HWP 5.x), content: 글·표만 옮겨 kordoc 기본 서식으로(HWP 3.x 등) */
  mode: "preserve" | "content"
  /** 실제로 쓴 엔진 */
  engine: "kordoc" | "hancom"
  warnings: string[]
  /** true 면 원본 내용 일부를 옮기지 못했다(읽지 못한 구역, 구역 수·레코드 수 상한, 풀지 못한 BinData). 까닭은 warnings */
  partial?: boolean
}

/**
 * 한글 문서 → HWPX. HWP 5.x 는 서식 그대로(hwpToHwpx), 서식 보존 변환이 없는 형식(HWP 3.x·HWPML)은 글·표를 옮겨 kordoc 기본
 * 서식으로 쓰고 그 사실을 경고로 남긴다. HWPX 는 그대로 돌려준다
 */
export async function convertToHwpx(input: Uint8Array | ArrayBuffer, options?: HwpToHwpxOptions): Promise<ConvertToHwpxResult> {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const { detectFormat } = await import("../../detect.js")
  const format = detectFormat(ab)
  if (format === "hwpx") return { data: bytes, mode: "preserve", engine: "kordoc", warnings: ["이미 HWPX 문서입니다 — 그대로 둡니다"] }
  if (format !== "hwp" && format !== "hwp3" && format !== "hwpml") throw new KordocError(`HWP 문서가 아닙니다 (${format})`)
  // 한/글 자체 저장 — 암호는 넘기지 않는다(암호 창을 띄우지 않으려 suspendpassword). 암호 문서는 auto 면 kordoc 으로
  const engine = options?.engine ?? "kordoc"
  if (engine !== "kordoc") {
    const { hancomAvailable, hwpToHwpxViaHancom } = await import("./hancom.js")
    if (engine === "hancom" || (!options?.password && hancomAvailable())) {
      if (options?.password) throw new KordocError("한/글 저장 변환은 열기 암호를 받지 않습니다 — engine \"kordoc\" 으로 바꾸세요")
      return { data: hwpToHwpxViaHancom(bytes, format === "hwpml" ? "hml" : "hwp"), mode: "preserve", engine: "hancom", warnings: [] }
    }
  }
  if (format === "hwp") {
    const r = await hwpToHwpxWithWarnings(bytes, options)
    return { data: r.data, mode: "preserve", engine: "kordoc", warnings: r.warnings.map(w => w.message), partial: r.warnings.some(w => LOSS_CODES.has(w.code ?? "")) }
  }
  const { parse } = await import("../../index.js")
  const { markdownToHwpx } = await import("../../hwpx/generator.js")
  const parsed = await parse(ab, { password: options?.password, reflowPages: false })
  if (!parsed.success) throw new KordocError(parsed.error ?? "문서를 읽지 못했습니다")
  return {
    data: new Uint8Array(await markdownToHwpx(parsed.markdown)),
    mode: "content",
    engine: "kordoc",
    warnings: [`${format === "hwp3" ? "HWP 3.x" : "HWPML"} 문서는 서식 그대로 옮기는 변환을 지원하지 않아 글·표만 kordoc 기본 서식으로 옮겼습니다`,
      ...(parsed.warnings ?? []).map(w => w.message)],
    // 그림은 이 경로가 원래 옮기지 않으므로 글이 빠진 경우(PARTIAL_PARSE)만 partial
    partial: (parsed.warnings ?? []).some(w => w.code === "PARTIAL_PARSE"),
  }
}
