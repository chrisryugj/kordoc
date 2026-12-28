# hayro-font 사본 (kordoc 수정본)

원본: https://github.com/LaurenzV/hayro 커밋 078e44a6092b30badee085d42398eeb3709c14c2 의 `hayro-font` (0.6.0).
라이선스: Apache-2.0 OR MIT (원본 그대로, 전문은 이 폴더의 LICENSE-APACHE·LICENSE-MIT). kordoc 은 Apache-2.0 을 고른다. `assets` 의 글꼴은 `assets/LICENSE_FOXIT`.
`rust/hayro-pdf/Cargo.toml` 의 `[patch]` 가 이 사본을 쓰게 한다.

kordoc 이 고친 파일(파일 첫 줄에 고친 사실을 적었다)과 이유:

| 파일 | 고친 것 |
|------|---------|
| `src/standard_font.rs`, `src/lib.rs` | 내장하지 않은 표준 글꼴에서 `h.smcp` 처럼 접미사가 있는 글리프 이름은 앞부분(`h`)의 폭과 글리프를 쓴다(폭 0 으로 읽혀 글자가 빠지던 것). 상위에 병합된 LaurenzV/hayro#1810(커밋 02643f15)을 이 커밋의 코드에 맞춰 옮겼다 |
| `Cargo.toml` | 작업 공간 설정을 풀어 적었다(의존성 판·기능은 원본과 같다) |

hayro 고정 커밋을 02643f15 나 그 뒤로 올리면 이 사본은 필요 없다. 폴더와 `[patch]` 줄을 지운다.
