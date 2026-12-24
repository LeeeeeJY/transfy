import { useCallback, useEffect, useRef } from "react";
import { useSession } from "next-auth/react";

/** 세션 갱신을 연달아 요청하지 않도록 두는 최소 간격 */
const REFRESH_MIN_GAP_MS = 5 * 1000;

/**
 * 세션(스포티파이 액세스 토큰)을 안전하게 갱신하는 함수를 돌려주고, 화면이 다시
 * 보일 때마다 한 번씩 갱신합니다.
 *
 * NextAuth에는 창으로 돌아올 때 세션을 다시 읽는 기능(refetchOnWindowFocus)이 있지만,
 * 그 요청이 실패하면 세션을 비워 버립니다. 휴대폰에서 다른 앱을 보다가 돌아온 직후에는
 * 네트워크가 아직 준비되지 않아 첫 요청이 실패하는 일이 흔한데, 그때마다 화면이
 * 로그아웃된 것처럼 바뀌고 새로고침할 때까지 재생 상태 조회가 멈췄습니다.
 *
 * 그래서 그 기능은 끄고(providers.tsx), 실패하면 지금 세션을 그대로 두는
 * `update()`로 직접 갱신합니다. 갱신된 세션에는 서버가 새로 발급받은 토큰이 담깁니다.
 */
export function useSessionRefresh(): () => void {
  const { update } = useSession();

  // update는 세션이 바뀔 때마다 새 함수가 되므로, 항상 최신 함수를 부르도록 담아 둡니다.
  const updateRef = useRef(update);
  useEffect(() => {
    updateRef.current = update;
  }, [update]);

  const lastRefreshAt = useRef(0);

  const refreshSession = useCallback(() => {
    const now = Date.now();
    if (now - lastRefreshAt.current < REFRESH_MIN_GAP_MS) return;
    lastRefreshAt.current = now;

    // 실패하면 다음 기회(다음 복귀나 다음 401)에 다시 시도합니다.
    updateRef.current().catch(() => {});
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshSession();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [refreshSession]);

  return refreshSession;
}
