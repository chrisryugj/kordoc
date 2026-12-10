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

    styles.set(styleId, { name, basedOn, outlineLevel, numId, ilvl })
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
  return styles
}

// ─── 번호 매기기 파싱 ──────────────────────────────────

export interface NumberingInfo extends LevelDef {
  level: number
  /** w:lvl/w:pStyle — 이 수준에 묶인 문단 스타일 (스타일 numPr 에 ilvl 이 없을 때 수준을 정한다) */
  pStyle?: string
}

export function parseNumbering(xml: string, warnings?: ParseWarning[]): Map<string, Map<number, NumberingInfo>> {
  const doc = parseXml(xml, warnings, "word/numbering.xml")
  const abstractNums = new Map<string, Map<number, NumberingInfo>>()

  // abstractNum 파싱
  const abstractElements = findElements(doc, "abstractNum")
  for (const el of abstractElements) {
    const abstractNumId = getAttr(el, "abstractNumId")
    if (!abstractNumId) continue
    const levels = new Map<number, NumberingInfo>()
    const lvlElements = getChildElements(el, "lvl")
    for (const lvl of lvlElements) {
      const ilvl = parseInt(getAttr(lvl, "ilvl") ?? "0", 10)
      const numFmtEls = getChildElements(lvl, "numFmt")
      const numFmt = numFmtEls.length > 0 ? (getAttr(numFmtEls[0], "val") ?? "bullet") : "bullet"
      const lvlTextEls = getChildElements(lvl, "lvlText")
      const startEls = getChildElements(lvl, "start")
      const lvlRestartEls = getChildElements(lvl, "lvlRestart")
      const pStyleEls = getChildElements(lvl, "pStyle")
      levels.set(ilvl, {
        pStyle: pStyleEls.length > 0 ? (getAttr(pStyleEls[0], "val") ?? undefined) : undefined,
        numFmt, level: ilvl,
        lvlText: lvlTextEls.length > 0 ? (getAttr(lvlTextEls[0], "val") ?? "") : `%${ilvl + 1}.`,
        // w:start — 없으면 0 (ECMA-376 17.9.25, kats "0.1 소개")
        start: startEls.length > 0 ? parseInt(getAttr(startEls[0], "val") ?? "0", 10) || 0 : 0,
        continueAcrossHigherLevels: lvlRestartEls.length > 0 && /^[+-]?0+$/.test(getAttr(lvlRestartEls[0], "val")?.trim() ?? ""),
        list: abstractNumId,
      })
    }
    abstractNums.set(abstractNumId, levels)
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
