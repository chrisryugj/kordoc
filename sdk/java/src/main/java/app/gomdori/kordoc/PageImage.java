package app.gomdori.kordoc;

/**
 * PDF·이미지에서 내보낸 쪽 그림({@link ParseResult#pageImages()}). 내장 OCR의 {@link OcrPageLines}와 같은 좌표를 쓴다.
 *
 * @param width 래스터 폭 (px)
 * @param height 래스터 높이 (px)
 * @param image 파일 이름·MIME·바이트 ({@link Image#read()})
 */
public record PageImage(int pageNumber, int width, int height, Image image) {}
