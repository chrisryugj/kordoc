# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [4.26.0] - 2026-12-20

### Changed

- PDF 글층 엔진 hayro 를 upstream main 078e44a6(0.10.0 뒤)으로 올렸다. kordoc 이 따로 고쳐 쓰는 hayro-syntax 패치 다섯 묶음은 upstream 에 아직 없어 새 판 위에 다시 적용했다. 내용 스트림 사이 짝 없는 `)` `]` `}`, `stream` 뒤 공백, 사전이 아닌 /Annots 항목에서 멈추지 않고 끝까지 읽는다. 한컴 PDF 가 `/URI (…))` 처럼 괄호를 하나 더 써서 못 읽던 링크를 이제 읽는다(코퍼스 PDF 1,911건 중 6건 변화, 나머지 출력 동일, PDF 게이트 값 동일)

### Fixed

- HWP 변경 추적 문서는 ViewText 줄 캐시로 쪽을 계산한다(issue5169 1 → 6쪽, 156757920 1 → 12쪽, 시장구조조사 1 → 315쪽, 항공교통관제사 보고서 5 → 204쪽, 모두 한컴 PDF 와 같음)
- HWP 5.0.2.5 미만 문단 번호의 시작 번호는 1수준에만 쓴다(HWPX 변환본도 같음). HWP → HWPX 변환에서 PrintInfo 의 머리말·꼬리말 자동 인쇄·재단선·철끈 구멍 값을 옮긴다
- HWP3 괘선 0x3032 는 ┈, 0x305E 는 ━ 로 낸다(표시값이 확인된 두 코드만, 채점 정규화는 그대로)
- HWP·HWPX 쪽 계산: 칸 그림이 캐시 높이 밖으로 나가는 표, 앞 표 바닥에 붙은 앵커의 뒤 표, 칸 폭을 다 쓰는 중첩 표, 본문 바닥 아래에서 시작하는 표, 여러 행 병합 칸이 높이를 정한 행의 가름, 쪽 넘김 꼬리 줄 간격, 본문 높이를 넘는 합성 캐시, 구역 끝 그림, 앞 개체 줄과 겹쳐 저장된 빈 문단을 바로잡았다. rhwp 새 표본 279쌍의 한컴 PDF 쪽 수 일치가 기본 parse 223 → 239, `reflowPages` 246 → 259, 렌더 250 → 255 로 늘었다
- 남은 쪽 약점: issue5782 parse 11 → 12쪽(같은 문서의 한컴 2022 PDF 12쪽), 교육과정 지도 렌더 416 → 415쪽·parse 414 → 415쪽(PDF 415), 86712 HWP 66 → 65쪽·HWPX 65 → 64쪽, 80168 HWPX 155 → 156쪽(PDF 156), 56345 렌더 20 → 21쪽(PDF 21), 18295985 "1. 위반행위가 둘 이상인 경우" 14 → 15쪽(PDF 15)
- xmlVersion 1.3 미만 HWPX(HWP 에서 바꾼 사본)는 hp:case 여백 값을 옛 표기로 읽고 저장 줄을 다시 짠다. KoPub 대체 글꼴은 저장 줄 없이 다시 짜는 KoPub 문단이 있을 때만 쓴다(넓게 걸면 한컴 PDF 짝 15문서 중 11개는 줄 시작이 가까워지지만 KoPub 이 실린 PDF 2개가 어긋나, 인쇄 PC 에 따라 갈리는 것은 문서만으로 가를 수 없다)
- 문서 끝 빈 구역(글·개체·바탕쪽 없음)은 렌더처럼 쪽 수에 넣지 않는다
- 여러 행 칸이 저장 크기(sz)를 넘을 때의 흐름 행 높이 상한은 옛 HWP 형식(5.1 미만) 저장본에만 건다(5.1·HWPX 는 한컴이 끝 행을 키운다, PDF 3건 확인)
- 결과: 4.25.106 대비 쪽 정보가 바뀐 문서를 모두 한컴 PDF 와 대조해 좋아짐 80·같음 64·나빠짐 0(섞임 5: 쪽 수는 PDF 에 맞았으나 블록 1개 어긋남 3, parse 는 가까워졌으나 reflow 가 1쪽 멀어짐 2). Markdown·blocks 글 변화는 괘선 두 코드뿐이다

### Bench

- `bench/score.mjs --only=hwp` 가 HWP5 쌍 짝을 고를 때 전체 실행과 같이 암호 HWPX·OLE2 HWPX 를 뺀다. 전체 실행의 채점·정답·제외 모수는 그대로다(부분 실행만 156776047 을 배포용 암호 HWPX 와 짝지어 FAIL 이던 것)
- 개발 의존성 @rhwp/core 잠금 0.9.2

## Older releases

- [4.25.51-4.25.106](CHANGELOG-4.25.51-4.25.106.md)
- [4.25.0-4.25.50](CHANGELOG-4.25.0-4.25.50.md)
- [4.24.0-4.24.83](CHANGELOG-4.24.0-4.24.83.md)
- [4.21.0-4.23.1](CHANGELOG-4.21.0-4.23.1.md)
- [4.15.0-4.20.0](CHANGELOG-4.15.0-4.20.0.md)
- [4.3.1-4.14.4](CHANGELOG-4.3.1-4.14.4.md)
- [4.0.0-4.3.0](CHANGELOG-4.0.0-4.3.0.md)
- [3.6.0-3.18.1](CHANGELOG-3.6.0-3.18.1.md)
- [0.1.0-3.5.4](CHANGELOG-0.1.0-3.5.4.md)
