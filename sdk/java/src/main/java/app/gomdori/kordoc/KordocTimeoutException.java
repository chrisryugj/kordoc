package app.gomdori.kordoc;

import java.util.OptionalLong;

/**
 * 요청 제한 시간 초과 — 대기 큐 입장부터 결과 수신까지. 실행 중이었다면 담당 워커를 종료했다.
 * {@link #requestId()} 는 그 요청의 id 다. FILES 전송 요청이면 워커가 그림을 쓰다 끝나 assetsDir 아래 {@code kordoc-<id>-*} 폴더가
 * 남았을 수 있다. 호출자 소유라 SDK 는 지우지 않는다.
 */
public class KordocTimeoutException extends KordocException {
    private final Long requestId;

    public KordocTimeoutException(String message) { this(message, null); }

    public KordocTimeoutException(String message, Long requestId) {
        super(message);
        this.requestId = requestId;
    }

    /** 제한 시간을 넘긴 요청의 id */
    public OptionalLong requestId() { return requestId == null ? OptionalLong.empty() : OptionalLong.of(requestId); }
}
