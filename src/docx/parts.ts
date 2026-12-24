/** DOCX 문서 파트: 스타일(styles.xml), 번호 매기기(numbering.xml), 관계(.rels) (parser.ts 에서 나눔) */

import type { LevelDef } from "./numbering.js"
import type { ParseWarning } from "../types.js"
import { findElements, getAttr, getChildElements, parseXml } from "./xml.js"

// ─── 스타일 파싱 ────────────────────────────────────────

export interface StyleInfo {
  name: string
  basedOn?: string
  outlineLevel?: number
  /** 스타일에 걸린 번호(w:pPr/w:numPr) — 번호 매긴 제목 "5.1 개요" */
  numId?: string
  ilvl?: number
  /** 스타일에 건 숨김(w:rPr/w:vanish). 적지 않았으면 undefined */
  vanish?: boolean
}

export function parseStyles(xml: string, warnings?: ParseWarning[]): Map<string, StyleInfo> {
  const doc = parseXml(xml, warnings, "word/styles.xml")
  const styles = new Map<string, StyleInfo>()
  const styleElements = findElements(doc, "style")

  for (const el of styleElements) {
    const styleId = getAttr(el, "styleId")
    if (!styleId) continue

    const nameEls = getChildElements(el, "name")
    const name = nameEls.length > 0 ? (getAttr(nameEls[0], "val") ?? "") : ""
    const basedOnEls = getChildElements(el, "basedOn")
    const basedOn = basedOnEls.length > 0 ? (getAttr(basedOnEls[0], "val") ?? undefined) : undefined

    // outlineLevel으로 heading 감지
    const pPrEls = getChildElements(el, "pPr")
    let outlineLevel: number | undefined
    let numId: string | undefined, ilvl: number | undefined
    if (pPrEls.length > 0) {
      const outlineEls = getChildElements(pPrEls[0], "outlineLvl")
      if (outlineEls.length > 0) {
        const val = getAttr(outlineEls[0], "val")
        if (val !== null) outlineLevel = parseInt(val, 10)
      }
      const numPrEls = getChildElements(pPrEls[0], "numPr")
      if (numPrEls.length > 0) {
        const idEls = getChildElements(numPrEls[0], "numId"), lvEls = getChildElements(numPrEls[0], "ilvl")
        numId = idEls.length > 0 ? (getAttr(idEls[0], "val") ?? undefined) : undefined
        ilvl = lvEls.length > 0 ? parseInt(getAttr(lvEls[0], "val") ?? "0", 10) : undefined
      }
    }

    // Heading 패턴 매칭
    if (outlineLevel === undefined) {
      const headingMatch = name.match(/^(?:heading|Heading)\s*(\d+)$/i)
      if (headingMatch) outlineLevel = parseInt(headingMatch[1], 10) - 1
    }

    const vanishEl = getChildElements(el, "rPr").flatMap(r => getChildElements(r, "vanish"))[0]
    const vanish = vanishEl && !/^(?:0|false|off)$/i.test(getAttr(vanishEl, "val") ?? "")

    styles.set(styleId, { name, basedOn, outlineLevel, numId, ilvl, ...(vanish === undefined ? {} : { vanish }) })
  }

  // basedOn 체인 해석 — Heading 기반 사용자 스타일의 outlineLevel 상속 (사이클 가드)
  for (const [styleId, info] of styles) {
    if (info.outlineLevel !== undefined) continue
    const seen = new Set<string>([styleId])
    let cur = info.basedOn
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const parent = styles.get(cur)
      if (!parent) break
      if (parent.outlineLevel !== undefined) {
        info.outlineLevel = parent.outlineLevel
        break
      }
      cur = parent.basedOn
    }
  }
  // 스타일 번호도 basedOn 으로 물려받는다
  for (const [styleId, info] of styles) {
    const seen = new Set<string>([styleId])
    for (let cur = info.basedOn; info.numId === undefined && cur && !seen.has(cur); cur = styles.get(cur)?.basedOn) {
      seen.add(cur)
      const parent = styles.get(cur)
      if (parent?.numId !== undefined) { info.numId = parent.numId; info.ilvl ??= parent.ilvl }
    }
  }
  // 숨김도 basedOn 으로 물려받는다
  for (const [styleId, info] of styles) {
    const seen = new Set<string>([styleId])
    for (let cur = info.basedOn; info.vanish === undefined && cur && !seen.has(cur); cur = styles.get(cur)?.basedOn) {
      seen.add(cur)
      const inherited = styles.get(cur)?.vanish
      if (inherited !== undefined) info.vanish = inherited
    }
  }
  return styles
}

// ─── 번호 매기기 파싱 ──────────────────────────────────

export interface NumberingInfo extends LevelDef {
  level: number
  /** w:lvl/w:pStyle — 이 수준에 묶인 문단 스타일 (스타일 numPr 에 ilvl 이 없을 때 수준을 정한다) */
  pStyle?: string
}

function parseLevel(lvl: Element, list: string): NumberingInfo {
  const ilvl = parseInt(getAttr(lvl, "ilvl") ?? "0", 10)
  const numFmtEls = getChildElements(lvl, "numFmt")
  const numFmt = numFmtEls.length > 0 ? (getAttr(numFmtEls[0], "val") ?? "bullet") : "bullet"
  const lvlTextEls = getChildElements(lvl, "lvlText")
  const startEls = getChildElements(lvl, "start")
  const lvlRestartEls = getChildElements(lvl, "lvlRestart")
  const pStyleEls = getChildElements(lvl, "pStyle")
  const lglEls = getChildElements(lvl, "isLgl")
  const picEls = getChildElements(lvl, "lvlPicBulletId")
  const fontEls = getChildElements(lvl, "rPr").flatMap(r => getChildElements(r, "rFonts"))
  const font = fontEls.length > 0 ? (getAttr(fontEls[0], "ascii") ?? getAttr(fontEls[0], "hAnsi") ?? undefined) : undefined
  // w:lvlRestart: 0 은 다시 세지 않음, N 은 N 번째 수준이나 그보다 높은 수준이 나올 때만 다시 셈(MS-OI29500 17.9.10).
  // 수준 0 은 더 높은 수준이 없어 값이 뜻이 없고, 자기 수준 이상을 가리키는 값은 무시한다(기본값)
  const restartVal = lvlRestartEls.length > 0 ? (getAttr(lvlRestartEls[0], "val")?.trim() ?? "") : ""
  const restartAt = /^[+-]?\d+$/.test(restartVal) && ilvl > 0 ? Number(restartVal) : undefined
  return {
    pStyle: pStyleEls.length > 0 ? (getAttr(pStyleEls[0], "val") ?? undefined) : undefined,
    numFmt, level: ilvl,
    lvlText: lvlTextEls.length > 0 ? (getAttr(lvlTextEls[0], "val") ?? "") : `%${ilvl + 1}.`,
    // w:start — 없으면 0 (ECMA-376 17.9.25, kats "0.1 소개")
    start: startEls.length > 0 ? parseInt(getAttr(startEls[0], "val") ?? "0", 10) || 0 : 0,
    continueAcrossHigherLevels: restartAt === 0,
    restartAfter: restartAt !== undefined && restartAt >= 1 && restartAt < ilvl ? restartAt : undefined,
    legal: lglEls.length > 0 && !/^(?:0|false|off)$/i.test(getAttr(lglEls[0], "val") ?? ""),
    ...(picEls.length > 0 ? { picBullet: true } : {}),
    ...(font ? { font } : {}),
    list,
  }
}

export function parseNumbering(xml: string, warnings?: ParseWarning[]): Map<string, Map<number, NumberingInfo>> {
  const doc = parseXml(xml, warnings, "word/numbering.xml")
  const abstractNums = new Map<string, Map<number, NumberingInfo>>()

  // 목록 스타일(numStyleLink)만 적은 abstractNum → 스타일 이름, 그 스타일을 정의한(styleLink) abstractNum 의 수준
  const links = new Map<string, string>()
  const linked = new Map<string, Map<number, NumberingInfo>>()

  // abstractNum 파싱
  const abstractElements = findElements(doc, "abstractNum")
  for (const el of abstractElements) {
    const abstractNumId = getAttr(el, "abstractNumId")
    if (!abstractNumId) continue
    const levels = new Map<number, NumberingInfo>()
    const lvlElements = getChildElements(el, "lvl")
    // w15:restartNumberingAfterBreak(MS-DOCX 2.5.2.1, ST_OnOff): 켜져 있으면 다음 절에서 이 목록 번호를 다시 센다
    const restartAtSection = /^(?:1|true|on)$/i.test(getAttr(el, "restartNumberingAfterBreak")?.trim() ?? "")
    for (const lvl of lvlElements) {
      const info = parseLevel(lvl, abstractNumId)
      if (restartAtSection) info.restartAtSection = true
      levels.set(info.level, info)
    }
    const link = getChildElements(el, "numStyleLink")[0], style = getChildElements(el, "styleLink")[0]
    if (link) links.set(abstractNumId, getAttr(link, "val") ?? "")
    if (style) linked.set(getAttr(style, "val") ?? "", levels)
    abstractNums.set(abstractNumId, levels)
  }

  // Word 의 "새 목록 스타일 정의"로 만든 번호: 문단이 쓰는 abstractNum 에는 수준 없이 스타일 이름만 있다(ECMA-376 17.9.21).
  // 종전엔 수준을 못 찾아 번호 없는 문단이 됐다. 같은 스타일끼리는 번호도 잇는다(수준의 list 가 같다)
  for (const [id, name] of links) {
    const levels = linked.get(name)
    if (levels && !abstractNums.get(id)!.size) abstractNums.set(id, levels)
  }

  // num → abstractNum 매핑
  const nums = new Map<string, Map<number, NumberingInfo>>()
  const numElements = findElements(doc, "num")
  for (const el of numElements) {
    const numId = getAttr(el, "numId")
    if (!numId) continue
    const abstractRefs = getChildElements(el, "abstractNumId")
    if (abstractRefs.length > 0) {
      const ref = getAttr(abstractRefs[0], "val")
      if (ref && abstractNums.has(ref)) {
        // w:lvlOverride/w:startOverride — 같은 모양을 쓰는 목록을 다른 번호에서 다시 시작
        const levels = new Map(abstractNums.get(ref)!)
        for (const ov of getChildElements(el, "lvlOverride")) {
          const ilvl = parseInt(getAttr(ov, "ilvl") ?? "0", 10)
          const so = getChildElements(ov, "startOverride")
          // w:lvlOverride 안 w:lvl: 이 목록에서만 수준 모양을 바꾼다 (17.9.8). 번호는 바탕 목록을 잇는다.
          // 그 안 w:start·w:lvlRestart 는 Word 가 읽지 않는다(MS-OI29500 17.9.25·17.9.10): 시작값과 다시 세기는 바탕 수준 것을 쓴다
          const own = getChildElements(ov, "lvl")[0]
          const prev = levels.get(ilvl)
          if (own) {
            levels.set(ilvl, {
              ...parseLevel(own, ref), level: ilvl, list: prev?.list ?? ref,
              start: prev?.start ?? 0, continueAcrossHigherLevels: prev?.continueAcrossHigherLevels, restartAfter: prev?.restartAfter,
              restartAtSection: prev?.restartAtSection,
            })
          }
          const base = levels.get(ilvl)
          if (so.length > 0 && base) levels.set(ilvl, { ...base, start: parseInt(getAttr(so[0], "val") ?? "0", 10) || 0, restart: true })
        }
        nums.set(numId, levels)
      }
    }
  }
  return nums
}

// ─── 관계 파싱 ─────────────────────────────────────────

export function parseRels(xml: string, warnings?: ParseWarning[], part?: string): Map<string, string> {
  const doc = parseXml(xml, warnings, part)
  const map = new Map<string, string>()
  const rels = findElements(doc, "Relationship")
  for (const rel of rels) {
    const id = getAttr(rel, "Id")
    const target = getAttr(rel, "Target")
    if (id && target) map.set(id, target)
  }
  return map
}
