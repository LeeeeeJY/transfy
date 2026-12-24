/**
 * 가사 화면이 재생을 따라가고 있었다는 사실을 새로고침 너머로 기억합니다.
 *
 * 가사 화면의 주소에는 처음 연 곡이 남아 있습니다. 재생을 따라가며 곡이 여러 번
 * 바뀐 뒤에 화면이 새로고침되면, 주소의 곡이 "사용자가 직접 고른 곡"으로 다시
 * 고정되어 지금 재생 중인 곡과 어긋난 채로 남았습니다. 휴대폰 브라우저는
 * 백그라운드로 내려간 탭을 메모리에서 내렸다가 돌아올 때 다시 불러오므로, 사용자가
 * 새로고침을 누르지 않아도 이런 일이 생깁니다.
 *
 * 탭 단위로 유지되는 sessionStorage에 "이 주소에서 재생을 따라가고 있었다"는 표시를
 * 남겨 두고, 같은 주소가 새로고침으로 다시 열렸을 때만 그 표시를 인정합니다.
 */

const STORAGE_KEY = "transfy_following_url";

const isBrowser = typeof window !== "undefined";

function currentUrl(): string {
  return window.location.pathname + window.location.search;
}

function readStoredUrl(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    // 저장소를 쓸 수 없는 환경(일부 사생활 보호 모드)에서는 기억하지 않습니다.
    return null;
  }
}

/** 이 문서가 처음 열린 주소와, 그때 남아 있던 표시 */
const entryUrl = isBrowser ? currentUrl() : null;
const entryPathname = isBrowser ? window.location.pathname : null;
const followedUrlAtLoad = isBrowser ? readStoredUrl() : null;

/** 문서를 연 뒤 다른 화면으로 이동한 적이 있는지 여부 */
let hasLeftEntryPage = false;

/**
 * 화면이 바뀔 때마다 호출합니다.
 *
 * 처음 열린 화면을 한 번이라도 벗어났다면, 그 뒤에 같은 주소로 돌아오는 것은
 * 새로고침이 아니라 사용자가 그 곡을 다시 고른 것입니다.
 */
export function noteVisitedPath(pathname: string | null): void {
  if (entryPathname !== null && pathname !== null && pathname !== entryPathname) {
    hasLeftEntryPage = true;
  }
}

/** 지금 열린 가사 화면이, 재생을 따라가던 화면이 새로고침된 것인지 판단합니다. */
export function wasFollowingBeforeReload(): boolean {
  if (!isBrowser || hasLeftEntryPage) return false;
  return followedUrlAtLoad !== null && followedUrlAtLoad === entryUrl && currentUrl() === entryUrl;
}

/** 지금 주소의 가사 화면이 재생을 따라가고 있음을 기억합니다. */
export function rememberFollowing(): void {
  if (!isBrowser) return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, currentUrl());
  } catch {
    // 기억하지 못해도 화면은 그대로 동작합니다.
  }
}

/** 사용자가 곡을 직접 골라 열었으므로, 따라가고 있었다는 표시를 지웁니다. */
export function forgetFollowing(): void {
  if (!isBrowser) return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // 지우지 못해도 주소가 달라지면 표시는 인정되지 않습니다.
  }
}
