/**
 * 스포티파이 Web API 헬퍼.
 *
 * 이 서비스는 재생을 제어하지 않고, 지금 무엇을 재생 중인지만 읽어 가사를
 * 맞춰 보여 줍니다. 재생 제어 API는 프리미엄 계정과 활성 기기를 요구하고
 * 모바일 브라우저에서는 신뢰할 수 없어 제거했습니다. 반면 재생 상태 조회는
 * 무료 계정에서도 동작합니다.
 */

/** 재생 중인 곡 정보 가운데 이 서비스가 읽는 항목 */
export interface SpotifyPlaybackItem {
  id: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album: { images: { url: string }[] };
}

export interface SpotifyCurrentlyPlaying {
  is_playing: boolean;
  progress_ms: number | null;
  /** 광고나 팟캐스트가 재생 중이면 곡 정보 없이 null로 옵니다. */
  item: SpotifyPlaybackItem | null;
}

/**
 * 재생 상태 조회 결과.
 *
 * "재생 중인 곡이 없다"와 "이번에는 확인하지 못했다"를 구분합니다. 둘을 같은 것으로
 * 다루면 통신이 한 번 끊겼을 뿐인데 화면이 재생이 멈춘 것처럼 바뀌고, 토큰이
 * 만료되었을 때 갱신할 기회도 놓칩니다.
 */
export type CurrentlyPlayingResult =
  | { kind: "playback"; data: SpotifyCurrentlyPlaying }
  /** 재생 중인 기기가 없습니다 (204). */
  | { kind: "idle" }
  /** 액세스 토큰이 만료되었습니다 (401). 세션을 갱신해야 합니다. */
  | { kind: "unauthorized" }
  /** 통신 오류, 요청 한도 초과, 서버 오류처럼 다음에 다시 시도하면 되는 실패 */
  | { kind: "failed" };

/**
 * 응답을 기다리는 최대 시간.
 * 화면을 다시 켠 직후에는 끊어진 연결에 매달린 요청이 끝나지 않고 남는 일이 있어,
 * 기다리는 시간을 정해 두고 다음 폴링에 맡깁니다.
 */
const REQUEST_TIMEOUT_MS = 8000;

export async function getCurrentlyPlaying(
  accessToken: string
): Promise<CurrentlyPlayingResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch("https://api.spotify.com/v1/me/player/currently-playing", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: controller.signal,
    });

    if (res.status === 204) return { kind: "idle" };

    if (res.status === 401) {
      console.warn("Spotify: 액세스 토큰이 만료되었습니다. 세션을 갱신합니다.");
      return { kind: "unauthorized" };
    }

    if (!res.ok) return { kind: "failed" };

    const data = (await res.json()) as SpotifyCurrentlyPlaying;
    return { kind: "playback", data };
  } catch {
    // 네트워크가 끊겼거나 응답을 기다리다 시간을 넘겼습니다.
    return { kind: "failed" };
  } finally {
    clearTimeout(timeout);
  }
}
