/**
 * 폴링 사이의 재생 위치를 이어 주는 시계입니다.
 *
 * 스포티파이의 재생 위치는 3초에 한 번만 확인할 수 있으므로, 그 사이에는 마지막으로
 * 확인한 위치에 흐른 시간을 더해 화면을 움직입니다. 이 시계는 새 측정값이 들어올
 * 때마다 화면의 위치가 실제 재생 위치로 **수렴하도록** 맞추는 일을 맡습니다.
 *
 * 예전에는 화면이 조금 앞서 있으면 그 위치를 그대로 두었습니다. 위치를 뒤로 옮기면
 * 가사 줄이 앞뒤로 튀기 때문이었는데, 그 대신 한번 앞서 나간 위치가 곡이 끝날 때까지
 * 돌아오지 못했습니다. 다른 앱을 보는 사이에 재생이 잠깐 끊기거나, 돌아온 직후의
 * 느린 응답을 과하게 보정하면 가사가 계속 먼저 넘어갔습니다. 이제는 앞선 만큼을
 * 느리게 흘려보내 따라잡으므로, 위치가 뒤로 가지 않으면서도 몇 초 안에 다시 맞습니다.
 */

/** 화면의 위치가 측정 범위에서 이만큼 벗어난 것까지는 측정 오차로 보고 그대로 둡니다. */
const SYNC_TOLERANCE_MS = 100;

/**
 * 응답이 돌아오는 동안 흐른 시간을 보정하는 양의 상한입니다.
 *
 * 요청이 오래 걸렸다면 대부분은 연결을 새로 맺는 데 쓴 시간이고, 스포티파이가 위치를
 * 잰 뒤 응답이 돌아오는 구간은 짧습니다. 왕복 시간의 절반을 그대로 더하면 화면을
 * 다시 켠 직후처럼 요청이 느릴 때 위치를 실제보다 앞으로 잡게 됩니다.
 */
const MAX_LATENCY_COMPENSATION_MS = 250;

/** 화면이 이보다 많이 앞서 있으면 사용자가 되감은 것으로 보고 위치를 바로 옮깁니다. */
const REWIND_THRESHOLD_MS = 1500;

/** 화면이 조금 앞서 있을 때는 뒤로 옮기지 않고, 이 배속으로 느리게 흘려 따라잡게 합니다. */
const CATCH_UP_RATE = 0.5;

export interface PlaybackClock {
  trackKey: string;
  isPlaying: boolean;
  /** 기준 위치(ms)입니다. 재생 중이면 여기에 `at` 이후로 흐른 시간을 더합니다. */
  progressMs: number;
  /** 기준 위치를 정한 시각 */
  at: number;
  /**
   * 화면이 실제 위치보다 조금 앞서 있어 따라잡는 중일 때의 출발점입니다.
   * 화면은 이 위치에서 느리게 흐르다가, 기준 위치가 따라오면 다시 함께 흐릅니다.
   */
  catchUpFrom: { progressMs: number; at: number } | null;
}

/** 재생 상태를 한 번 조회한 결과 */
export interface PlaybackSample {
  trackKey: string;
  isPlaying: boolean;
  /** 스포티파이가 알려 준 재생 위치(ms) */
  progressMs: number;
  /** 요청을 보낸 시각과 응답을 받은 시각 */
  requestedAt: number;
  receivedAt: number;
}

/** 지금 화면에 보여 줄 재생 위치(ms)를 구합니다. */
export function readClock(clock: PlaybackClock, now: number): number {
  if (!clock.isPlaying) return clock.progressMs;

  const expected = clock.progressMs + (now - clock.at);
  if (!clock.catchUpFrom) return expected;

  const slowed =
    clock.catchUpFrom.progressMs + (now - clock.catchUpFrom.at) * CATCH_UP_RATE;
  return Math.max(expected, slowed);
}

/**
 * 새 측정값에 맞추어 시계를 고칩니다.
 *
 * 스포티파이는 요청을 받은 시각과 응답을 보낸 시각 사이의 어느 순간에 위치를 잽니다.
 * 따라서 응답을 받은 지금의 실제 위치는 "알려 준 위치"와 "알려 준 위치 + 왕복 시간"
 * 사이에 있습니다. 화면의 위치가 이 범위 안에 있으면 어긋났다는 근거가 없으므로
 * 건드리지 않습니다. 이렇게 하면 느린 응답 하나가 멀쩡한 위치를 흔들지 못하고,
 * 빠른 응답일수록 범위가 좁아져 위치를 정확하게 잡아 줍니다.
 */
export function syncClock(
  previous: PlaybackClock | null,
  sample: PlaybackSample
): PlaybackClock {
  const now = sample.receivedAt;

  // 멈춰 있을 때는 위치가 흐르지 않으므로 알려 준 값을 그대로 씁니다.
  if (!sample.isPlaying) {
    return {
      trackKey: sample.trackKey,
      isPlaying: false,
      progressMs: sample.progressMs,
      at: now,
      catchUpFrom: null,
    };
  }

  const roundTripMs = Math.max(0, sample.receivedAt - sample.requestedAt);
  const measured: PlaybackClock = {
    trackKey: sample.trackKey,
    isPlaying: true,
    progressMs:
      sample.progressMs + Math.min(roundTripMs / 2, MAX_LATENCY_COMPENSATION_MS),
    at: now,
    catchUpFrom: null,
  };

  // 이어 갈 위치가 없으면(곡이 바뀌었거나 방금 재생을 시작함) 측정값에서 출발합니다.
  if (!previous || !previous.isPlaying || previous.trackKey !== sample.trackKey) {
    return measured;
  }

  const shown = readClock(previous, now);
  const earliest = sample.progressMs - SYNC_TOLERANCE_MS;
  const latest = sample.progressMs + roundTripMs + SYNC_TOLERANCE_MS;

  // 측정 범위 안이면 지금 위치를 그대로 이어 갑니다.
  if (shown >= earliest && shown <= latest) return previous;

  // 화면이 뒤처졌다면 앞으로 옮깁니다. 앞으로 가는 것은 가사 줄을 되돌리지 않습니다.
  if (shown < earliest) return measured;

  // 화면이 많이 앞서 있다면 사용자가 되감은 것이므로 바로 따라갑니다.
  if (shown - measured.progressMs > REWIND_THRESHOLD_MS) return measured;

  // 조금 앞서 있다면 뒤로 옮기지 않고 느리게 흘려서 따라잡습니다.
  return { ...measured, catchUpFrom: { progressMs: shown, at: now } };
}
