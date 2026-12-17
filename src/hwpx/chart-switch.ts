import { elementChildren, localName } from "../shared/xml.js"

const CHART_NAMESPACE = "http://www.hancom.co.kr/hwpml/2016/ooxmlchart"
const SUPPORTED_NAMESPACES = new Set([
  CHART_NAMESPACE,
  ...["paragraph", "core", "head", "section"].map(name => `http://www.hancom.co.kr/hwpml/2011/${name}`),
])

function requiredNamespace(node: Element): string | undefined {
  return Array.from(node.attributes).find(attr => attr.localName === "required-namespace")?.value.trim()
}

function hasControl(node: Element, name: string): boolean {
  return Array.from(node.getElementsByTagName("*")).some(child => localName(child) === name)
}

export function hwpxSwitchBranch(node: Element): Element | undefined {
  const children = elementChildren(node)
  const cases = children.filter(child => localName(child) === "case")
  const fallback = children.find(child => localName(child) === "default")
  if (!cases.some(child => requiredNamespace(child) === CHART_NAMESPACE) && !hasControl(node, "chart") && !hasControl(node, "ole")) {
    return cases[0] ?? fallback
  }
  const selected = cases.find(child => {
    const required = requiredNamespace(child)
    return !required || SUPPORTED_NAMESPACES.has(required)
  })
  return selected && (!fallback || selected.textContent?.trim() || elementChildren(selected).length > 0) ? selected : fallback
}
