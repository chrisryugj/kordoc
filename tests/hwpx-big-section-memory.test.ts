/**
 * 큰 표 문서의 메모리 고침 구조 시험. 입력은 모두 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { DOMParser } from "../src/xml/dom.js"

describe("XML 파서: 요소마다 접두사 선언 목록을 새로 만들지 않는다", () => {
  it("안쪽 요소의 접두사 선언은 그 요소가 닫히면 끝난다", () => {
    const ok = `<a xmlns:x="urn:x"><x:b><c xmlns:y="urn:y"><y:d/></c></x:b><x:e/></a>`
    assert.equal(String(new DOMParser().parseFromString(ok, "text/xml")), ok)
    const errors: string[] = []
    new DOMParser({ onError: (_l, m) => errors.push(m) }).parseFromString(`<a xmlns:x="urn:x"><c xmlns:y="urn:y"><y:d/></c><y:e/></a>`, "text/xml")
    assert.ok(errors.some(m => m.includes("선언 안 된 네임스페이스 접두사")))
  })
})
