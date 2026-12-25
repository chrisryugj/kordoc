/** 줄 자리(조판 캐시)를 직접 적은 한 구역 HWPX: 쪽 계산과 렌더 시험용. 본문 42520 × 65764 */

import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, hwpxToHwp, type ParseSuccess } from "../../src/index.js"
import { detectHwp5SectionPages } from "../../src/hwp5/page-boundary.js"
import { openHwp5Container, readHwp5SectionRecords, readHwp5SectionStreams } from "../../src/hwp5/parser.js"
import { TAG_PARA_HEADER, TAG_PARA_LINE_SEG } from "../../src/hwp5/record.js"

const NS = `xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`

export async function pack(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList><hh:fontfaces itemCnt="1"><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface></hh:fontfaces><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr></hh:charProperties><hh:paraProperties itemCnt="1"><hh:paraPr id="0"><hh:align horizontal="LEFT" vertical="BASELINE"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>${sectionBody}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

export const cols = (n: number, type = "NEWSPAPER") => `<hp:ctrl><hp:colPr id="" type="${type}" layout="LEFT" colCount="${n}" sameSz="1" sameGap="${n > 1 ? 1000 : 0}"/></hp:ctrl>`
/** 폭 10000 · 간격 1000 · 폭 31520 인 두 단(본문 폭 42520 의 32768 분의 몫) */
export const unequalCols = '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="0" sameGap="0"><hp:colSz width="7707" gap="770"/><hp:colSz width="24291" gap="0"/></hp:colPr></hp:ctrl>'
/** between: 단 사이 간격, notes: 각주·미주 모양 */
export const sectionPr = (between = 1134, notes = "") => `<hp:secPr textDirection="HORIZONTAL" spaceColumns="${between}" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr>${notes}</hp:secPr>${cols(1)}`
/** 줄 하나 문단: 자리 v, 폭 w */
export const p = (t: string, v: number, o: { pre?: string; brk?: "page" | "column"; w?: number } = {}) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="${o.brk === "page" ? 1 : 0}" columnBreak="${o.brk === "column" ? 1 : 0}" merged="0"><hp:run charPrIDRef="0">${o.pre ?? ""}<hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${o.w ?? 42520}" flags="393216"/></hp:linesegarray></hp:p>`

/** 높이 2000 인 행 n 개의 떠 있는 표 */
export const longTable = (w: number, n = 40): string => {
  const rows = Array.from({ length: n }, (_, r) => `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p("칸", 0, { w: w - 300 })}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="2000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("")
  return `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${n}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${n * 2000}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${rows}</hp:tbl>`
}

/** 폭 8000 사각형. 떠 있는 위아래 배치이거나 글자처럼 놓은(inline) 개체 */
export const box = (h: number, inline = false): string => {
  const one = (name: string): string => `<hc:${name} e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>`
  return `<hp:rect id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="9" ratio="0"><hp:offset x="0" y="0"/><hp:orgSz width="8000" height="${h}"/><hp:curSz width="8000" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="4000" centerY="${h / 2}" rotateimage="1"/><hp:renderingInfo>${one("transMatrix")}${one("scaMatrix")}${one("rotMatrix")}</hp:renderingInfo><hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/><hc:pt0 x="0" y="0"/><hc:pt1 x="8000" y="0"/><hc:pt2 x="8000" y="${h}"/><hc:pt3 x="0" y="${h}"/><hp:sz width="8000" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="${inline ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>`
}

/** 같은 문서를 HWPX 와 그것을 옮긴 HWP 로 읽은 값 */
export async function readBoth<T>(body: string, pick: (r: ParseSuccess) => T): Promise<{ hwpx: T; hwp: T }> {
  const hwpx = await pack(body)
  const of = async (buf: Buffer): Promise<T> => { const r = await parse(buf); assert.ok(r.success); return pick(r) }
  return { hwpx: await of(hwpx), hwp: await of(Buffer.from(await hwpxToHwp(hwpx))) }
}

/** 저장된 줄로 정한 HWP 쪽 수. HWP 로 옮길 때 글 없는 문단의 줄이 빠지므로 최상위 문단에는 자리 0 의 줄을 채운다 */
export async function hwpCachedPages(body: string): Promise<number> {
  const c = openHwp5Container(Buffer.from(await hwpxToHwp(await pack(body))))
  const records = readHwp5SectionRecords(c, readHwp5SectionStreams(c), [])[0]!
  const data = Buffer.alloc(36)
  for (const [at, v] of [[8, 1000], [12, 1000], [16, 850], [20, 600], [28, 42520]]) data.writeInt32LE(v, at)
  const filled = records.flatMap((r, i) => {
    if (r.tagId !== TAG_PARA_HEADER || r.level !== 0) return [r]
    const end = records.findIndex((n, k) => k > i && n.level === 0)
    const own = records.slice(i + 1, end < 0 ? undefined : end)
    return own.some(n => n.level === 1 && n.tagId === TAG_PARA_LINE_SEG) ? [r] : [r, { tagId: TAG_PARA_LINE_SEG, level: 1, size: 36, data }]
  })
  const d = detectHwp5SectionPages(filled)
  assert.ok(d.usable)
  return d.pages
}
