// 시험용 가짜 rhwp: 문서를 열면 wasm 메모리가 상한을 넘은 것처럼 보인다 (chart-layout-worker.test.ts)
const memory = { buffer: { byteLength: 4 * 1024 * 1024 * 1024 } }

export default async function init() {
  return { memory }
}

export class HwpDocument {
  static openWithPassword() {
    return new HwpDocument()
  }

  pageCount() {
    return 1
  }

  free() {}
}
