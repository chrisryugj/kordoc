/**
 * OOXML 문서 정보(docProps/core.xml, ECMA-376 2부 핵심 속성) → DocumentMetadata. DOCX·XLSX·PPTX 가 같이 쓴다
 */
import type { DocumentMetadata } from "../types.js"

const DC = "http://purl.org/dc/elements/1.1/"
const TERMS = "http://purl.org/dc/terms/"

/** 이름공간으로 찾는다: 접두사(dc·dcterms·cp)는 문서가 정한다 */
function first(doc: Document, ns: string, name: string): Element | undefined {
  return doc.getElementsByTagNameNS(ns, name)[0]
}

/**
 * 제목·지은이·설명·키워드·만든 날짜·고친 날짜를 채운다. 빈 값은 두지 않는다.
 * 설명이 비면 주제(dc:subject), 키워드는 쉼표·쌍반점으로 나눈다: HWPX(hwpx/metadata.ts)·HWP5·PPT·XLS(hwp5/summary-info.ts)·PDF 와 같은 규칙
 */
export function applyCoreProperties(doc: Document, metadata: DocumentMetadata): void {
  const get = (ns: string, name: string) => first(doc, ns, name)?.textContent?.trim() || undefined
  const found: DocumentMetadata = {
    title: get(DC, "title") ?? get(TERMS, "title"),
    author: get(DC, "creator"),
    description: get(DC, "description") ?? get(DC, "subject"),
    createdAt: get(TERMS, "created"),
    modifiedAt: get(TERMS, "modified"),
  }
  // cp:keywords 는 글 사이에 언어별 cp:value 를 섞을 수 있다(CT_Keywords): 마디마다 끊어 앞뒤 낱말이 붙지 않게.
  // 이름공간은 핵심 속성 파트의 뿌리 요소 것(cp:coreProperties 와 같다)
  const root = doc.documentElement
  const words = root?.namespaceURI ? first(doc, root.namespaceURI, "keywords") : undefined
  const keywords: string[] = []
  for (let node = words?.firstChild; node; node = node.nextSibling) {
    for (const word of (node.textContent ?? "").split(/[,;]/)) if (word.trim()) keywords.push(word.trim())
  }
  if (keywords.length) found.keywords = keywords
  for (const [key, value] of Object.entries(found)) if (value !== undefined) Object.assign(metadata, { [key]: value })
}
