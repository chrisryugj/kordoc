package app.gomdori.kordoc;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonFactoryBuilder;
import com.fasterxml.jackson.core.StreamReadConstraints;
import com.fasterxml.jackson.databind.ObjectMapper;

/** 공용 Jackson ObjectMapper — 결과 JSON 은 트리(JsonNode)로 받아 알 수 없는 필드도 보존한다 */
final class Json {
    /**
     * 응답 안 문자열 하나의 상한. Jackson 기본(2천만 자)이면 그보다 긴 markdown·base64 그림이 든 정상 응답을 "JSON 아님"으로 보고
     * 워커를 죽였다. 응답 한 줄은 이미 {@code KordocConfig.Builder.maxResponseBytes}(기본 256MiB) 로 막히고 그 안의 문자열은 줄보다
     * 길 수 없으므로 문자열 자체에는 int 최대를 둔다(maxResponseBytes 를 기본보다 크게 줘도 같은 일이 없게)
     */
    static final int MAX_STRING_LENGTH = Integer.MAX_VALUE;

    static final ObjectMapper MAPPER = new ObjectMapper(newFactory());

    private Json() {}

    private static JsonFactory newFactory() {
        return new JsonFactoryBuilder()
                .streamReadConstraints(StreamReadConstraints.builder().maxStringLength(MAX_STRING_LENGTH).build())
                .build();
    }
}
