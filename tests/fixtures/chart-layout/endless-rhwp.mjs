// 시험용 가짜 rhwp: 쪽 수를 세다 끝나지 않는 조판 (chart-layout-worker.test.ts)
export default async function init() {
  return {}
}

export class HwpDocument {
  static openWithPassword() {
    return new HwpDocument()
  }

  pageCount() {
    for (;;) { /* 끝나지 않는 조판 */ }
  }

  free() {}
}
