export const AD_BLOCK_STORAGE_KEY = 'scramjet_ultra_ad_block_enabled_v1';

const KNOWN_AD_HOSTS = [
  'doubleclick.net',
  'googleadservices.com',
  'googlesyndication.com',
  'adservice.google.com',
  'highperformanceformat.com',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'propellerads.com',
  'popads.net',
  'exoclick.com',
  'exosrv.com',
];

const MEDIA_DESTINATIONS = new Set(['audio', 'video', 'track']);
const MEDIA_FILE_EXTENSION = /\.(?:aac|m3u8|m4a|m4s|m4v|mp3|mp4|mpd|ogg|ogv|ts|webm)$/i;

export function loadAdBlockEnabled(): boolean {
  try {
    return localStorage.getItem(AD_BLOCK_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAdBlockEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AD_BLOCK_STORAGE_KEY, String(enabled));
  } catch {
    // Keep the setting usable for this session if storage is unavailable.
  }
}

export function shouldBlockAdRequest(rawUrl: string, destination = ''): boolean {
  if (MEDIA_DESTINATIONS.has(destination.toLowerCase())) return false;

  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (MEDIA_FILE_EXTENSION.test(url.pathname)) return false;

    const host = url.hostname.toLowerCase();
    return KNOWN_AD_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}
