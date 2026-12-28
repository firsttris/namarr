/**
 * How a browser hands a video to an external player.
 * Android: an intent URL (Android's `Intent.parseUri`); the players read `title`.
 * iOS: VLC's `vlc-x-callback://x-callback-url/stream?url=` (VLC for iOS, URLHandler.swift).
 * Desktop: a playlist file that VLC and mpv open.
 */
export type Device = "android" | "ios" | "desktop";

/** iPadOS says it is a Mac; a Mac has no touch screen. */
export function deviceOf(nav: { userAgent: string; platform: string; maxTouchPoints: number }): Device {
  if (/Android/i.test(nav.userAgent)) return "android";
  if (/iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1)) return "ios";
  return "desktop";
}

export const VLC_ANDROID = "org.videolan.vlc";
export const VLC_STORE = `https://play.google.com/store/apps/details?id=${VLC_ANDROID}`;

/** Without `app`, Android offers every player that takes a video over HTTP. */
export function androidIntent(url: string, title: string, app?: string): string {
  const scheme = url.slice(0, url.indexOf(":"));
  return [
    `intent://${url.slice(scheme.length + 3)}#Intent`,
    `scheme=${scheme}`,
    "action=android.intent.action.VIEW",
    "type=video/*",
    ...(app ? [`package=${app}`] : []),
    `S.title=${encodeURIComponent(title)}`,
    // Where the browser goes when no app takes it
    `S.browser_fallback_url=${encodeURIComponent(VLC_STORE)}`,
    "end",
  ].join(";");
}

export const vlcIos = (url: string) => `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`;

export function playlist(url: string, title: string, duration: number | undefined): string {
  const seconds = duration && duration > 0 ? Math.round(duration) : -1;
  return `#EXTM3U\n#EXTINF:${seconds},${title.replace(/[\r\n]+/g, " ")}\n${url}\n`;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The address the browser uses now. Only one that means "this computer" gives way to the public address of
 * the settings: a copied link is for another device too.
 */
export function linkFor(path: string, origin: string, publicUrl: string | undefined): string {
  if (publicUrl && LOOPBACK.has(new URL(origin).hostname) && URL.canParse(publicUrl)) {
    return new URL(path.slice(1), publicUrl.replace(/\/*$/, "/")).href;
  }
  return new URL(path, origin).href;
}
