import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { usePlayerStore } from "@/store/usePlayerStore";
import { useSessionRefresh } from "@/hooks/useSessionRefresh";
import { getCurrentlyPlaying, type SpotifyCurrentlyPlaying } from "@/lib/spotify";
import { readClock, syncClock, type PlaybackClock } from "@/lib/playback-clock";
import { externalTrackKey, normalizeForMatch } from "@/lib/utils";

/** 재생 상태 조회 주기 */
const POLL_INTERVAL_MS = 3000;
/** 진행 위치를 부드럽게 이어 주는 로컬 타이머 주기 */
const PROGRESS_TICK_MS = 100;
/**
 * 화면으로 돌아왔다는 신호는 여러 이벤트로 겹쳐 들어옵니다. 그 가운데 하나에만
 * 반응하도록, 방금 돌아온 것으로 처리했다면 나머지 신호는 넘깁니다.
 */
const RESUME_POLL_GAP_MS = 1000;
/**
 * 응답이 이보다 늦게 도착했다면 버립니다. 요청을 보낸 뒤 화면이 백그라운드로 내려가
 * 멈춰 있다가, 돌아온 다음에야 처리된 예전 응답입니다.
 */
const MAX_RESPONSE_AGE_MS = 10 * 1000;
/**
 * 재생 상태를 이만큼 확인하지 못하면 재생 중 표시를 내립니다. 조회가 한두 번 실패한
 * 것만으로 화면이 멈춘 것처럼 바뀌지 않도록 여유를 둡니다.
 */
const PLAYBACK_STALE_MS = 15 * 1000;

/**
 * 지금 재생 중인 곡이, 사용자가 직접 열어 둔(고정한) 곡과 같은 곡인지 판단합니다.
 *
 * 검색 결과에서 곡을 눌러 들어온 페이지는 그 곡의 가사를 보여 주어야 하므로,
 * 페이지를 연 직후에 남아 있던 예전 재생 상태로 화면을 덮어쓰지 않아야 합니다.
 */
function isSamePinnedTrack(
  playingKey: string,
  playingTitle: string,
  playingArtists: string[],
  pinnedKey: string,
  pinnedTitle: string,
  pinnedArtist: string
): boolean {
  if (pinnedKey === playingKey) return true;

  // 트랙 ID 없이 열린 페이지(직접 접속, 검색 엔진 유입)는 제목과 아티스트로 비교합니다.
  if (!pinnedTitle || normalizeForMatch(playingTitle) !== normalizeForMatch(pinnedTitle)) {
    return false;
  }

  const normalizedPinnedArtist = normalizeForMatch(pinnedArtist);
  if (!normalizedPinnedArtist) return false;

  return playingArtists.some((name) => {
    const normalized = normalizeForMatch(name);
    return (
      normalized.length > 0 &&
      (normalized === normalizedPinnedArtist ||
        normalizedPinnedArtist.includes(normalized))
    );
  });
}

export function useSpotifyPoller() {
  const { data: session } = useSession();
  const { setPlayback, updateProgress } = usePlayerStore();
  const refreshSession = useSessionRefresh();

  // 세션 객체는 갱신될 때마다 새로 만들어집니다. 토큰이 그대로라면 폴링을 다시
  // 시작할 이유가 없으므로 토큰 값만 따로 꺼내 의존성으로 씁니다.
  const accessToken = session?.accessToken ?? null;

  /**
   * 폴링 사이의 진행 위치를 이어 주는 시계입니다.
   *
   * 스토어 값에 흐른 시간을 더해 나가는 대신, 마지막으로 확인한 기준 위치에서 매번
   * 다시 계산합니다. 타이머가 느려지거나 멈췄다가 돌아와도 위치가 뒤처지지 않고,
   * 실수로 타이머가 두 번 돌아도 같은 값이 나옵니다.
   */
  const clockRef = useRef<PlaybackClock | null>(null);

  /**
   * 고정된 곡을 기다리는 동안 마지막으로 관찰한 재생 곡.
   * 페이지를 연 직후 한 번 관찰되는 '다른 곡'은 예전 재생 상태로 보고 무시하지만,
   * 그 뒤에 재생 곡이 바뀌면 사용자가 스포티파이에서 곡을 넘긴 것이므로 따라갑니다.
   */
  const holdRef = useRef<{ pinnedTrackId: string; lastSeenKey: string | null } | null>(
    null
  );

  // 1. 재생 상태를 주기적으로 조회합니다.
  useEffect(() => {
    if (!accessToken) return;

    let disposed = false;
    /** 요청마다 붙이는 번호. 늦게 도착한 예전 응답이 새 응답을 덮어쓰지 않게 합니다. */
    let requestSeq = 0;
    let appliedSeq = 0;
    let lastResumePollAt = 0;
    /** 재생 상태를 마지막으로 확인한 시각. 화면으로 돌아오면 그때부터 다시 셉니다. */
    let lastConfirmedAt = Date.now();

    /** 재생 중인 곡이 없습니다. */
    const applyIdle = () => {
      clockRef.current = null;

      const current = usePlayerStore.getState();
      // 사용자가 선택해 둔 곡이 있으면 그 곡 정보를 그대로 유지합니다.
      if (current.pinnedTrackId) return;
      // Only clear if we were previously using Spotify or no provider
      if (current.provider === "spotify" || current.provider === "none") {
        setPlayback({ isPlaying: false, provider: "spotify" });
      }
    };

    const applyPlayback = (
      data: SpotifyCurrentlyPlaying,
      requestedAt: number,
      receivedAt: number
    ) => {
      const item = data.item;
      if (!item) {
        applyIdle();
        return;
      }

      const current = usePlayerStore.getState();
      const playingKey = externalTrackKey("spotify", item.id);
      const playingArtists = item.artists.map((artist) => artist.name);

      if (current.pinnedTrackId) {
        if (holdRef.current?.pinnedTrackId !== current.pinnedTrackId) {
          holdRef.current = { pinnedTrackId: current.pinnedTrackId, lastSeenKey: null };
        }

        const pinnedTrackStarted = isSamePinnedTrack(
          playingKey,
          item.name,
          playingArtists,
          current.pinnedTrackId,
          current.title,
          current.artist
        );

        // 페이지를 연 뒤 재생 곡이 바뀌었다면, 사용자가 직접 곡을 넘긴 것입니다.
        const trackChangedSinceHold =
          holdRef.current.lastSeenKey !== null &&
          holdRef.current.lastSeenKey !== playingKey;

        // 재생을 따라가던 화면이 새로고침되어 생긴 임시 고정은 기다리지 않고 풉니다.
        const shouldRelease =
          pinnedTrackStarted || trackChangedSinceHold || current.pinIsProvisional;

        if (!shouldRelease) {
          // 아직은 페이지를 열기 전부터 재생 중이던 곡입니다. 화면을 덮어쓰지 않습니다.
          holdRef.current.lastSeenKey = playingKey;
          // 고정이 풀리면 그때의 측정값에서 새로 출발하도록 시계를 비워 둡니다.
          clockRef.current = null;
          return;
        }

        // 고정한 곡이 재생되기 시작했거나 사용자가 곡을 바꿨습니다.
        // 이제부터는 실제 재생 상태를 그대로 따라갑니다.
        holdRef.current = null;
        usePlayerStore.setState({ pinnedTrackId: null, pinIsProvisional: false });
      }

      // 화면의 위치가 실제 재생 위치로 수렴하도록 시계를 맞춥니다.
      // 맞추는 규칙은 playback-clock.ts에 있습니다.
      const clock = syncClock(clockRef.current, {
        trackKey: playingKey,
        isPlaying: data.is_playing,
        progressMs: data.progress_ms ?? 0,
        requestedAt,
        receivedAt,
      });
      clockRef.current = clock;

      const shownMs = readClock(clock, receivedAt);
      const progressMs = item.duration_ms > 0 ? Math.min(shownMs, item.duration_ms) : shownMs;

      setPlayback({
        isPlaying: data.is_playing,
        trackId: playingKey,
        title: item.name,
        artist: playingArtists.join(", "),
        albumArt: item.album.images[0]?.url,
        duration: item.duration_ms / 1000, // Convert to seconds for store consistency
        progressMs,
        progress: progressMs / 1000,
        provider: "spotify",
        isPlayerVisible: true, // Always show player when data is available
      });
    };

    /**
     * 조회에 실패한 채로 시간이 꽤 흘렀다면, 재생 중이라는 표시를 내립니다.
     * 다시 확인되는 대로 시계가 가리키는 위치에서 이어집니다.
     */
    const markUnconfirmed = () => {
      if (Date.now() - lastConfirmedAt < PLAYBACK_STALE_MS) return;

      const current = usePlayerStore.getState();
      if (current.pinnedTrackId || current.provider !== "spotify" || !current.isPlaying) {
        return;
      }
      setPlayback({ isPlaying: false });
    };

    const poll = async () => {
      const seq = ++requestSeq;
      const requestedAt = Date.now();

      const result = await getCurrentlyPlaying(accessToken);
      if (disposed) return;

      const receivedAt = Date.now();
      // 화면이 멈춰 있던 동안 묵은 응답이거나, 더 나중에 보낸 요청의 응답을 이미
      // 반영했다면 버립니다. 예전 상태로 화면을 되돌리면 안 됩니다.
      if (receivedAt - requestedAt > MAX_RESPONSE_AGE_MS || seq < appliedSeq) return;

      if (result.kind === "failed") {
        markUnconfirmed();
        return;
      }

      if (result.kind === "unauthorized") {
        // 토큰이 만료되었습니다. 세션을 갱신하면 새 토큰으로 폴링이 다시 시작됩니다.
        refreshSession();
        markUnconfirmed();
        return;
      }

      appliedSeq = seq;
      lastConfirmedAt = receivedAt;

      if (result.kind === "idle") {
        applyIdle();
      } else {
        applyPlayback(result.data, requestedAt, receivedAt);
      }
    };

    // 타이머는 멈추지 않고 계속 돌리되, 화면이 가려져 있는 동안에는 조회만 건너뜁니다.
    //
    // 예전에는 화면이 가려질 때 타이머를 끄고 다시 보일 때 켰는데, 휴대폰에서는 다시
    // 보인다는 이벤트가 오지 않는 경우가 있어 그대로 폴링이 멈춰 버렸습니다. 이제는
    // 그 이벤트를 놓쳐도 다음 주기에 스스로 조회를 재개합니다.
    const pollIfVisible = () => {
      if (!document.hidden) void poll();
    };

    // 화면으로 돌아오면 다음 주기를 기다리지 않고 바로 조회합니다.
    const pollOnResume = () => {
      if (document.hidden) return;

      const now = Date.now();
      if (now - lastResumePollAt < RESUME_POLL_GAP_MS) return;
      lastResumePollAt = now;

      // 돌아온 직후의 조회 실패를 오래 끊긴 것으로 오해하지 않게 합니다.
      lastConfirmedAt = now;
      void poll();
    };

    void poll(); // Initial fetch
    const pollTimer = setInterval(pollIfVisible, POLL_INTERVAL_MS);

    // 브라우저와 상황에 따라 돌아왔음을 알려 주는 이벤트가 다르므로 모두 듣습니다.
    document.addEventListener("visibilitychange", pollOnResume);
    window.addEventListener("pageshow", pollOnResume);
    window.addEventListener("focus", pollOnResume);
    window.addEventListener("online", pollOnResume);

    return () => {
      disposed = true;
      clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", pollOnResume);
      window.removeEventListener("pageshow", pollOnResume);
      window.removeEventListener("focus", pollOnResume);
      window.removeEventListener("online", pollOnResume);
    };
  }, [accessToken, setPlayback, refreshSession]);

  // 2. 폴링 사이의 진행 위치를 로컬에서 이어 줍니다.
  useEffect(() => {
    const progressTimer = setInterval(() => {
      const clock = clockRef.current;
      if (!clock || !clock.isPlaying) return;

      const current = usePlayerStore.getState();
      if (!current.isPlaying || current.provider !== "spotify") return;
      // 곡이 바뀌었는데 아직 새 기준점을 받지 못했다면 계산하지 않습니다.
      if (current.trackId !== clock.trackKey) return;

      // 화면이 오래 가려져 있다가 돌아오면 흐른 시간이 곡 길이를 넘을 수 있습니다.
      // 새 재생 상태를 받기 전까지 곡의 끝을 넘어가지 않게 합니다.
      const progressMs = readClock(clock, Date.now());
      const durationMs = current.duration * 1000;
      updateProgress(durationMs > 0 ? Math.min(progressMs, durationMs) : progressMs);
    }, PROGRESS_TICK_MS);

    return () => clearInterval(progressTimer);
  }, [updateProgress]);
}
