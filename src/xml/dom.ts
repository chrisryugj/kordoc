/**
 * XML 파서 — @xmldom/xmldom 의 DOMParser 와 같은 생성자·같은 DOM 모양을 낸다. 파싱은 quick-xml(Rust → wasm, rust/xml-flat)이 한다.
 *
 * 먼저 엄격 모드로 읽는다. 잘 짜인 문서는 @xmldom 과 같은 트리를 낸다: 문서 자식에 XML 선언(처리 명령)·주석·루트 앞 공백,
 * CDATA 는 따로(nodeType 4), 엔티티로 갈린 글은 한 노드, 줄바꿈은 \n, 속성 값의 탭·줄바꿈은 공백(문자 참조는 그대로),
 * 없는 속성은 null, xmlns 선언도 속성.
 * 엄격 모드가 거절한 문서(깨진 XML·DOCTYPE·선언 안 된 접두사 등)는 복구 모드로 다시 읽는다. 복구 모드는 깨진 곳을 고쳐 읽고
 * onError 로 알린다 — @xmldom 이 경고만 내던 것(따옴표 없는 속성 값 등)은 "warning", 그 밖은 "error". 루트 요소를 못 찾으면
 * "fatalError" 를 알리고 던진다. 고치는 규칙은 rust/xml-flat/src/lib.rs.
 * kordoc 이 쓰는 읽기 API 와 렌더 경로의 고치기 API(setAttribute·removeChild·appendChild·insertBefore·cloneNode·createElement)에
 * 깊은 요소를 뺄 때 쓰는 removeElementChildren 만 둔다.
 */

import { XML_FLAT_WASM } from "./xml-flat-wasm.js"
import type { ParseWarning } from "../types.js"
import { KordocError } from "../utils.js"

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Engine {
  memory: WebAssembly.Memory
  alloc(len: number): number
  dealloc(p: number, len: number): void
  parse(p: number, len: number, flags: number): number
  ops_ptr(): number
  ops_len(): number
  strs_ptr(): number
  strs_len(): number
  reset(): void
}

let compiled: WebAssembly.Module | null | undefined
let engine: Engine | null | undefined
/** wasm 메모리가 이보다 커지면(큰 입력) 인스턴스를 버린다: wasm 메모리는 줄지 않는다. 버린 인스턴스의 메모리는 GC 가 거둘 때까지
 *  남아서, 곧바로 다시 파싱하면(가리기가 원본과 결과를 읽는다) 33MB 구역에서 새 인스턴스가 메모리를 또 잡았다.
 *  그래서 버린 큰 인스턴스는 약한 참조로 두어, GC 가 아직 거두지 않았으면(메모리가 아직 남아 있으면) 다음 파싱이 이어 쓴다 */
const ENGINE_MEMORY_CAP = 32 * 1024 * 1024
/** 이보다 큰 메모리는 약한 참조로도 두지 않는다: WeakRef 는 만든 일(동기 실행 한 토막)이 끝날 때까지 대상을 붙잡는데, 호출자는 DOM 을 받은
 *  그 토막에서 구역을 다 걷는다. 69MB 구역의 wasm 메모리 200MB 남짓이 걷는 내내 남아 최고 RSS 에 얹혔다 */
const ENGINE_LINGER_CAP = 128 * 1024 * 1024
let lingering: WeakRef<Engine> | undefined
function releaseBigEngine(w: Engine): void {
  const size = w.memory.buffer.byteLength
  if (size <= ENGINE_MEMORY_CAP) return
  engine = undefined
  lingering = size <= ENGINE_LINGER_CAP ? new WeakRef(w) : undefined
}
function wasm(): Engine | null {
  if (engine === undefined) {
    try {
      // 동기 컴파일 — Chrome 은 메인 스레드에서 8MB 까지(2023-05 V8), Firefox·Safari 는 제한 없음. 이 모듈은 100KB 아래
      compiled ??= new WebAssembly.Module(Uint8Array.from(atob(XML_FLAT_WASM), c => c.charCodeAt(0)))
      engine = lingering?.deref() ?? new WebAssembly.Instance(compiled).exports as unknown as Engine
      lingering = undefined
    } catch {
      compiled = null
      engine = null
    }
  }
  return engine
}

const XMLNS_NS = "http://www.w3.org/2000/xmlns/"
const XML_NS = "http://www.w3.org/XML/1998/namespace"
const EMPTY: XNode[] = []
const EMPTY_DECL: readonly string[] = []
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 문서 순서로 자손(자기 자신 빼고)마다 visit 을 부른다. 반복문이라 깊은 중첩에서도 호출 스택이 넘치지 않는다.
 *  발생기(function*)로 돌면 55만 요소 구역에서 getElementsByTagName 한 번이 0.1초였다 */
function eachDescendant(root: XNode, visit: (n: XNode) => void): void {
  const lists: XNode[][] = [root.childNodes]
  const at: number[] = [0]
  while (lists.length) {
    const top = lists.length - 1
    const kids = lists[top]!
    const i = at[top]!
    if (i >= kids.length) { lists.pop(); at.pop(); continue }
    at[top] = i + 1
    const c = kids[i]!
    visit(c)
    if (c.childNodes.length) { lists.push(c.childNodes); at.push(0) }
  }
}

abstract class XNode {
  parentNode: XNode | null = null
  previousSibling: XNode | null = null
  nextSibling: XNode | null = null
  childNodes: XNode[] = EMPTY
  constructor(public ownerDocument: XDocument | null) {}
  abstract readonly nodeType: number
  abstract readonly nodeName: string
  get firstChild(): XNode | null { return this.childNodes[0] ?? null }
  get lastChild(): XNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nodeValue(): string | null { return null }
  hasChildNodes(): boolean { return this.childNodes.length > 0 }
  get textContent(): string | null {
    let s = ""
    eachDescendant(this, c => { if (c.nodeType === 3 || c.nodeType === 4) s += (c as XCharacterData).data })
    return s
  }
  /** @xmldom Node.toString 과 같은 XML 직렬화 */
  toString(): string {
    const buf: string[] = []
    serialize(this, buf, new Map())
    return buf.join("")
  }
  appendChild<T extends XNode>(node: T): T { return this.insertBefore(node, null) }
  insertBefore<T extends XNode>(node: T, ref: XNode | null): T {
    node.parentNode?.removeChild(node)
    if (this.childNodes === EMPTY) this.childNodes = []
    const at = ref ? this.childNodes.indexOf(ref) : -1
    const i = at < 0 ? this.childNodes.length : at
    this.childNodes.splice(i, 0, node)
    node.parentNode = this
    node.previousSibling = this.childNodes[i - 1] ?? null
    node.nextSibling = this.childNodes[i + 1] ?? null
    if (node.previousSibling) node.previousSibling.nextSibling = node
    if (node.nextSibling) node.nextSibling.previousSibling = node
    return node
  }
  removeChild<T extends XNode>(node: T): T {
    const i = this.childNodes.indexOf(node)
    if (i < 0) throw new Error("removeChild: 자식이 아닙니다")
    this.childNodes.splice(i, 1)
    if (node.previousSibling) node.previousSibling.nextSibling = node.nextSibling
    if (node.nextSibling) node.nextSibling.previousSibling = node.previousSibling
    node.parentNode = node.previousSibling = node.nextSibling = null
    return node
  }
  /** 자식 요소를 모두 뺀다(글은 둔다). 하나씩 removeChild 하면 자식 수의 제곱이다(20만 개 42초) */
  removeElementChildren(): void {
    const kept: XNode[] = []
    for (const n of this.childNodes) {
      const last = kept[kept.length - 1]
      n.parentNode = n.nodeType === 1 ? null : this
      n.previousSibling = n.nodeType === 1 ? null : last ?? null
      n.nextSibling = null
      if (n.nodeType === 1) continue
      if (last) last.nextSibling = n
      kept.push(n)
    }
    this.childNodes = kept
  }
  getElementsByTagName(name: string): XElement[] {
    const out: XElement[] = []
    eachDescendant(this, c => { if (c.nodeType === 1 && (name === "*" || (c as XElement).tagName === name)) out.push(c as XElement) })
    return out
  }
  getElementsByTagNameNS(ns: string | null, local: string): XElement[] {
    const out: XElement[] = []
    eachDescendant(this, c => {
      if (c.nodeType !== 1) return
      const e = c as XElement
      if ((local === "*" || e.localName === local) && (ns === "*" || e.namespaceURI === (ns || null))) out.push(e)
    })
    return out
  }
}

abstract class XCharacterData extends XNode {
  constructor(doc: XDocument | null, public data: string) { super(doc) }
  get nodeValue(): string { return this.data }
  get textContent(): string { return this.data }
  get length(): number { return this.data.length }
}
class XText extends XCharacterData {
  get nodeType() { return 3 }
  get nodeName() { return "#text" }
  cloneNode(): XText { return new XText(this.ownerDocument, this.data) }
}
class XCData extends XCharacterData {
  get nodeType() { return 4 }
  get nodeName() { return "#cdata-section" }
  cloneNode(): XCData { return new XCData(this.ownerDocument, this.data) }
}
class XComment extends XCharacterData {
  get nodeType() { return 8 }
  get nodeName() { return "#comment" }
  get textContent(): string { return this.data }
  cloneNode(): XComment { return new XComment(this.ownerDocument, this.data) }
}
class XPI extends XCharacterData {
  constructor(doc: XDocument | null, public target: string, data: string) { super(doc, data) }
  get nodeType() { return 7 }
  get nodeName() { return this.target }
  cloneNode(): XPI { return new XPI(this.ownerDocument, this.target, this.data) }
}

class XAttr {
  constructor(public name: string, public value: string, public namespaceURI: string | null, public ownerElement: XElement) {}
  get nodeType() { return 2 }
  get nodeName() { return this.name }
  get nodeValue() { return this.value }
  get localName() { const i = this.name.indexOf(":"); return i < 0 ? this.name : this.name.slice(i + 1) }
  get prefix() { const i = this.name.indexOf(":"); return i < 0 ? null : this.name.slice(0, i) }
  get specified() { return true }
}

type NamedNodeMap = XAttr[] & { getNamedItem(name: string): XAttr | null; getNamedItemNS(ns: string | null, local: string): XAttr | null; item(i: number): XAttr | null }

/** 파싱한 문서의 연산 열과 문자열: 요소 속성을 문자열로 짓지 않고 여기서 바로 읽는다.
 *  bytes 가 있으면 원문은 UTF-8 바이트이고(parseFromBytes) 원문 조각의 (시작, 길이)는 바이트 단위다. text 는 "" */
interface AttrSource { ops: Uint32Array; text: string; owned: string; bytes?: Utf8Bytes }

/** Node Buffer 가운데 쓰는 것 (UTF-8 바이트 원문) */
export type Utf8Bytes = Uint8Array & { toString(encoding: "utf8", start: number, end: number): string }

/** Node 의 Buffer (없는 환경은 parseFromBytes 를 쓰지 못한다) */
const NodeBuffer = (globalThis as { Buffer?: { from(buffer: ArrayBufferLike, byteOffset: number, length: number): Utf8Bytes } }).Buffer

const ASCII_CHARS = Array.from({ length: 128 }, (_, c) => String.fromCharCode(c))
/** UTF-8 바이트 구간 → 문자열. 짧은 ASCII(속성 값 "0"·"BREAK")는 JS 에서 바로 잇는다(조각마다 Buffer 를 부르면 호출 값이 더 든다) */
function bytesStr(u8: Utf8Bytes, a: number, len: number): string {
  if (len > 12) return u8.toString("utf8", a, a + len)
  let out = ""
  for (let i = a, e = a + len; i < e; i++) {
    const c = u8[i]!
    if (c > 127) return u8.toString("utf8", a, a + len)
    out += ASCII_CHARS[c]!
  }
  return out
}
/** UTF-8 바이트 구간이 name 과 같은가. ASCII 가 아닌 글자를 만나면 풀어서 견준다 */
function bytesIs(u8: Utf8Bytes, a: number, len: number, name: string): boolean {
  const n = name.length
  // UTF-8 바이트 수는 UTF-16 단위 수보다 적지 않다. 같으면 모두 ASCII 일 때만 같은 글이다
  if (len < n) return false
  for (let j = 0; j < n; j++) {
    const c = name.charCodeAt(j)
    if (c > 127) return u8.toString("utf8", a, a + len) === name
    if (c !== u8[a + j]) return false
  }
  return len === n
}

/** 문자열 참조 (시작, 길이): 길이 맨 위 비트가 서면 바꾼 문자열 버퍼, 아니면 원문 조각 */
const refStr = (s: AttrSource, a: number, b: number): string =>
  b & 0x80000000 ? own(s.owned.slice(a, a + (b & 0x7fffffff))) : s.bytes ? bytesStr(s.bytes, a, b) : own(s.text.slice(a, a + b))
/** 원문을 가리키지 않는 사본. V8 은 13자 이상 slice 를 원문 조각(원문 참조)으로 만든다: 파싱 결과 블록에 든 칸 글 조각 1만 5천 개가
 *  DOM 을 버린 뒤에도 33MB 구역 원문(66MB)을 쥐고 있었다. 앞에 한 글자를 붙여(이은 문자열) 자르면 slice 가 이은 문자열을 새로 펴므로 원문과 끊긴다 */
const own = (s: string): string => s.length < 13 ? s : (" " + s).slice(1)
/** 문자열 참조가 name 과 같은가 (새 문자열을 만들지 않는다) */
const refIs = (s: AttrSource, a: number, b: number, name: string): boolean =>
  b & 0x80000000 ? (b & 0x7fffffff) === name.length && s.owned.startsWith(name, a) : s.bytes ? bytesIs(s.bytes, a, b, name) : b === name.length && s.text.startsWith(name, a)

class XElement extends XNode {
  /** 속성 [이름, 값, 이름, 값, …]. 파싱한 요소는 읽기만 하는 동안 짓지 않는다(_at): 33MB 구역(요소 55만·속성 180만)에서
   *  속성 문자열과 배열이 힙 315MB 가운데 절반을 넘었다. 고치거나 목록을 달라면 그때 짓는다 */
  declare private _list: string[] | undefined
  /** 파싱한 요소: 연산 열(ownerDocument._src.ops)에서 속성 수가 있는 자리. 속성을 지었으면 -1 */
  private _at: number
  declare private _ns: string | null | undefined
  declare private _attrs: NamedNodeMap | undefined
  constructor(doc: XDocument | null, public tagName: string, attrs: string[] | null, at = -1) {
    super(doc)
    this._at = at
    if (attrs) this._list = attrs
  }
  get _a(): string[] {
    if (this._list) return this._list
    const list: string[] = []
    const s = this.ownerDocument?._src
    if (s && this._at >= 0) {
      const ops = s.ops, n = ops[this._at]!
      for (let k = 0, i = this._at + 1; k < n; k++, i += 4) list.push(refStr(s, ops[i]!, ops[i + 1]!), refStr(s, ops[i + 2]!, ops[i + 3]!))
    }
    this._at = -1
    return (this._list = list)
  }
  get nodeType() { return 1 }
  get nodeName() { return this.tagName }
  get localName() { const i = this.tagName.indexOf(":"); return i < 0 ? this.tagName : this.tagName.slice(i + 1) }
  get prefix() { const i = this.tagName.indexOf(":"); return i < 0 ? null : this.tagName.slice(0, i) }
  get namespaceURI(): string | null {
    if (this._ns === undefined) this._ns = lookupNamespace(this, this.prefix)
    return this._ns
  }
  getAttribute(name: string): string | null {
    if (!this._list && this._at >= 0) {
      const s = this.ownerDocument!._src!, ops = s.ops, n = ops[this._at]!
      for (let k = 0, i = this._at + 1; k < n; k++, i += 4) if (refIs(s, ops[i]!, ops[i + 1]!, name)) return refStr(s, ops[i + 2]!, ops[i + 3]!)
      return null
    }
    const a = this._a
    for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1]!
    return null
  }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null }
  getAttributeNS(ns: string | null, local: string): string | null {
    for (const at of this.attributes) if (at.localName === local && at.namespaceURI === (ns || null)) return at.value
    return null
  }
  setAttribute(name: string, value: string): void {
    const a = this._a, v = String(value)
    for (let i = 0; i < a.length; i += 2) if (a[i] === name) { a[i + 1] = v; this._attrs = undefined; return }
    a.push(name, v); this._attrs = undefined
  }
  removeAttribute(name: string): void {
    const a = this._a
    for (let i = 0; i < a.length; i += 2) if (a[i] === name) { a.splice(i, 2); this._attrs = undefined; return }
  }
  get attributes(): NamedNodeMap {
    if (!this._attrs) {
      const list = [] as unknown as NamedNodeMap
      for (let i = 0; i < this._a.length; i += 2) {
        const name = this._a[i]!
        const ns = name === "xmlns" || name.startsWith("xmlns:") ? XMLNS_NS : name.includes(":") ? lookupNamespace(this, name.slice(0, name.indexOf(":"))) : null
        list.push(new XAttr(name, this._a[i + 1]!, ns, this))
      }
      list.getNamedItem = (n: string) => list.find(x => x.name === n) ?? null
      list.getNamedItemNS = (ns: string | null, l: string) => list.find(x => x.localName === l && x.namespaceURI === (ns || null)) ?? null
      list.item = (i: number) => list[i] ?? null
      this._attrs = list
    }
    return this._attrs
  }
  cloneNode(deep = false): XElement {
    const e = new XElement(this.ownerDocument, this.tagName, this._a.slice())
    if (!deep) return e
    // 반복문으로 — 깊은 중첩에서도 호출 스택이 넘치지 않는다
    const todo: Array<[XNode, XNode]> = [[this, e]]
    while (todo.length) {
      const [src, dst] = todo.pop()!
      for (const c of src.childNodes) {
        const copy = c.nodeType === 1 ? new XElement(c.ownerDocument, (c as XElement).tagName, (c as XElement)._a.slice()) : (c as any).cloneNode()
        dst.appendChild(copy)
        if (c.nodeType === 1 && c.childNodes.length) todo.push([c, copy])
      }
    }
    return e
  }
}

class XDocument extends XNode {
  /** 파싱한 문서: 요소 속성을 읽을 연산 열과 문자열 */
  declare _src: AttrSource | undefined
  constructor() { super(null) }
  get nodeType() { return 9 }
  get nodeName() { return "#document" }
  get textContent(): null { return null }
  get documentElement(): XElement | null { return (this.childNodes.find(c => c.nodeType === 1) as XElement | undefined) ?? null }
  get doctype(): null { return null }
  createElement(name: string): XElement { return new XElement(this, name, []) }
  createTextNode(data: string): XText { return new XText(this, data) }
  createCDATASection(data: string): XCData { return new XCData(this, data) }
  createComment(data: string): XComment { return new XComment(this, data) }
}

/** 접두사 → 네임스페이스 (조상의 xmlns 선언, 없으면 null) */
function lookupNamespace(from: XNode | null, prefix: string | null): string | null {
  if (prefix === "xml") return XML_NS
  if (prefix === "xmlns") return XMLNS_NS
  const key = prefix ? `xmlns:${prefix}` : "xmlns"
  for (let n = from; n && n.nodeType === 1; n = n.parentNode) {
    const v = (n as XElement).getAttribute(key)
    if (v !== null) return v || null
  }
  return null
}

/** 복구 기록 (wasm op 6) — 수준별 건수와 첫 문구 */
interface Issue { level: "warning" | "error"; count: number; msg: string }
/** wasm flags: 모두 ASCII · 복구 모드 */
const ASCII = 1, RECOVER = 2
/**
 * 문서 하나의 노드(요소·글·CDATA·주석·처리 명령) 수 상한. 코퍼스(HWPX·DOCX·XLSX·PPTX·ODT·HWPML 2,647개, 파싱 1.7만 번)에서 가장 많은
 * 것이 34.7만 개(DOCX 본문)라 그 5.8배. 빈 <hp:p/> 500만 개를 넣은 55KB HWPX 가 DOM 을 다 지어 RSS 2.3GB 였다. 넘으면 짓기 전에 던진다
 */
export const MAX_XML_NODES = 2_000_000

/** TextEncoder 가 쓸 UTF-8 바이트 수 (짝 없는 대리 글자는 U+FFFD 3바이트). Node 는 Buffer.byteLength(같은 셈, 33MB 구역에서 JS 로 세면 0.1초) */
function utf8Length(s: string): number {
  const B = (globalThis as { Buffer?: { byteLength(s: string, enc: string): number } }).Buffer
  if (B) return B.byteLength(s, "utf8")
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n++
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++ }
    else n += 3
  }
  return n
}

/** wasm 으로 읽어 DOM 을 짓는다. issues 가 없으면 엄격 모드 — 잘 짜인 문서가 아니면 null. 있으면 복구 모드 — 늘 문서를 내고 고친 곳을 issues 에.
 *  bytes 를 주면(올바른 UTF-8, 엄격 모드만) text 대신 그 바이트를 읽고 원문 조각을 바이트 자리로 든다 */
function build(w: Engine, text: string, issues?: Issue[], bytes?: Utf8Bytes): XDocument | null {
  let code: number
  /** 바이트 길: wasm 메모리 안에 둔 원문 자리 */
  let at = 0
  if (bytes) {
    // 바이트를 그대로 옮긴다. ASCII 표시를 주면 wasm 이 원문 조각 자리를 바이트 단위로 낸다(UTF-16 자리로 바꾸지 않는다)
    at = w.alloc(bytes.length)
    new Uint8Array(w.memory.buffer, at, bytes.length).set(bytes)
    code = w.parse(at, bytes.length, ASCII)
  } else {
    // 원문을 wasm 메모리에 바로 UTF-8 로 쓴다 (중간 사본 없이). UTF-8 길이를 먼저 세어 딱 그만큼 잡는다: 문자열 길이만큼 잡고
    // 모자라면 3배로 늘리던 것은 한글 섞인 33MB 구역에서 wasm 메모리를 140MB 로 키웠다(UTF-8 은 40MB)
    const cap = utf8Length(text)
    const p = w.alloc(cap)
    const { written } = encoder.encodeInto(text, new Uint8Array(w.memory.buffer, p, cap))
    // 모두 ASCII 면(바이트 수 = 문자열 길이) wasm 이 UTF-16 위치를 세지 않는다
    code = w.parse(p, written, (written === text.length ? ASCII : 0) | (issues ? RECOVER : 0))
    w.dealloc(p, cap)
  }
  if (code !== 0) {
    if (!bytes) { w.reset(); releaseBigEngine(w) }
    return null
  }
  // 바이트 길은 이 문서만 쓰는 인스턴스다: 연산 열과 원문을 wasm 메모리에 둔 채로 읽는다(꺼내 두면 같은 것을 두 벌 든다). 인스턴스를 다시 부르지
  // 않으므로 메모리가 늘거나 바뀌지 않고, DOM 을 놓으면 메모리도 놓인다
  const ops = bytes ? new Uint32Array(w.memory.buffer, w.ops_ptr(), w.ops_len()) : new Uint32Array(w.memory.buffer, w.ops_ptr(), w.ops_len()).slice()
  const owned = decoder.decode(new Uint8Array(w.memory.buffer, w.strs_ptr(), w.strs_len()))
  if (bytes) bytes = NodeBuffer!.from(w.memory.buffer, at, bytes.length)
  else { w.reset(); releaseBigEngine(w) }
  // 노드 수 상한: 짓기 전에 연산 열만 세어 본다. 요소마다 자식 수도 센다(자식 배열을 딱 맞게 잡으려고: 빈 배열에 넣으면 V8 이
  // 자식 하나에도 17칸을 잡아 55만 요소 구역에서 자식 배열만 50MB 였다)
  let nodes = 0
  for (let i = 0; i < ops.length;) {
    const op = ops[i++]
    if (op === 0) { nodes++; i += 3 + ops[i + 2]! * 4 }
    else if (op === 2 || op === 3 || op === 4) { nodes++; i += 2 }
    else if (op === 5) { nodes++; i += 4 }
    else if (op === 6) i += 4
  }
  if (nodes > MAX_XML_NODES) throw new KordocError(`XML 노드 수 초과 (${nodes}개, 상한 ${MAX_XML_NODES}개): 압축 해제 폭탄 의심`)
  // 상한 안이면 요소마다 자식 수를 센다
  let elements = 0
  const counts: number[] = []
  const open: number[] = []
  for (let i = 0; i < ops.length;) {
    const op = ops[i++]
    if (op === 1) { open.pop(); continue }
    if (op === 6) { i += 4; continue }
    if (open.length) counts[open[open.length - 1]!]!++
    if (op === 0) { i += 3 + ops[i + 2]! * 4; counts.push(0); open.push(elements++) }
    else if (op === 5) i += 4
    else i += 2
  }
  const src: AttrSource = bytes ? { ops, text: "", owned, bytes } : { ops, text, owned }
  /** 문자열 참조 (시작, 길이) — 길이 맨 위 비트가 서면 바꾼 문자열 버퍼, 아니면 원문 조각(복사하지 않는다) */
  const str = (a: number, b: number): string => refStr(src, a, b)
  /** 요소 이름은 같은 문자열 하나를 함께 쓴다 (요소마다 짧은 이름 사본이 남지 않게). 길이별로 이미 본 이름과 원문 자리를 바로
   *  맞대어 요소마다 이름 문자열을 새로 만들지 않는다. 같은 길이 이름이 아주 많으면(만든 XML) 64개 넘게는 기억하지 않는다 */
  const names = new Map<number, string[]>()
  const nameAt = (a: number, b: number): string => {
    const len = b & 0x7fffffff
    const seen = names.get(len)
    if (seen) for (const s of seen) if (refIs(src, a, b, s)) return s
    const s = str(a, b)
    if (!seen) names.set(len, [s])
    else if (seen.length < 64) seen.push(s)
    return s
  }
  /** 이름의 접두사 (없으면 null) */
  const prefixes = new Map<string, string | null>()
  const prefixOf = (q: string): string | null => {
    let p = prefixes.get(q)
    if (p === undefined) { const c = q.indexOf(":"); p = c < 0 ? null : q.slice(0, c); prefixes.set(q, p) }
    return p
  }

  const doc = new XDocument()
  doc._src = src
  let cur: XNode = doc
  // 선언된 접두사 — 선언 안 된 접두사는 엄격 모드면 거절, 복구 모드면 네임스페이스 없이 두고 알린다
  let unboundSeen = false
  const bound = new Map<string, number>()
  const unbound = (pf: string | null) => pf !== null && pf !== "xml" && pf !== "xmlns" && !bound.get(pf)
  /** 열린 요소마다 그 요소가 선언한 접두사 목록. 선언이 없는 요소(거의 모두)는 빈 목록 하나(EMPTY_DECL)를 함께 쓴다:
   *  요소마다 빈 배열 둘과 판정 함수 하나를 새로 만들어 요소 60만 개 구역(1만 행 표)에서 DOM 짓기의 할당이 294MB 였다(지금 76MB) */
  const declared: Array<readonly string[]> = []
  /** 열린 요소마다 채운 자식 수 (문서 자식은 넣기만 한다: 루트 뒤 글을 버리므로 센 수와 다를 수 있다) */
  const fill: number[] = []
  let element = 0
  const add = (parent: XNode, node: XNode) => {
    if (parent.childNodes === EMPTY) parent.childNodes = []
    const kids = parent.childNodes
    const k = parent === doc ? kids.length : fill[fill.length - 1]!++
    const last = k > 0 ? kids[k - 1] : undefined
    if (last) { last.nextSibling = node; node.previousSibling = last }
    node.parentNode = parent
    if (k < kids.length) kids[k] = node
    else kids.push(node)
  }
  for (let i = 0; i < ops.length;) {
    const op = ops[i++]
    if (op === 0) {
      const name = nameAt(ops[i]!, ops[i + 1]!)
      i += 2
      const at = i
      const n = ops[i++]!
      let decl: string[] | undefined
      // 속성 이름은 xmlns: 선언이거나 접두사가 있을 때만 문자열로 꺼낸다
      let keys: string[] | undefined
      for (let k = 0; k < n; k++, i += 4) {
        const ka = ops[i]!, kb = ops[i + 1]!
        const len = kb & 0x7fffffff
        let colon = false
        if (bytes && !(kb & 0x80000000)) for (let j = ka; j < ka + len && !colon; j++) colon = bytes[j] === 58
        else {
          const s = kb & 0x80000000 ? owned : text
          for (let j = ka; j < ka + len && !colon; j++) colon = s.charCodeAt(j) === 58
        }
        if (!colon) continue
        const key = str(ka, kb)
        ;(keys ??= []).push(key)
        if (key.startsWith("xmlns:")) { const pf = key.slice(6); (decl ??= []).push(pf); bound.set(pf, (bound.get(pf) ?? 0) + 1) }
      }
      let bad = unbound(prefixOf(name))
      if (keys) for (let k = 0; k < keys.length && !bad; k++) bad = unbound(prefixOf(keys[k]!))
      if (bad) { if (!issues) return null; unboundSeen = true }
      declared.push(decl ?? EMPTY_DECL)
      const el = new XElement(doc, name, null, at)
      add(cur, el)
      // 자식 수만큼 잡은 배열 (아주 많으면 V8 이 느린 사전 배열로 만들므로 넣으며 늘린다)
      const c = counts[element++]!
      if (c > 0 && c <= 32768) el.childNodes = new Array(c)
      fill.push(0)
      cur = el
    } else if (op === 1) {
      const decl = declared.pop()
      if (decl && decl.length) for (const pf of decl) bound.set(pf, bound.get(pf)! - 1)
      fill.pop()
      cur = cur.parentNode!
    } else if (op === 2) {
      const t = str(ops[i++]!, ops[i++]!)
      // @xmldom 은 루트 뒤 문서 수준 글(끝 줄바꿈)을 버린다 — 루트 앞 글은 둔다
      if (cur !== doc || !doc.documentElement) add(cur, new XText(doc, t))
    }
    else if (op === 3) add(cur, new XCData(doc, str(ops[i++]!, ops[i++]!)))
    else if (op === 4) add(cur, new XComment(doc, str(ops[i++]!, ops[i++]!)))
    else if (op === 5) { const t = str(ops[i++]!, ops[i++]!), d = str(ops[i++]!, ops[i++]!); add(cur, new XPI(doc, t, d)) }
    else if (op === 6) { const level = ops[i++] === 1 ? "warning" : "error", count = ops[i++]!; issues!.push({ level, count, msg: str(ops[i++]!, ops[i++]!) }) }
  }
  if (unboundSeen) issues!.push({ level: "error", count: 1, msg: "선언 안 된 네임스페이스 접두사" })
  return doc.documentElement || issues ? doc : null
}

type OnError = (level: "warning" | "error" | "fatalError", msg: string) => void

/** DOMParser 옵션 — 고쳐 읽은 곳을 MALFORMED_XML 경고로 모은다. 루트가 없으면 파서가 던지므로 호출자 catch 가 알린다 */
export function warnInto(warnings: ParseWarning[] | undefined, part: string): { onError?: OnError } {
  return { onError: (level, msg) => { if (level !== "fatalError") warnings?.push({ code: "MALFORMED_XML", message: `${part} XML ${level === "warning" ? "경고" : "오류"}: ${msg}` }) } }
}

/** @xmldom DOMParser 와 같은 생성자·메서드 (mimeType 은 받기만 한다 — 늘 XML 로 읽는다) */
export class DOMParser {
  constructor(private readonly options?: { onError?: OnError; reportReplacementCharacters?: boolean }) {}
  parseFromString(source: string, _mimeType?: string): Document {
    const onError = this.options?.onError
    const w = wasm()
    if (!w) throw new Error("XML 파서(wasm)를 띄울 수 없습니다 — WebAssembly 를 쓸 수 없는 환경")
    const issues: Issue[] = []
    let text = source
    // 맨 앞 BOM 은 버린다 (@xmldom 은 루트 밖 글 오류로 알렸다)
    if (text.charCodeAt(0) === 0xfeff) { text = text.slice(1); issues.push({ level: "error", count: 1, msg: "문서 맨 앞 BOM(U+FEFF)을 버림" }) }
    if (this.options?.reportReplacementCharacters !== false && text.includes("\ufffd")) issues.push({ level: "warning", count: 1, msg: "대체 문자(U+FFFD)가 있음 — 원본 인코딩이 깨졌을 수 있음" })
    if (text.includes("\r")) text = text.replace(/\r\n?/g, "\n")
    const doc = build(w, text) ?? build(w, text, issues)!
    for (const { level, count, msg } of issues) onError?.(level, count > 1 ? `${msg} (외 ${count - 1}건)` : msg)
    if (!doc.documentElement) {
      onError?.("fatalError", "루트 요소가 없음")
      throw new Error("XML 파싱 실패: 루트 요소가 없음")
    }
    return doc as unknown as Document
  }
  /**
   * UTF-8 바이트째 읽는다(큰 구역용, Node): 원문을 UTF-16 문자열로 풀지 않는다. 한글이 섞인 69MB 구역은 문자열이 131MB 이고 DOM 이 사는 동안 함께 살았다.
   * 바이트는 파서가 제 메모리로 옮겨 든다: 부른 쪽은 돌려받은 뒤 바이트를 놓아도 된다.
   * 부르는 쪽이 지킬 것: 올바른 UTF-8 이고, 맨 앞 BOM·\r·U+FFFD 가 없다(parseFromString 이 고치거나 알리는 것들). 결과 DOM 은 그 바이트를
   * 풀어 parseFromString 에 준 것과 같다. 엄격 모드로 읽히지 않으면 null: 부르는 쪽이 글로 풀어 parseFromString 으로 다시 읽는다
   */
  parseFromBytes(bytes: Utf8Bytes): Document | null {
    if (!wasm() || !NodeBuffer) throw new Error("XML 파서(wasm)를 띄울 수 없습니다 — WebAssembly 를 쓸 수 없는 환경")
    // 이 문서만 쓰는 인스턴스: 원문과 연산 열을 그 메모리에 둔 채 DOM 이 읽는다(build)
    const doc = build(new WebAssembly.Instance(compiled!).exports as unknown as Engine, "", undefined, bytes)
    return doc?.documentElement ? doc as unknown as Document : null
  }
}

/** @xmldom _xmlEncoder 와 같은 이스케이프 */
const encode = (c: string) => c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === "&" ? "&amp;" : c === "\"" ? "&quot;" : `&#${c.charCodeAt(0)};`

/** @xmldom serializeToString 을 따른다 — 그 직렬화 안에서 선언되지 않은 네임스페이스는 요소에 선언을 보탠다(조상 선언은 보지 않는다).
 *  반복문으로 — 깊은 중첩에서도 호출 스택이 넘치지 않는다 */
function serialize(root: XNode, buf: string[], visible: Map<string, string>): void {
  // 요소의 실제 네임스페이스 — 내려가며 선언을 이어 받는다(요소마다 조상을 거슬러 찾으면 깊이의 제곱)
  const top = new Map<string, string>()
  for (let n = root.parentNode; n && n.nodeType === 1; n = n.parentNode) {
    const a = (n as XElement)._a
    for (let i = 0; i < a.length; i += 2) {
      const pf = a[i] === "xmlns" ? "" : a[i]!.startsWith("xmlns:") ? a[i]!.slice(6) : null
      if (pf !== null && !top.has(pf)) top.set(pf, a[i + 1]!)
    }
  }
  // 할 일: 노드 열기(보이는 선언·실제 네임스페이스와 함께) 또는 닫는 태그
  type Task = { node: XNode; scope: Map<string, string>; ns: Map<string, string> }
  const todo: Array<Task | string> = [{ node: root, scope: visible, ns: top }]
  while (todo.length) {
    const task = todo.pop()!
    if (typeof task === "string") { buf.push(task); continue }
    const { node, scope: outer, ns: outerNs } = task
    switch (node.nodeType) {
      case 9: for (let i = node.childNodes.length - 1; i >= 0; i--) todo.push({ node: node.childNodes[i]!, scope: outer, ns: outerNs }); continue
      case 3: buf.push((node as XText).data.replace(/[<&>]/g, encode)); continue
      case 4: buf.push("<![CDATA[", (node as XCData).data, "]]>"); continue
      case 8: buf.push("<!--", (node as XComment).data, "-->"); continue
      case 7: { const pi = node as XPI; buf.push("<?", pi.target, pi.data ? " " + pi.data : "", "?>"); continue }
    }
    const el = node as XElement
    // 선언이 있는 요소만 지도를 새로 만든다 — 지도는 자식들이 함께 쓴다
    let scope = outer, ns = outerNs
    const a = el._a
    for (let i = 0; i < a.length; i += 2) {
      const pf = a[i] === "xmlns" ? "" : a[i]!.startsWith("xmlns:") ? a[i]!.slice(6) : null
      if (pf === null) continue
      if (scope === outer) { scope = new Map(outer); ns = new Map(outerNs) }
      scope.set(pf, a[i + 1]!); ns.set(pf, a[i + 1]!)
    }
    const resolve = (pf: string | null): string | null => pf === "xml" ? XML_NS : pf === "xmlns" ? XMLNS_NS : ns.get(pf ?? "") || null
    const need = (pf: string, uri: string | null) => {
      if (!uri || pf === "xml" || pf === "xmlns" || scope.get(pf) === uri) return
      buf.push(pf ? ` xmlns:${pf}="` : ` xmlns="`, uri.replace(/[<>&"\t\n\r]/g, encode), "\"")
      if (scope === outer) scope = new Map(outer)
      scope.set(pf, uri)
    }
    buf.push("<", el.tagName)
    // 접두사 붙은 속성의 선언은 그 속성 바로 앞, 요소 자신의 선언은 속성 뒤 (@xmldom 순서)
    for (let i = 0; i < a.length; i += 2) {
      const k = a[i]!, c = k.indexOf(":"), pf = c < 0 ? null : k.slice(0, c)
      if (pf && pf !== "xmlns") need(pf, resolve(pf))
      buf.push(" ", k, "=\"", a[i + 1]!.replace(/[<>&"\t\n\r]/g, encode), "\"")
    }
    need(el.prefix ?? "", resolve(el.prefix))
    if (!el.childNodes.length) { buf.push("/>"); continue }
    buf.push(">")
    todo.push(`</${el.tagName}>`)
    for (let i = el.childNodes.length - 1; i >= 0; i--) todo.push({ node: el.childNodes[i]!, scope, ns })
  }
}
