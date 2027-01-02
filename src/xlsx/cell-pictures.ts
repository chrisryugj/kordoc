/**
 * XLSX 칸 안에 넣은 그림(엑셀의 "셀에 배치"·IMAGE 함수) → 그림 파트. 칸에는 옛 엑셀이 보일 #VALUE! 만 저장되고 그림은 칸의 vm 번호를 따라가야 있다:
 * vm → xl/metadata.xml 의 valueMetadata → futureMetadata(XLRICHVALUE) 의 rvb → 리치 값(xl/richData/rdrichvalue.xml) → 그 구조(rdrichvaluestructure.xml)의
 * 그림 키 → 관계 파트(richValueRel.xml 또는 rdRichValueWebImage.xml) → xl/media ([MS-XLSX] 2.3.6.1.8 _localImage, 2.3.6.1.11 _webimage)
 */
import type JSZip from "jszip"
import { getAttr } from "../docx/xml.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { childrenByLocalName, localName } from "../shared/xml.js"
import { escapeLiteralTags } from "../script-tags.js"
import { escapeLiteralDollar } from "../table/builder.js"
import { stripDtd } from "../utils.js"
import { DOMParser } from "../xml/dom.js"
import { readRels, resolvePart } from "./sheet-charts.js"

/** 칸 그림 하나. part 가 없으면 패키지에 바이트가 없는 그림(주소만 저장한 IMAGE 함수) */
export interface CellPicture { part?: string; alt?: string }

/** vm 속성이 있는 칸 */
export interface RichCell { row: number; col: number; vm: number }

/** 리치 값 구조에서 그림을 가리키는 키와 설명 키의 자리 */
interface PictureKeys { local: number; web: number; text: number }

const index = (v: string | null | undefined): number => (v && /^\d{1,9}$/.test(v.trim()) ? Number(v) : -1)
const named = (root: Element, name: string): Element[] => [...root.getElementsByTagName("*")].filter(e => localName(e) === name)

/** 통합 문서의 칸 그림 표: vm(1부터) → 그림. 설명(alt, 이스케이프한 글)은 withAlt 일 때만 읽는다. 리치 값이 그림이 아니거나(분할 오류·주식 자료형 등) 이어진 자리가 깨졌으면 undefined */
export async function cellPictures(zip: JSZip, withAlt: boolean): Promise<(vm: number) => CellPicture | undefined> {
  const none = (): undefined => undefined
  const rels = await readRels(zip, "xl/workbook.xml")
  /** 관계 종류의 끝 이름으로 찾은 파트. 관계가 없으면 엑셀이 쓰는 이름 */
  const open = async (kind: string, usual: string): Promise<{ path: string; root: Element } | undefined> => {
    const rel = rels.find(r => !r.external && r.type.toLowerCase().endsWith(`/${kind.toLowerCase()}`))
    const path = rel ? resolvePart("xl/workbook.xml", rel.target) : usual
    const file = zip.file(path)
    if (!file) return undefined
    const root = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "xml")), "text/xml").documentElement
    return root ? { path, root: root as unknown as Element } : undefined
  }
  const meta = await open("sheetMetadata", "xl/metadata.xml")
  const rich = meta && await open("rdRichValue", "xl/richData/rdrichvalue.xml")
  const shape = rich && await open("rdRichValueStructure", "xl/richData/rdrichvaluestructure.xml")
  if (!meta || !rich || !shape) return none

  const keys: PictureKeys[] = childrenByLocalName(shape.root, "s").map(s => {
    const names = childrenByLocalName(s, "k").map(k => getAttr(k, "n") ?? "")
    return { local: names.indexOf("_rvRel:LocalImageIdentifier"), web: names.indexOf("WebImageIdentifier"), text: names.indexOf("Text") }
  })
  if (!keys.some(k => k.local >= 0 || k.web >= 0)) return none
  const values = childrenByLocalName(rich.root, "rv")
  const type = childrenByLocalName(meta.root, "metadataTypes").flatMap(t => childrenByLocalName(t, "metadataType")).findIndex(t => getAttr(t, "name") === "XLRICHVALUE") + 1
  const future = childrenByLocalName(meta.root, "futureMetadata").find(f => getAttr(f, "name") === "XLRICHVALUE")
  const valueIds = future ? childrenByLocalName(future, "bk").map(bk => index(getAttr(named(bk, "rvb")[0] ?? bk, "i"))) : []
  // vm(1부터) → 리치 값 번호. 칸마다 찾으면 rc 가 많은 bk 하나를 칸 수만큼 다시 훑는다
  const cellIds = childrenByLocalName(meta.root, "valueMetadata").flatMap(v => childrenByLocalName(v, "bk")).map(bk => {
    const rc = childrenByLocalName(bk, "rc").find(r => index(getAttr(r, "t")) === type)
    return (rc && valueIds[index(getAttr(rc, "v"))]) ?? -1
  })

  /** 관계 파트의 항목 차례 → 그림 파트(바깥 주소·없는 관계는 undefined) */
  const targets = async (kind: string, usual: string, idsOf: (root: Element) => Array<string | null>): Promise<Array<string | undefined>> => {
    const part = await open(kind, usual)
    if (!part) return []
    const own = new Map((await readRels(zip, part.path)).map(r => [r.id, r.external ? undefined : resolvePart(part.path, r.target)]))
    return idsOf(part.root).map(id => (id ? own.get(id) : undefined))
  }
  const local = await targets("richValueRel", "xl/richData/richValueRel.xml", root => childrenByLocalName(root, "rel").map(r => getAttr(r, "id")))
  const web = await targets("rdRichValueWebImage", "xl/richData/rdRichValueWebImage.xml", root => childrenByLocalName(root, "webImageSrd").map(s => {
    const blip = childrenByLocalName(s, "blip")[0]
    return blip ? getAttr(blip, "id") : null
  }))

  const resolve = (id: number): CellPicture | undefined => {
    const value = values[id]
    const at = value && keys[index(getAttr(value, "s"))]
    if (!value || !at || (at.local < 0 && at.web < 0)) return undefined
    const v = childrenByLocalName(value, "v")
    const list = at.local >= 0 ? local : web
    const n = index(v[at.local >= 0 ? at.local : at.web]?.textContent)
    if (n < 0 || n >= list.length) return undefined
    const part = list[n]
    const alt = withAlt && at.text >= 0 ? cleanImageAlt(v[at.text]?.textContent) : null
    return { ...(part ? { part } : {}), ...(alt ? { alt: escapeLiteralTags(escapeLiteralDollar(alt)) } : {}) }
  }
  // 리치 값마다 한 번만 푼다: vm 여럿이 한 값을 가리킬 수 있어 vm 으로 기억하면 값 크기 × vm 수만큼 다시 읽는다
  const known = new Map<number, CellPicture | undefined>()
  return vm => {
    const id = cellIds[vm - 1] ?? -1
    if (!known.has(id)) known.set(id, resolve(id))
    return known.get(id)
  }
}
