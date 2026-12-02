import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Circle,
  Film,
  FolderPlus,
  LoaderCircle,
  MessageCircle,
  Music2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Square,
  UserRound,
  X,
} from 'lucide-react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  getGetMySocialProfileQueryKey,
  getGetProxyStatusQueryKey,
  getHealthCheckQueryKey,
  getListConversationsQueryKey,
  getListGroupConversationsQueryKey,
  useGetMySocialProfile,
  useGetProxyStatus,
  useHealthCheck,
  useListConversations,
  useListGroupConversations,
} from '@workspace/api-client-react';
import type { ProxyStatus } from '@workspace/api-client-react';
import { ClerkProvider, useClerk, useUser } from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { shadcn } from '@clerk/themes';
import { Route, Router as WouterRouter, Switch, useLocation } from 'wouter';
import { ErrorBoundary } from '@/components/error-boundary';
import { EXTENSION_CATALOG, EXTENSIONS_STORAGE_KEY, ExtensionStore, loadInstalledExtensions } from '@/components/extension-store';
import type { ExtensionId } from '@/components/extension-store';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SocialPanel } from '@/components/social-panel';
import { AccountPage } from '@/components/account-page';
import { AccountDataSettings } from '@/components/account-data-settings';
import {
  loadAdBlockEnabled,
  saveAdBlockEnabled,
  shouldBlockAdRequest,
} from '@/lib/ad-blocking';
import { isAuthFlowUrl, isGoogleAuthHost } from '@/lib/proxy-auth';
import { useBookmarkCloudSync } from '@/lib/browser-data-sync';

type BookmarkEntry = {
  id: string;
  type: 'folder' | 'link';
  title: string;
  url?: string;
  children?: BookmarkEntry[];
};
type BookmarkDialogTarget = {
  entryId: string;
  entryType: BookmarkEntry['type'];
  parentId?: string;
  title: string;
};
type FolderDialogState =
  | { mode: 'create' }
  | ({ mode: 'actions' | 'rename' | 'delete' } & BookmarkDialogTarget);
type SearchEngine = { label: string; url: string };
type ToolbarControlVisibility = { extensions: boolean; moreOptions: boolean; diagnostics: boolean; movies: boolean };
type SiteShortcut = {
  name: string;
  domain: string;
  url?: string;
  accentColor?: string;
  faviconUrl?: string;
  faviconFallbackUrl?: string;
};
type TabRecord = { id: string; title: string; url: string; pendingUrl: string; home: boolean; favicon?: string; faviconFallback?: string };
type ProxyFrame = {
  go: (url: string) => Promise<void> | void;
  back: () => void;
  forward: () => void;
  reload: () => void;
};
type ScramjetController = {
  createFrame: (element: HTMLIFrameElement, options: { plugins: unknown[] }) => ProxyFrame;
};
type ProxyDiagnosticInput = {
  tabId: string;
  site: string;
  code: string;
  destination: string;
  message: string;
};
type ProxyDiagnostic = ProxyDiagnosticInput & {
  key: string;
  count: number;
  lastSeen: number;
};
type DiagnosticFrame = {
  hooks: { init: { post: unknown }; error: { request: unknown } };
  fetchHandler: { hooks: { fetch: { preresponse: unknown } } };
};
type RuntimeManagedPlugin = {
  install(frame: unknown): void;
  tap(hook: unknown, callback: (context: unknown, props: unknown) => void, options?: { after?: string[] }): void;
};
type RuntimeEventHandler = RuntimeManagedPlugin & {
  addEventListener(target: EventTarget, eventName: string, listener: (event: MouseEvent) => void): void;
};
type RuntimeUtils = {
  UrlWatcherPlugin: new (callback: (url: string) => void) => unknown;
  CatchEscapedLinksPlugin: new (callback: (url: URL) => URL) => unknown;
  ManagedPlugin: new (name: string, dependencies: string[]) => RuntimeManagedPlugin;
  EventHandlerPlugin: new (options?: { events?: string[] }) => RuntimeEventHandler;
};
declare global {
  interface Window {
    initBootstrap?: () => Promise<ScramjetController>;
    $scramjetUtils?: RuntimeUtils;
    scramjetBootstrapPromise?: Promise<ScramjetController>;
  }
}

function diagnosticHost(value: unknown): string {
  try {
    return new URL(String(value)).hostname.toLowerCase() || 'unknown host';
  } catch {
    return 'unknown host';
  }
}

function resolveProxyNavigationUrl(value: unknown, base: string): string | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  if (String(value).trim().toLowerCase() === 'about:blank') return '';
  try {
    const url = new URL(String(value), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function displayRequestDestination(destination: string): string {
  if (destination === 'document') return 'page';
  if (destination === 'iframe' || destination === 'frame') return 'embedded page';
  if (destination === 'empty') return 'fetch/XHR';
  return destination;
}

function classifyPageFailure(
  value: unknown,
  target?: EventTarget | null,
): { code: string; destination: string; message: string } | null {
  const message = value instanceof Error
    ? value.message
    : typeof value === 'string' ? value : '';
  const normalized = message.toLowerCase();
  if (normalized.includes('attempted to fetch from same origin')) {
    return {
      code: 'Origin safety check',
      destination: 'fetch/XHR',
      message: 'Scramjet stopped a request that crossed its same-origin safety boundary. This protection stays enabled.',
    };
  }
  if (normalized.includes('integrity') || normalized.includes('digest')) {
    return {
      code: 'Resource integrity check',
      destination: 'script/style',
      message: 'The site rejected a proxied script or stylesheet because its integrity check did not match.',
    };
  }

  const element = target as { tagName?: string; integrity?: string } | null | undefined;
  if (element?.integrity && (element.tagName === 'LINK' || element.tagName === 'SCRIPT')) {
    return {
      code: 'Resource integrity check',
      destination: element.tagName === 'LINK' ? 'style' : 'script',
      message: 'The site rejected a proxied resource because its integrity check did not match.',
    };
  }

  return null;
}

function createProxyNewTabPlugin(
  utils: RuntimeUtils,
  getPageUrl: () => string,
  onNewTab: (url: string) => void,
): unknown {
  return new (class extends utils.ManagedPlugin {
    constructor() {
      super('tpgs-in-app-new-tabs', ['event-handler']);
    }

    install(frame: unknown): void {
      super.install(frame);
      const proxyFrame = frame as {
        hooks: { init: { post: unknown } };
        plugins: Array<{ name: string }>;
      };

      this.tap(proxyFrame.hooks.init.post, (context) => {
        const frameWindow = (context as { window: Window }).window;
        const eventHandler = proxyFrame.plugins.find((plugin) => plugin.name === 'event-handler') as RuntimeEventHandler | undefined;
        if (!eventHandler) return;
        const attachedLinks = new WeakSet<HTMLAnchorElement>();
        const specialTargets = new Set(['_self', '_top', '_parent', '_unfencedtop']);

        const attachLink = (anchor: HTMLAnchorElement) => {
          if (attachedLinks.has(anchor)) return;
          attachedLinks.add(anchor);
          const handleActivation = (event: MouseEvent) => {
            if (anchor.hasAttribute('download') || event.altKey) return;
            if (event.type === 'click' && event.button !== 0) return;
            if (event.type === 'auxclick' && event.button !== 1) return;
            const target = anchor.target.trim().toLowerCase();
            const opensNewContext = target === '_blank'
              || (Boolean(target) && !specialTargets.has(target))
              || event.ctrlKey
              || event.metaKey
              || event.shiftKey
              || event.button === 1;
            if (!opensNewContext) return;

            const destination = resolveProxyNavigationUrl(anchor.href, getPageUrl());
            if (destination === null) return;
            // Keep provider sign-in links on Scramjet's native popup/navigation
            // path. OAuth pages may depend on window.opener and a real popup handle.
            if (isAuthFlowUrl(destination, getPageUrl())) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            onNewTab(destination);
          };

          eventHandler.addEventListener(anchor, 'click', handleActivation);
          eventHandler.addEventListener(anchor, 'auxclick', handleActivation);
        };

        const attachTree = (node: Node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          const element = node as Element;
          if (element.tagName.toLowerCase() === 'a') attachLink(element as HTMLAnchorElement);
          element.querySelectorAll('a').forEach((anchor) => attachLink(anchor));
        };

        frameWindow.document.querySelectorAll('a').forEach((anchor) => attachLink(anchor));
        const observer = new MutationObserver((mutations: MutationRecord[]) => {
          mutations.forEach((mutation) => mutation.addedNodes.forEach(attachTree));
        });
        observer.observe(frameWindow.document, { childList: true, subtree: true });

        // Do not replace window.open here. Sign-in SDKs use its returned
        // WindowProxy and window.opener/postMessage to complete OAuth flows.
      }, { after: ['event-handler'] });
    }
  })();
}

function createGoogleSignInLayoutPlugin(
  utils: RuntimeUtils,
  getPageHost: () => string,
): unknown {
  return new (class extends utils.ManagedPlugin {
    constructor() {
      super('tpgs-google-sign-in-layout', []);
    }

    install(frame: unknown): void {
      super.install(frame);
      const layoutFrame = frame as { hooks: { init: { post: unknown } } };

      this.tap(layoutFrame.hooks.init.post, (context) => {
        const pageWindow = (context as { window: Window }).window;
        const pageDocument = pageWindow.document;
        if (!isGoogleAuthHost(getPageHost())) return;

        let fixed = false;
        let observer: MutationObserver | null = null;
        const fixFieldLayout = (): boolean => {
          if (fixed || !isGoogleAuthHost(getPageHost())) return fixed;
          const input = pageDocument.querySelector<HTMLInputElement>(
            '#identifierId, input[name="identifier"], input[autocomplete="username"]',
          );
          const form = input?.closest('form');
          if (!input || !form) return false;

          const inputHeight = input.getBoundingClientRect().height;
          if (inputHeight <= 0) return false;

          fixed = true;
          for (let ancestor = input.parentElement; ancestor && ancestor !== form; ancestor = ancestor.parentElement) {
            // Google currently stretches this field's wrappers to 500px. Reset
            // only oversized ancestors inside the email form, leaving normal
            // fields and all other sites untouched.
            if (ancestor.getBoundingClientRect().height > Math.max(inputHeight * 2, 140)) {
              ancestor.style.setProperty('height', 'auto', 'important');
            }
            if (ancestor.querySelector('a, button, [role="button"]')) break;
          }
          observer?.disconnect();
          return true;
        };

        const mutationObserver = new MutationObserver(() => {
          if (fixFieldLayout()) mutationObserver.disconnect();
        });
        observer = mutationObserver;
        mutationObserver.observe(pageDocument.documentElement, { childList: true, subtree: true });
        pageWindow.requestAnimationFrame(() => { fixFieldLayout(); });
        pageWindow.setTimeout(() => { fixFieldLayout(); }, 300);
        pageWindow.setTimeout(() => { fixFieldLayout(); }, 1000);
      }, { after: ['event-handler'] });
    }
  })();
}

function createProviderFetchCompatibilityPlugin(
  utils: RuntimeUtils,
  getPageHost: () => string,
): unknown {
  return new (class extends utils.ManagedPlugin {
    constructor() {
      super('tpgs-provider-fetch-compatibility', []);
    }

    install(frame: unknown): void {
      super.install(frame);
      const compatibilityFrame = frame as { hooks: { init: { post: unknown } } };

      this.tap(compatibilityFrame.hooks.init.post, (context) => {
        const host = getPageHost();
        const supportedHost = host === 'open.spotify.com'
          || host === 'login.microsoftonline.com'
          || host.endsWith('.microsoftonline.com')
          || host === 'login.live.com'
          || host.endsWith('.live.com');
        if (!supportedHost) return;

        const pageWindow = (context as { window: Window }).window;
        const pageRuntime = pageWindow as Window & typeof globalThis;
        const pageDocument = pageWindow.document;

        type RuntimeUrlClient = {
          context?: { prefix?: { href?: string } };
          unrewriteUrl?: (url: string) => string;
        };
        const runtimeClient = Object.getOwnPropertySymbols(pageDocument)
          .map((symbol) => (pageDocument as unknown as Record<symbol, unknown>)[symbol])
          .find((value): value is RuntimeUrlClient => {
            const candidate = value as RuntimeUrlClient | null;
            return typeof candidate?.unrewriteUrl === 'function'
              && typeof candidate.context?.prefix?.href === 'string';
          });
        const proxyPrefix = runtimeClient?.context?.prefix?.href;

        if (!runtimeClient?.unrewriteUrl || !proxyPrefix) return;

        const originalFetch = pageWindow.fetch;
        const proxyOrigin = new pageRuntime.URL(proxyPrefix).origin;
        pageWindow.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          let inputUrl: string | null = null;
          if (typeof input === 'string') inputUrl = input;
          else if (input instanceof pageRuntime.URL) inputUrl = input.href;
          else if (input instanceof pageRuntime.Request) inputUrl = input.url;

          // Some provider requests feed a Scramjet URL back into fetch. Unwrap
          // only this frame's exact proxy prefix before Scramjet processes it
          // again; the same-origin request guard remains in force.
          if (!inputUrl?.startsWith(proxyPrefix)) {
            return originalFetch.call(pageWindow, input, init);
          }

          try {
            const remoteUrl = runtimeClient.unrewriteUrl!(inputUrl);
            const parsedRemote = new pageRuntime.URL(remoteUrl);
            if (
              (parsedRemote.protocol !== 'http:' && parsedRemote.protocol !== 'https:')
              || parsedRemote.origin === proxyOrigin
            ) {
              return originalFetch.call(pageWindow, input, init);
            }

            const normalizedInput = input instanceof pageRuntime.Request
              ? new pageRuntime.Request(parsedRemote.href, input as unknown as RequestInit)
              : input instanceof pageRuntime.URL
                ? new pageRuntime.URL(parsedRemote.href)
                : parsedRemote.href;
            return originalFetch.call(pageWindow, normalizedInput, init);
          } catch {
            return originalFetch.call(pageWindow, input, init);
          }
        };
      });
    }
  })();
}

function createAdBlockingPlugin(utils: RuntimeUtils, isEnabled: () => boolean): unknown {
  return new (class extends utils.ManagedPlugin {
    constructor() {
      super('tpgs-optional-ad-blocking', []);
    }

    install(frame: unknown): void {
      super.install(frame);
      const requestFrame = frame as {
        fetchHandler: { hooks: { fetch: { request: unknown } } };
      };

      this.tap(requestFrame.fetchHandler.hooks.fetch.request, (context, props) => {
        if (!isEnabled()) return;

        const requestContext = context as {
          parsed?: { url?: unknown; destination?: string };
        };
        const parsedUrl = requestContext.parsed?.url;
        if (!parsedUrl || !shouldBlockAdRequest(
          String(parsedUrl),
          requestContext.parsed?.destination || '',
        )) return;

        const requestProps = props as { earlyResponse?: Response };
        if (!requestProps.earlyResponse) {
          requestProps.earlyResponse = new Response(null, { status: 204 });
        }
      });
    }
  })();
}

function createProxyDiagnosticsPlugin(
  utils: RuntimeUtils,
  tabId: string,
  getPageHost: () => string,
  report: (diagnostic: ProxyDiagnosticInput) => void,
): unknown {
  return new (class extends utils.ManagedPlugin {
    constructor() {
      super('tpgs-proxy-diagnostics', []);
    }

    install(frame: unknown): void {
      super.install(frame);
      const diagnosticFrame = frame as DiagnosticFrame;
      const importantDestinations = new Set(['document', 'iframe', 'frame', 'script', 'empty']);

      this.tap(diagnosticFrame.hooks.init.post, (context) => {
        const pageWindow = (context as { window: Window }).window;
        pageWindow.addEventListener('error', (event) => {
          const failure = classifyPageFailure(event.message, event.target);
          if (!failure) return;
          report({
            tabId,
            site: getPageHost(),
            ...failure,
          });
        }, true);
        pageWindow.addEventListener('unhandledrejection', (event) => {
          const failure = classifyPageFailure(event.reason);
          if (!failure) return;
          report({
            tabId,
            site: getPageHost(),
            ...failure,
          });
        });
      });

      this.tap(diagnosticFrame.hooks.error.request, (context) => {
        const requestContext = context as {
          rawrequest?: { destination?: string };
          error?: unknown;
        };
        const destination = requestContext.rawrequest?.destination || 'resource';
        if (!importantDestinations.has(destination)) return;
        const errorName = requestContext.error instanceof Error ? requestContext.error.name : '';
        const errorMessage = requestContext.error instanceof Error
          ? requestContext.error.message
          : String(requestContext.error ?? '');
        if (errorName === 'AbortError') return;
        const tlsFailure = /\bssl\b|\btls\b|certificate|handshake/i.test(errorMessage);

        report({
          tabId,
          site: getPageHost(),
          code: tlsFailure ? 'TLS connection failed' : 'Request failed',
          destination: displayRequestDestination(destination),
          message: tlsFailure
            ? 'The encrypted connection to the site could not be established. TLS and certificate checks remain enabled.'
            : errorName === 'TypeError'
            ? 'No HTTP response was received. This may be a site or proxy network failure.'
            : 'The request ended before an HTTP response was received.',
        });
      });

      this.tap(diagnosticFrame.fetchHandler.hooks.fetch.preresponse, (context, props) => {
        const responseContext = context as {
          parsed?: { destination?: string; url?: unknown };
        };
        const responseProps = props as { response?: { status?: number } };
        const status = responseProps.response?.status;
        const destination = responseContext.parsed?.destination || 'resource';
        if (!Number.isInteger(status) || (status as number) < 400 || !importantDestinations.has(destination)) return;
        const responseHost = diagnosticHost(responseContext.parsed?.url);

        report({
          tabId,
          site: responseHost === 'unknown host' ? getPageHost() : responseHost,
          code: `HTTP ${status}`,
          destination: displayRequestDestination(destination),
          message: status === 401
            ? 'This resource returned 401. Some background requests require a session; this alone does not mean sign-in failed.'
            : status === 500
              ? 'This request returned 500. Compare the same page directly to tell whether the site or proxy transport is failing.'
              : `This resource returned HTTP ${status}.`,
        });
      });
    }
  })();
}

const queryClient = new QueryClient();
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);
const clerkProxyUrl =
  import.meta.env.VITE_CLERK_PROXY_URL ||
  (import.meta.env.VITE_USE_SAME_ORIGIN_CLERK_PROXY === "true"
    ? new URL("/api/__clerk", window.location.origin).toString()
    : undefined);

type ClerkUser = NonNullable<ReturnType<typeof useUser>['user']>;
type BrowserAuthState = {
  isSignedIn: boolean;
  user: ClerkUser | null;
  signOut: () => Promise<void>;
};
const BrowserAuthContext = createContext<BrowserAuthState>({
  isSignedIn: false,
  user: null,
  signOut: async () => {},
});

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || '/'
    : path;
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: 'clerk',
  options: {
    logoPlacement: 'inside' as const,
    logoLinkUrl: basePath || '/',
    logoImageUrl: `${window.location.origin}${basePath}/logo.png`,
  },
  variables: {
    colorPrimary: '#00f58a',
    colorForeground: '#e9eee9',
    colorMutedForeground: '#a5b1aa',
    colorDanger: '#f18d85',
    colorBackground: '#111814',
    colorInput: '#171e1b',
    colorInputForeground: '#edf3ee',
    colorNeutral: '#56645b',
    fontFamily: 'Outfit, system-ui, sans-serif',
    borderRadius: '0.65rem',
  },
  elements: {
    rootBox: 'w-full flex justify-center',
    cardBox: {
      width: 'min(440px, 100%)',
      maxWidth: '100%',
      boxSizing: 'border-box',
      overflow: 'hidden',
      borderRadius: '1rem',
      backgroundColor: '#101713',
      border: '1px solid rgba(255,255,255,.1)',
    },
    card: '!shadow-none !border-0 !bg-transparent !rounded-none',
    footer: '!shadow-none !border-0 !bg-transparent !rounded-none',
    headerTitle: 'text-[#edf3ee] font-semibold',
    headerSubtitle: 'text-[#aab5ae]',
    socialButtonsBlockButtonText: 'text-[#edf3ee] font-medium',
    formFieldLabel: 'text-[#c4cec7] font-medium',
    footerActionLink: 'text-[#00f58a] font-medium',
    footerActionText: 'text-[#aab5ae]',
    dividerText: 'text-[#9ba79f]',
    identityPreviewEditButton: 'text-[#00f58a]',
    formFieldSuccessText: 'text-[#91e6b1]',
    alertText: 'text-[#ffd0ca]',
    logoBox: 'rounded-lg',
    logoImage: 'object-contain',
    socialButtonsBlockButton: 'border border-white/10 bg-[#171e1b] hover:bg-[#202a24]',
    formButtonPrimary: 'bg-[#00f58a] text-[#09130d] font-semibold',
    formFieldInput: 'border border-white/10 bg-[#171e1b] text-[#edf3ee]',
    footerAction: 'border-t border-white/10',
    dividerLine: 'bg-white/10',
    alert: 'border border-red-300/20 bg-red-950/30',
    otpCodeFieldInput: 'border border-white/10 bg-[#171e1b] text-[#edf3ee]',
    formFieldRow: 'gap-2',
    main: 'text-[#e9eee9]',
  },
};
const SEARCH_ENGINES: SearchEngine[] = [
  { label: 'Google', url: 'https://www.google.com/search?q=' },
  { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  { label: 'Bing', url: 'https://www.bing.com/search?q=' },
];
const QUICK_LINKS: SiteShortcut[] = [
  { name: 'Icon Stories', domain: 'icon-stories.fandom.com' },
  { name: 'ChatGPT', domain: 'chatgpt.com' },
  { name: 'YouTube', domain: 'youtube.com' },
  { name: 'Google', domain: 'google.com' },
];
const MOVIE_SITES: SiteShortcut[] = [
  {
    name: 'Nexa',
    domain: 'nexa.mov',
    url: 'https://nexa.mov',
    accentColor: '#7b63f5',
    faviconUrl: 'https://nexa.mov/icon-512.png',
    faviconFallbackUrl: 'https://nexa.mov/apple-touch-icon.png',
  },
  { name: 'NovaHD', domain: 'novahd.cc', url: 'https://novahd.cc', accentColor: '#3299f2' },
  { name: 'Bflix', domain: 'bflix.se', url: 'https://bflix.se/home/', accentColor: '#53a936' },
  { name: 'CineHD', domain: 'cinehd.vc', url: 'https://cinehd.vc/home', accentColor: '#ec6957' },
];
const FAVORITES: SiteShortcut[] = [
  { name: 'Xbox Play', domain: 'xbox.com', url: 'https://www.xbox.com/play' },
  { name: 'Discord', domain: 'discord.com' },
  { name: 'Spotify', domain: 'spotify.com' },
  { name: 'Proton Mail', domain: 'proton.me' },
];
const BOOKMARK_KEY = 'wpv_bookmarks_v2';
const ENGINE_KEY = 'wpv_search_engine_v2';
const ACCENT_KEY = 'wpv_accent_v2';
const TOOLBAR_VISIBILITY_KEY = 'wpv_toolbar_visibility_v1';
const DEFAULT_SPOTIFY_ITEM_URL = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
const DEFAULT_TOOLBAR_VISIBILITY: ToolbarControlVisibility = { extensions: true, moreOptions: true, diagnostics: true, movies: true };
const SITE_NAME_OVERRIDES: Array<[string, string]> = [
  ['spotify.com', 'Spotify'],
  ['discord.com', 'Discord'],
  ['youtube.com', 'YouTube'],
  ['google.com', 'Google'],
  ['chatgpt.com', 'ChatGPT'],
  ['microsoft.com', 'Microsoft'],
  ['microsoftonline.com', 'Microsoft'],
  ['proton.me', 'Proton Mail'],
  ['bflix.se', 'Bflix'],
  ['fandom.com', 'Fandom'],
];

function spotifyEmbedUrlFromUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || !['open.spotify.com', 'www.open.spotify.com'].includes(parsed.hostname)) return null;
    const item = parsed.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(track|album|playlist|show|episode)\/([a-zA-Z0-9]+)\/?$/i);
    if (!item) return null;
    return `https://open.spotify.com/embed/${item[1]}/${item[2]}?utm_source=generator&theme=0`;
  } catch {
    return null;
  }
}

function loadSearchEngine(): string {
  const saved = localStorage.getItem(ENGINE_KEY);
  return SEARCH_ENGINES.find((engine) => engine.url === saved)?.url || SEARCH_ENGINES[0].url;
}

function loadToolbarVisibility(): ToolbarControlVisibility {
  try {
    const value = JSON.parse(localStorage.getItem(TOOLBAR_VISIBILITY_KEY) || 'null') as Partial<ToolbarControlVisibility> | null;
    return {
      extensions: typeof value?.extensions === 'boolean' ? value.extensions : true,
      moreOptions: typeof value?.moreOptions === 'boolean' ? value.moreOptions : true,
      diagnostics: typeof value?.diagnostics === 'boolean' ? value.diagnostics : true,
      movies: typeof value?.movies === 'boolean' ? value.movies : true,
    };
  } catch {
    return DEFAULT_TOOLBAR_VISIBILITY;
  }
}

function loadBookmarks(): BookmarkEntry[] {
  try {
    const raw = localStorage.getItem(BOOKMARK_KEY) || localStorage.getItem('wpv_bookmarks') || '[]';
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const normalize = (item: any, index: number, parent = 'root'): BookmarkEntry => ({
      id: String(item?.id || `imported-${parent}-${index}`),
      type: item?.type === 'folder' ? 'folder' : 'link',
      title: String(item?.title || 'Untitled'),
      url: typeof item?.url === 'string' ? item.url : '',
      children: Array.isArray(item?.children) ? item.children.map((child: any, childIndex: number) => normalize(child, childIndex, String(index))) : [],
    });
    return value.map((item, index) => normalize(item, index));
  } catch {
    return [];
  }
}

function domainOf(value: string) {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return value;
  }
}

function siteNameFromUrl(value: string) {
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    const known = SITE_NAME_OVERRIDES.find(([domain]) => hostname === domain || hostname.endsWith(`.${domain}`));
    if (known) return known[1];
    const label = hostname.split('.')[0].replace(/[-_]+/g, ' ');
    return label.replace(/\b\w/g, (character) => character.toUpperCase()) || 'Web page';
  } catch {
    return 'Web page';
  }
}

function faviconFallbackFromUrl(value: string) {
  try {
    const hostname = new URL(value).hostname;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`;
  } catch {
    return '';
  }
}

function loadBootstrapScript(): Promise<void> {
  if (typeof window.initBootstrap === 'function') return Promise.resolve();

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/bootstrap-init.js';
    script.async = true;

    const cleanup = () => {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };
    const onLoad = () => {
      cleanup();
      if (typeof window.initBootstrap === 'function') resolve();
      else reject(new Error('Scramjet bootstrap endpoint loaded without an initializer.'));
    };
    const onError = () => {
      cleanup();
      script.remove();
      reject(new Error('Scramjet bootstrap endpoint could not be loaded.'));
    };

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    document.head.append(script);
  });
}

function initializeProxyRuntime(): Promise<ScramjetController> {
  if (!window.scramjetBootstrapPromise) {
    window.scramjetBootstrapPromise = loadBootstrapScript()
      .then(() => {
        if (typeof window.initBootstrap !== 'function') {
          throw new Error('Scramjet bootstrap endpoint did not load.');
        }
        return window.initBootstrap();
      })
      .catch((error: unknown) => {
        window.scramjetBootstrapPromise = undefined;
        throw error;
      });
  }

  return window.scramjetBootstrapPromise;
}

function ChromeExtensionsGlyph() {
  return (
    <svg className="chrome-extension-glyph" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-2 .9-2 2v3.8a2.57 2.57 0 1 1 0 5.14V19c0 1.1.9 2 2 2h4v-1.5a2.5 2.5 0 1 1 5 0V21h4c1.1 0 2-.9 2-2v-4h1.5a2.5 2.5 0 1 0 0-5Z" />
    </svg>
  );
}

function ProxyBrowser() {
  const { isSignedIn, user, signOut } = useContext(BrowserAuthContext);
  const [, setLocation] = useLocation();
  const healthQuery = useHealthCheck({
    query: {
      queryKey: getHealthCheckQueryKey(),
      retry: false,
      refetchInterval: 5000,
    },
  });
  const proxyQuery = useGetProxyStatus({
    query: {
      queryKey: getGetProxyStatusQueryKey(),
      enabled: healthQuery.isSuccess,
      retry: false,
      refetchInterval: (query) => query.state.error
        ? 10000
        : query.state.data?.status === 'ready' || query.state.data?.status === 'error' ? false : 750,
    },
  });
  const signedIn = Boolean(isSignedIn);
  const socialProfile = useGetMySocialProfile({ query: { queryKey: getGetMySocialProfileQueryKey(), enabled: signedIn, retry: false } });
  const directConversations = useListConversations({
    query: {
      queryKey: getListConversationsQueryKey(),
      enabled: signedIn,
      refetchInterval: 12_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
    },
  });
  const groupConversations = useListGroupConversations({
    query: {
      queryKey: getListGroupConversationsQueryKey(),
      enabled: signedIn,
      refetchInterval: 12_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
    },
  });
  const [tabs, setTabs] = useState<TabRecord[]>([{ id: '1', title: 'New Tab', url: '', pendingUrl: '', home: true }]);
  const [activeTabId, setActiveTabId] = useState('1');
  const [address, setAddress] = useState('');
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>(loadBookmarks);
  const bookmarkSync = useBookmarkCloudSync(signedIn, user?.id, bookmarks, setBookmarks);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null);
  const [folderNameDraft, setFolderNameDraft] = useState('');
  const [searchEngine, setSearchEngine] = useState(loadSearchEngine);
  const [toolbarVisibility, setToolbarVisibility] = useState(loadToolbarVisibility);
  const [adBlockEnabled, setAdBlockEnabled] = useState(loadAdBlockEnabled);
  const adBlockEnabledRef = useRef(adBlockEnabled);
  const [accent, setAccent] = useState(() => localStorage.getItem(ACCENT_KEY) || '#00f58a');
  const [drawer, setDrawer] = useState<'settings' | 'extension-store' | 'diagnostics' | null>(null);
  const [installedExtensions, setInstalledExtensions] = useState<ExtensionId[]>(loadInstalledExtensions);
  const [extensionsPopupOpen, setExtensionsPopupOpen] = useState(false);
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [moviesPageOpen, setMoviesPageOpen] = useState(false);
  const [spotifyMiniPlayerOpen, setSpotifyMiniPlayerOpen] = useState(false);
  const [spotifyPlayerInitialized, setSpotifyPlayerInitialized] = useState(false);
  const [spotifyPlayerSource, setSpotifyPlayerSource] = useState(DEFAULT_SPOTIFY_ITEM_URL);
  const [spotifyLinkDraft, setSpotifyLinkDraft] = useState(DEFAULT_SPOTIFY_ITEM_URL);
  const [spotifyLinkError, setSpotifyLinkError] = useState('');
  const [discordMiniPanelOpen, setDiscordMiniPanelOpen] = useState(false);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [controller, setController] = useState<ScramjetController | null>(null);
  const [frameError, setFrameError] = useState('');
  const [bootstrapError, setBootstrapError] = useState('');
  const [bootstrapState, setBootstrapState] = useState<'pending' | 'ready' | 'error'>('pending');
  const [socialOpen, setSocialOpen] = useState(false);
  const [notificationTarget, setNotificationTarget] = useState<{
    conversationId: string;
    kind: 'direct' | 'group';
    revision: number;
  } | null>(null);
  const [proxyDiagnostics, setProxyDiagnostics] = useState<ProxyDiagnostic[]>([]);
  const folderCreateButtonRef = useRef<HTMLButtonElement>(null);
  const extensionsButtonRef = useRef<HTMLButtonElement>(null);
  const extensionsPopupRef = useRef<HTMLDivElement>(null);
  const moreOptionsButtonRef = useRef<HTMLButtonElement>(null);
  const moreOptionsPopupRef = useRef<HTMLElement>(null);
  const spotifyPlayerPopupRef = useRef<HTMLElement>(null);
  const discordMiniPanelRef = useRef<HTMLElement>(null);
  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const frames = useRef<Record<string, ProxyFrame>>({});
  const chatgptUndefinedRecovery = useRef<Record<string, boolean>>({});
  const nextTabId = useRef(2);
  const notifiedMessageIds = useRef<Record<string, string>>({});
  const notificationBaselineUserId = useRef<string | null>(null);
  const notificationRevision = useRef(0);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const currentPageIsBookmarked = Boolean(activeTab?.url && bookmarks.some((entry) => (
    entry.type === 'link'
      ? entry.url === activeTab.url
      : (entry.children || []).some((child) => child.url === activeTab.url)
  )));
  useEffect(() => {
    const userId = socialProfile.data?.id;
    if (!signedIn || !userId) {
      notifiedMessageIds.current = {};
      notificationBaselineUserId.current = null;
      return;
    }
    if (!directConversations.isSuccess || !groupConversations.isSuccess) return;

    const latestMessages: Record<string, {
      id: string;
      senderId: string;
      preview: string;
      title: string;
      kind: 'direct' | 'group';
      conversationId: string;
    }> = {};
    for (const conversation of directConversations.data) {
      if (!conversation.latestMessage) continue;
      latestMessages[`direct:${conversation.id}`] = {
        id: conversation.latestMessage.id,
        senderId: conversation.latestMessage.senderId,
        preview: conversation.latestMessage.content,
        title: conversation.friend.displayName,
        kind: 'direct',
        conversationId: conversation.id,
      };
    }
    for (const conversation of groupConversations.data) {
      if (!conversation.latestMessage) continue;
      latestMessages[`group:${conversation.id}`] = {
        id: conversation.latestMessage.id,
        senderId: conversation.latestMessage.sender.id,
        preview: conversation.latestMessage.content,
        title: `${conversation.latestMessage.sender.displayName} in ${conversation.name}`,
        kind: 'group',
        conversationId: conversation.id,
      };
    }

    if (notificationBaselineUserId.current !== userId) {
      notifiedMessageIds.current = Object.fromEntries(
        Object.entries(latestMessages).map(([key, message]) => [key, message.id]),
      );
      notificationBaselineUserId.current = userId;
      return;
    }

    for (const [key, message] of Object.entries(latestMessages)) {
      const previousId = notifiedMessageIds.current[key];
      notifiedMessageIds.current[key] = message.id;
      if (previousId === message.id || message.senderId === userId) continue;
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') continue;
      if (!document.hidden && document.hasFocus()) continue;
      const preview = message.preview.replace(/\s+/g, ' ').trim();
      try {
        const notification = new Notification(message.title, {
          body: preview.length > 140 ? `${preview.slice(0, 137)}…` : preview,
          tag: key,
        });
        notification.onclick = () => {
          window.focus();
          setSocialOpen(true);
          setNotificationTarget({
            conversationId: message.conversationId,
            kind: message.kind,
            revision: ++notificationRevision.current,
          });
          notification.close();
        };
      } catch {
        // Permission can change between the check and construction.
      }
    }
  }, [
    directConversations.data,
    directConversations.isSuccess,
    groupConversations.data,
    groupConversations.isSuccess,
    signedIn,
    socialProfile.data?.id,
  ]);
  const recordProxyDiagnostic = useCallback((diagnostic: ProxyDiagnosticInput) => {
    const key = `${diagnostic.tabId}|${diagnostic.site}|${diagnostic.code}|${diagnostic.destination}`;
    setProxyDiagnostics((previous) => {
      const existing = previous.find((item) => item.key === key);
      const next: ProxyDiagnostic = {
        ...diagnostic,
        key,
        count: (existing?.count || 0) + 1,
        lastSeen: Date.now(),
      };
      return [next, ...previous.filter((item) => item.key !== key)].slice(0, 12);
    });
  }, []);
  const openProxyTabFromSite = useCallback((rawUrl: string) => {
    const id = String(nextTabId.current++);
    const url = resolveProxyNavigationUrl(rawUrl, window.location.href);
    setMoviesPageOpen(false);
    if (!url) {
      setTabs((previous) => [...previous, { id, title: 'New Tab', url: '', pendingUrl: '', home: true }]);
      setActiveTabId(id);
      setAddress('');
      return;
    }

    setFrameError('');
    setTabs((previous) => [...previous, {
      id,
      title: siteNameFromUrl(url),
      url,
      pendingUrl: url,
      home: false,
      faviconFallback: faviconFallbackFromUrl(url),
    }]);
    setActiveTabId(id);
    setAddress(url);
  }, []);

  const apiRuntimeState: ProxyStatus['status'] = useMemo(() => {
    if (healthQuery.isError || proxyQuery.isError) return 'error';
    if (healthQuery.data?.status?.toLowerCase() === 'error') return 'error';
    if (proxyQuery.data?.status === 'error') return 'error';
    if (healthQuery.data && proxyQuery.data?.status === 'ready') return 'ready';
    return 'starting';
  }, [healthQuery.isError, proxyQuery.isError, healthQuery.data, proxyQuery.data]);
  const runtimeState: ProxyStatus['status'] = apiRuntimeState === 'error'
    ? 'error'
    : apiRuntimeState !== 'ready' ? 'starting'
      : bootstrapState === 'error' ? 'error'
        : bootstrapState === 'ready' ? 'ready' : 'starting';

  const runtimeMessage = proxyQuery.data?.message || (healthQuery.isError
    ? 'The API health check failed. Check the server and refresh.'
    : proxyQuery.isError ? 'The proxy status endpoint could not be reached.' : '');

  useEffect(() => {
    document.documentElement.style.setProperty('--accent-color', accent);
    localStorage.setItem(ACCENT_KEY, accent);
  }, [accent]);
  useEffect(() => {
    localStorage.setItem(ENGINE_KEY, searchEngine);
  }, [searchEngine]);
  useEffect(() => {
    localStorage.setItem(TOOLBAR_VISIBILITY_KEY, JSON.stringify(toolbarVisibility));
  }, [toolbarVisibility]);
  useEffect(() => {
    localStorage.setItem(BOOKMARK_KEY, JSON.stringify(bookmarks));
  }, [bookmarks]);
  useEffect(() => {
    localStorage.setItem(EXTENSIONS_STORAGE_KEY, JSON.stringify(installedExtensions));
  }, [installedExtensions]);
  useEffect(() => {
    setAddress(activeTab?.url || '');
  }, [activeTabId, activeTab?.url]);

  useEffect(() => {
    if (!extensionsPopupOpen && !moreOptionsOpen && !spotifyMiniPlayerOpen && !discordMiniPanelOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      const target = event.target;
      if (extensionsPopupOpen
        && !extensionsPopupRef.current?.contains(target)
        && !extensionsButtonRef.current?.contains(target)) setExtensionsPopupOpen(false);
      if (moreOptionsOpen
        && !moreOptionsPopupRef.current?.contains(target)
        && !moreOptionsButtonRef.current?.contains(target)) setMoreOptionsOpen(false);
      if (spotifyMiniPlayerOpen
        && !spotifyPlayerPopupRef.current?.contains(target)
        && !extensionsButtonRef.current?.contains(target)) setSpotifyMiniPlayerOpen(false);
      if (discordMiniPanelOpen
        && !discordMiniPanelRef.current?.contains(target)
        && !extensionsButtonRef.current?.contains(target)) setDiscordMiniPanelOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setExtensionsPopupOpen(false);
      setMoreOptionsOpen(false);
      setSpotifyMiniPlayerOpen(false);
      setDiscordMiniPanelOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [extensionsPopupOpen, moreOptionsOpen, spotifyMiniPlayerOpen, discordMiniPanelOpen]);

  useEffect(() => {
    if (apiRuntimeState !== 'ready' || controller || bootstrapState !== 'pending') return;
    let cancelled = false;
    void initializeProxyRuntime().then((runtime) => {
      if (!cancelled) {
        setController(runtime);
        setBootstrapState('ready');
      }
    }).catch((error: unknown) => {
      if (!cancelled) {
        setBootstrapError(error instanceof Error ? error.message : String(error));
        setBootstrapState('error');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [apiRuntimeState, controller, bootstrapState]);

  useEffect(() => {
    if (!controller) return;
    const utils = window.$scramjetUtils;
    if (!utils) {
      setFrameError('Scramjet utilities did not load from the server.');
      return;
    }
    tabs.forEach((tab) => {
      const element = iframeRefs.current[tab.id];
      if (!element || frames.current[tab.id]) return;
      try {
        let currentPageUrl = tab.url;
        let currentPageHost = diagnosticHost(tab.url);
        const watcher = new utils.UrlWatcherPlugin((url) => {
          const observedHost = diagnosticHost(url);
          if (observedHost !== 'unknown host') currentPageHost = observedHost;
          let targetUrl: URL | null = null;
          try {
            targetUrl = new URL(url);
          } catch {
            // Keep reporting the URL even if the site exposes a malformed value.
          }
          if (targetUrl && (targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:')) {
            currentPageUrl = targetUrl.href;
          }
          const isChatGptUndefined = targetUrl?.hostname.toLowerCase() === 'chatgpt.com'
            && targetUrl.pathname.replace(/\/+$/, '') === '/undefined';
          if (isChatGptUndefined && !chatgptUndefinedRecovery.current[tab.id]) {
            chatgptUndefinedRecovery.current[tab.id] = true;
            const homeUrl = 'https://chatgpt.com/';
            recordProxyDiagnostic({
              tabId: tab.id,
              site: 'chatgpt.com',
              code: 'Invalid redirect',
              destination: 'document',
              message: 'The site navigated to /undefined; the proxy tried its home page once.',
            });
            setFrameError('');
            setTabs((previous) => previous.map((item) => item.id === tab.id
              ? { ...item, url: homeUrl, title: 'ChatGPT', favicon: undefined, faviconFallback: faviconFallbackFromUrl(homeUrl), home: false }
              : item));
            queueMicrotask(() => {
              const currentFrame = frames.current[tab.id];
              if (!currentFrame) return;
              try {
                const result = currentFrame.go(homeUrl);
                if (result instanceof Promise) {
                  void result.catch((error: unknown) => setFrameError(error instanceof Error ? error.message : String(error)));
                }
              } catch (error) {
                setFrameError(error instanceof Error ? error.message : String(error));
              }
            });
            return;
          }
          if (isChatGptUndefined) {
            setFrameError('ChatGPT returned to /undefined after one recovery attempt. Its sign-in flow may be blocked in this proxy.');
            recordProxyDiagnostic({
              tabId: tab.id,
              site: 'chatgpt.com',
              code: 'Repeated invalid redirect',
              destination: 'document',
              message: 'The site returned to /undefined after the one-time recovery.',
            });
          } else {
            setFrameError((current) => current.startsWith('ChatGPT returned to /undefined') ? '' : current);
          }
          const title = siteNameFromUrl(url);
          setTabs((previous) => previous.map((item) => item.id === tab.id
            ? { ...item, url, title, favicon: undefined, faviconFallback: faviconFallbackFromUrl(url) }
            : item));
          window.setTimeout(() => {
            try {
              const document = element.contentDocument;
              const challengeText = `${document?.title || ''}\n${document?.body?.innerText?.slice(0, 1600) || ''}`.toLowerCase();
              const documentTitle = document?.title?.replace(/\s+/g, ' ').trim();
              const titleFromDocument = documentTitle && !/tpg'?s proxy server/i.test(documentTitle)
                ? documentTitle
                : siteNameFromUrl(currentPageUrl);
              const favicon = faviconFallbackFromUrl(currentPageUrl);
              setTabs((previous) => previous.map((item) => item.id === tab.id
                ? { ...item, title: titleFromDocument, favicon, faviconFallback: faviconFallbackFromUrl(currentPageUrl) }
                : item));
              if (currentPageHost === 'accounts.google.com'
                && /this browser or app may not be secure|try using a different browser/.test(challengeText)) {
                recordProxyDiagnostic({
                  tabId: tab.id,
                  site: currentPageHost,
                  code: 'Provider sign-in blocked',
                  destination: 'document',
                  message: 'Google refused this proxied browser session. The proxy cannot bypass this provider security check.',
                });
              } else if (/just a moment|performing security verification|verify (that )?you are human|checking your browser/.test(challengeText)) {
                recordProxyDiagnostic({
                  tabId: tab.id,
                  site: currentPageHost,
                  code: 'Site security challenge',
                  destination: 'document',
                  message: 'The site is asking for a security verification; the proxy does not bypass it.',
                });
              }
            } catch {
              // Cross-origin or not-yet-loaded documents cannot be inspected.
            }
          }, 1800);
        });
        const escapedLinks = new utils.CatchEscapedLinksPlugin(
          (url) => new URL(`/?goto=${encodeURIComponent(url.href)}`, window.location.origin),
        );
        const diagnostics = createProxyDiagnosticsPlugin(utils, tab.id, () => currentPageHost, recordProxyDiagnostic);
        const frame = controller.createFrame(element, {
          // Sign-in popups need Scramjet's native window.open behavior and handle.
          plugins: [
            watcher,
            escapedLinks,
            new utils.EventHandlerPlugin({ events: ['click', 'auxclick'] }),
            createProxyNewTabPlugin(utils, () => currentPageUrl, openProxyTabFromSite),
            createGoogleSignInLayoutPlugin(utils, () => currentPageHost),
            createProviderFetchCompatibilityPlugin(utils, () => currentPageHost),
            createAdBlockingPlugin(utils, () => adBlockEnabledRef.current),
            diagnostics,
          ],
        });
        frames.current[tab.id] = frame;
        if (tab.pendingUrl) {
          void frame.go(tab.pendingUrl);
          setTabs((previous) => previous.map((item) => item.id === tab.id ? { ...item, pendingUrl: '' } : item));
        }
      } catch (error) {
        setFrameError(error instanceof Error ? error.message : String(error));
      }
    });
  }, [controller, tabs, openProxyTabFromSite, recordProxyDiagnostic]);

  const normalizeInput = useCallback((value: string) => {
    const input = value.trim();
    if (!input) return '';
    if (/^https?:\/\//i.test(input)) return input;
    if (/^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+(?:[/:?#].*)?$/i.test(input)) return `https://${input}`;
    const engineUrl = SEARCH_ENGINES.find((engine) => engine.url === searchEngine)?.url || SEARCH_ENGINES[0].url;
    return `${engineUrl}${encodeURIComponent(input)}`;
  }, [searchEngine]);

  const navigateTab = useCallback((tabId: string, rawValue: string) => {
    const url = normalizeInput(rawValue);
    if (!url) return;
    setMoviesPageOpen(false);
    delete chatgptUndefinedRecovery.current[tabId];
    const title = siteNameFromUrl(url);
    setFrameError('');
    const frame = frames.current[tabId];
    setTabs((previous) => previous.map((tab) => tab.id === tabId
      ? { ...tab, url, title, favicon: undefined, faviconFallback: faviconFallbackFromUrl(url), home: false, pendingUrl: frame ? '' : url }
      : tab));
    if (tabId === activeTabId) setAddress(url);
    if (frame) {
      try {
        const result = frame.go(url);
        if (result instanceof Promise) void result.catch((error: unknown) => setFrameError(error instanceof Error ? error.message : String(error)));
      } catch (error) {
        setFrameError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [activeTabId, normalizeInput]);

  const addTab = useCallback(() => {
    const id = String(nextTabId.current++);
    setMoviesPageOpen(false);
    setTabs((previous) => [...previous, { id, title: 'New Tab', url: '', pendingUrl: '', home: true }]);
    setActiveTabId(id);
    setAddress('');
  }, []);

  const closeTab = useCallback((id: string) => {
    if (tabs.length <= 1) return;
    const index = tabs.findIndex((tab) => tab.id === id);
    const remaining = tabs.filter((tab) => tab.id !== id);
    delete frames.current[id];
    delete iframeRefs.current[id];
    delete chatgptUndefinedRecovery.current[id];
    setTabs(remaining);
    if (activeTabId === id) setActiveTabId(remaining[Math.max(0, index - 1)].id);
  }, [activeTabId, tabs]);

  const showHome = useCallback(() => {
    if (!activeTab) return;
    delete chatgptUndefinedRecovery.current[activeTab.id];
    frames.current[activeTab.id]?.go('about:blank');
    setTabs((previous) => previous.map((tab) => tab.id === activeTab.id ? { ...tab, title: 'New Tab', url: '', favicon: undefined, faviconFallback: undefined, pendingUrl: '', home: true } : tab));
    setAddress('');
  }, [activeTab]);

  const toggleExtensionsPopup = () => {
    setDrawer(null);
    setMoviesPageOpen(false);
    setSpotifyMiniPlayerOpen(false);
    setDiscordMiniPanelOpen(false);
    setMoreOptionsOpen(false);
    setExtensionsPopupOpen((open) => !open);
  };

  const toggleMoreOptions = () => {
    setDrawer(null);
    setMoviesPageOpen(false);
    setSpotifyMiniPlayerOpen(false);
    setDiscordMiniPanelOpen(false);
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen((open) => !open);
  };

  const openExtensionStore = () => {
    setMoviesPageOpen(false);
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen(false);
    setSpotifyMiniPlayerOpen(false);
    setDiscordMiniPanelOpen(false);
    setDrawer('extension-store');
  };

  const openMoviesPage = () => {
    setMoviesPageOpen((open) => !open);
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen(false);
    setSpotifyMiniPlayerOpen(false);
    setDiscordMiniPanelOpen(false);
    setDrawer(null);
  };

  const openSpotifyMiniPlayer = () => {
    if (!installedExtensions.includes('spotify-mini-player')) return;
    if (!spotifyPlayerInitialized) {
      const source = activeTab?.url && spotifyEmbedUrlFromUrl(activeTab.url)
        ? activeTab.url
        : DEFAULT_SPOTIFY_ITEM_URL;
      setSpotifyPlayerSource(source);
      setSpotifyLinkDraft(source);
      setSpotifyLinkError('');
      setSpotifyPlayerInitialized(true);
    }
    setSpotifyMiniPlayerOpen(true);
    setMoviesPageOpen(false);
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen(false);
    setDiscordMiniPanelOpen(false);
    setDrawer(null);
  };

  const stopSpotifyPlayer = () => {
    setSpotifyMiniPlayerOpen(false);
    setSpotifyPlayerInitialized(false);
  };

  const openDiscordMiniPanel = () => {
    if (!installedExtensions.includes('discord-mini-panel')) return;
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen(false);
    setSpotifyMiniPlayerOpen(false);
    setDiscordMiniPanelOpen(true);
    setMoviesPageOpen(false);
    setDrawer(null);
  };

  const launchDiscord = () => {
    openProxyTabFromSite('https://discord.com');
    setDiscordMiniPanelOpen(false);
    setExtensionsPopupOpen(false);
    setMoreOptionsOpen(false);
  };

  const toggleInstalledExtension = (id: ExtensionId) => {
    const isInstalled = installedExtensions.includes(id);
    if (isInstalled && id === 'spotify-mini-player') stopSpotifyPlayer();
    if (isInstalled && id === 'discord-mini-panel') setDiscordMiniPanelOpen(false);
    setInstalledExtensions((previous) => isInstalled
      ? previous.filter((extensionId) => extensionId !== id)
      : previous.includes(id) ? previous : [...previous, id]);
  };

  const submitSpotifyLink = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const source = spotifyLinkDraft.trim();
    if (!spotifyEmbedUrlFromUrl(source)) {
      setSpotifyLinkError('Enter a Spotify track, album, playlist, show, or episode link.');
      return;
    }
    setSpotifyPlayerSource(source);
    setSpotifyLinkError('');
  };

  const addBookmark = useCallback((folderId?: string) => {
    if (!activeTab?.url) return;
    const newEntry: BookmarkEntry = { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, type: 'link', title: activeTab.title || domainOf(activeTab.url), url: activeTab.url };
    setBookmarks((previous) => {
      if (folderId) return previous.map((item) => item.id === folderId ? { ...item, children: [...(item.children || []), newEntry] } : item);
      if (previous.some((item) => item.type === 'link' && item.url === activeTab.url)) return previous;
      return [...previous, newEntry];
    });
  }, [activeTab]);

  const toggleActiveBookmark = useCallback(() => {
    if (!activeTab?.url) return;
    if (!currentPageIsBookmarked) {
      addBookmark();
      return;
    }
    setBookmarks((previous) => previous
      .filter((entry) => !(entry.type === 'link' && entry.url === activeTab.url))
      .map((entry) => entry.type === 'folder'
        ? { ...entry, children: (entry.children || []).filter((child) => child.url !== activeTab.url) }
        : entry));
  }, [activeTab, addBookmark, currentPageIsBookmarked]);

  const closeFolderDialog = () => {
    setFolderDialog(null);
    setFolderNameDraft('');
    window.requestAnimationFrame(() => folderCreateButtonRef.current?.focus());
  };

  const openCreateFolderDialog = () => {
    setFolderNameDraft('');
    setFolderDialog({ mode: 'create' });
  };

  const openBookmarkActionsDialog = (entry: BookmarkEntry, parentId?: string) => {
    setFolderDialog({ mode: 'actions', entryId: entry.id, entryType: entry.type, parentId, title: entry.title });
    setOpenFolder(null);
  };

  const openRenameBookmarkDialog = (entry: BookmarkEntry, parentId?: string) => {
    setFolderNameDraft(entry.title);
    setFolderDialog({ mode: 'rename', entryId: entry.id, entryType: entry.type, parentId, title: entry.title });
    setOpenFolder(null);
  };

  const openDeleteBookmarkDialog = (entry: BookmarkEntry, parentId?: string) => {
    setFolderDialog({ mode: 'delete', entryId: entry.id, entryType: entry.type, parentId, title: entry.title });
    setOpenFolder(null);
  };

  const chooseBookmarkAction = (mode: 'rename' | 'delete') => {
    if (!folderDialog || folderDialog.mode !== 'actions') return;
    if (mode === 'rename') setFolderNameDraft(folderDialog.title);
    setFolderDialog({ ...folderDialog, mode });
  };

  const submitFolderDialog = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!folderDialog || folderDialog.mode === 'delete' || folderDialog.mode === 'actions') return;
    const title = folderNameDraft.trim();
    if (!title) return;
    if (folderDialog.mode === 'create') {
      setBookmarks((previous) => [...previous, { id: `${Date.now()}`, type: 'folder', title, children: [] }]);
    } else if (folderDialog.entryType === 'folder') {
      setBookmarks((previous) => previous.map((item) => item.id === folderDialog.entryId ? { ...item, title } : item));
    } else if (folderDialog.parentId) {
      setBookmarks((previous) => previous.map((folder) => folder.id === folderDialog.parentId
        ? { ...folder, children: (folder.children || []).map((child) => child.id === folderDialog.entryId ? { ...child, title } : child) }
        : folder));
    } else {
      setBookmarks((previous) => previous.map((item) => item.id === folderDialog.entryId ? { ...item, title } : item));
    }
    closeFolderDialog();
  };

  const confirmBookmarkDeletion = () => {
    if (!folderDialog || folderDialog.mode !== 'delete') return;
    setBookmarks((previous) => {
      if (folderDialog.entryType === 'folder') return previous.filter((item) => item.id !== folderDialog.entryId);
      if (folderDialog.parentId) {
        return previous.map((folder) => folder.id === folderDialog.parentId
          ? { ...folder, children: (folder.children || []).filter((child) => child.id !== folderDialog.entryId) }
          : folder);
      }
      return previous.filter((item) => item.id !== folderDialog.entryId);
    });
    closeFolderDialog();
  };

  const bookmarkAction = (entry: BookmarkEntry, parentId?: string) => {
    openBookmarkActionsDialog(entry, parentId);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        document.getElementById('address-input')?.focus();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 't') {
        event.preventDefault();
        addTab();
      } else if (event.key === 'Escape') setDrawer(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [addTab]);

  useEffect(() => {
    const initialUrl = new URL(window.location.href).searchParams.get('goto');
    if (initialUrl) {
      window.history.replaceState(null, '', window.location.pathname);
      navigateTab('1', initialUrl);
    }
  }, [navigateTab]);

  const runtimeLabel = runtimeState === 'ready'
    ? 'ScramJet Ultra Ready'
    : runtimeState === 'error' ? 'ScramJet Ultra Unavailable' : 'Starting ScramJet Ultra…';
  const detail = runtimeState === 'ready'
    ? `Scramjet is ready with request diagnostics enabled. Some sites restrict proxy traffic.${proxyQuery.data?.wispPath ? ` Wisp: ${proxyQuery.data.wispPath}` : ''}`
    : runtimeState === 'error' ? (bootstrapError || runtimeMessage || 'ScramJet Ultra could not initialize. Check server logs and network access.')
    : 'Waiting for the ScramJet Ultra runtime to initialize.';

  const renderSites = (sites: SiteShortcut[], tabId: string, key: string) => sites.map((site) => (
    <button className="site-card" key={`${key}-${site.domain}`} type="button" data-testid={`button-shortcut-${site.domain}`}
      title={site.name} aria-label={`Open ${site.name}`}
      onClick={() => navigateTab(tabId, site.url || `https://${site.domain}`)}>
      <span className="site-icon">
        <img src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(site.domain)}&sz=64`} alt="" onError={(event) => event.currentTarget.remove()} />
      </span>
      <span className="site-copy"><span className="site-name">{site.name}</span></span>
    </button>
  ));

  return (
    <div className="browser-app" onClick={() => openFolder && setOpenFolder(null)} data-testid="browser-app">
      <header className="browser-chrome">
        <div className="tab-bar" aria-label="Browser tabs" data-testid="tab-bar">
          {tabs.map((tab) => (
            <button key={tab.id} className={`tab${tab.id === activeTabId ? ' active' : ''}`} type="button"
              title={tab.title} onClick={(event) => { event.stopPropagation(); setActiveTabId(tab.id); }}
              data-testid={`tab-${tab.id}`}>
              <span className="tab-mark"><img
                key={tab.favicon || tab.faviconFallback || (tab.url ? 'site-favicon' : 'new-tab')}
                src={tab.favicon || tab.faviconFallback || `${basePath}/favicon.png`}
                alt=""
                onError={(event) => {
                  const image = event.currentTarget;
                  const siteFallback = tab.faviconFallback || faviconFallbackFromUrl(tab.url);
                  if (siteFallback && image.src !== siteFallback && image.dataset.siteFallback !== 'true') {
                    image.dataset.siteFallback = 'true';
                    image.src = siteFallback;
                    return;
                  }
                  if (image.dataset.appFallback === 'true') {
                    image.style.visibility = 'hidden';
                    return;
                  }
                  image.dataset.appFallback = 'true';
                  image.src = `${basePath}/favicon.png`;
                }} /></span>
              <span className="tab-title">{tab.title}</span>
              {tabs.length > 1 && <span className="tab-close" role="button" aria-label={`Close ${tab.title}`} data-testid={`button-close-tab-${tab.id}`}
                onClick={(event) => { event.stopPropagation(); closeTab(tab.id); }}><X size={12} /></span>}
            </button>
          ))}
          <button className="chrome-icon add-tab" type="button" title="New tab" aria-label="New tab" data-testid="button-new-tab" onClick={addTab}><Plus size={16} /></button>
        </div>
        <div className="address-row">
          <div className="nav-controls">
            <button className="chrome-icon" type="button" title="Back" aria-label="Back" data-testid="button-back" disabled={!frames.current[activeTab?.id || '']}
              onClick={() => {
                if (!activeTab) return;
                delete chatgptUndefinedRecovery.current[activeTab.id];
                frames.current[activeTab.id]?.back();
              }}><ArrowLeft size={15} /></button>
            <button className="chrome-icon" type="button" title="Forward" aria-label="Forward" data-testid="button-forward" disabled={!frames.current[activeTab?.id || '']}
              onClick={() => {
                if (!activeTab) return;
                delete chatgptUndefinedRecovery.current[activeTab.id];
                frames.current[activeTab.id]?.forward();
              }}><ArrowRight size={15} /></button>
            <button className="chrome-icon" type="button" title="Reload" aria-label="Reload" data-testid="button-reload" disabled={!frames.current[activeTab?.id || '']}
              onClick={() => {
                if (!activeTab) return;
                delete chatgptUndefinedRecovery.current[activeTab.id];
                frames.current[activeTab.id]?.reload();
              }}><RefreshCw size={14} /></button>
          </div>
          <form className="address-form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (activeTab) navigateTab(activeTab.id, address); }}>
            <span className={`address-status${activeTab?.url ? ' has-url' : ''}`} aria-hidden="true" />
            <input id="address-input" type="text" placeholder="Search or enter URL..." spellCheck={false} aria-label="Search or enter URL"
              data-testid="input-address" value={address} onChange={(event) => setAddress(event.target.value)} onFocus={(event) => event.currentTarget.select()} />
            <button className={`chrome-icon address-favorite${currentPageIsBookmarked ? ' is-saved' : ''}`} type="button"
              title={currentPageIsBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              aria-label={currentPageIsBookmarked ? 'Remove bookmark for this page' : 'Bookmark this page'}
              data-testid="button-toggle-page-bookmark" disabled={!activeTab?.url} onClick={toggleActiveBookmark}>
              <Star size={15} fill={currentPageIsBookmarked ? 'currentColor' : 'none'} />
            </button>
            <button className="chrome-icon address-go" type="submit" title="Go" aria-label="Go" data-testid="button-address-go"><ArrowRight size={13} /></button>
          </form>
          {toolbarVisibility.moreOptions && <button ref={moreOptionsButtonRef} className={`chrome-icon more-options-trigger${moreOptionsOpen ? ' is-active' : ''}`} type="button" title="More options" aria-label="More options"
            aria-expanded={moreOptionsOpen} data-testid="button-more-options" onClick={toggleMoreOptions}>
            <ChevronDown size={17} strokeWidth={1.8} />
          </button>}
          {toolbarVisibility.extensions && <button ref={extensionsButtonRef} className="chrome-icon" type="button" title="Extensions" aria-label="Extensions"
            aria-expanded={extensionsPopupOpen} data-testid="button-extensions" onClick={toggleExtensionsPopup}>
            <ChromeExtensionsGlyph />
          </button>}
          <button className="chrome-icon" type="button" title="Settings" aria-label="Settings" data-testid="button-settings" onClick={() => { setMoviesPageOpen(false); setDrawer('settings'); }}><Settings2 size={15} /></button>
          <button className={`profile-trigger${signedIn && socialProfile.data?.avatarUrl ? ' has-avatar' : ''}`} type="button" title={signedIn ? 'Account and social' : 'Sign in or open social'} aria-label="Open account and social panel" data-testid="button-social-profile" onClick={() => setSocialOpen(true)}>
            {signedIn && socialProfile.data?.avatarUrl ? <img src={socialProfile.data.avatarUrl} alt="" /> : <UserRound size={15} />}
          </button>
        </div>
        <nav className="bookmarks-bar" aria-label="Bookmarks" data-testid="bookmark-bar">
          <div className="bookmark-items" data-testid="bookmark-list">
            {bookmarks.map((entry) => entry.type === 'folder' ? (
              <div className="bookmark-folder" key={entry.id} onClick={(event) => event.stopPropagation()}>
                <button className="bookmark-item" type="button" data-testid={`button-bookmark-folder-${entry.id}`}
                  onContextMenu={(event) => { event.preventDefault(); bookmarkAction(entry); }}
                  onClick={() => setOpenFolder(openFolder === entry.id ? null : entry.id)}>
                  <FolderPlus size={11} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />{entry.title}<ChevronDown size={11} style={{ display: 'inline', verticalAlign: '-2px', marginLeft: 4 }} />
                </button>
                {openFolder === entry.id && <div className="folder-dropdown" data-testid={`menu-folder-${entry.id}`}>
                  {(entry.children || []).length === 0 && <p className="folder-empty">Empty folder</p>}
                  {(entry.children || []).map((child) => <button className="folder-item" type="button" key={child.id} data-testid={`button-bookmark-${child.id}`}
                    onContextMenu={(event) => { event.preventDefault(); bookmarkAction(child, entry.id); }}
                    onClick={() => { if (child.url) navigateTab(activeTab.id, child.url); setOpenFolder(null); }}>{child.title}</button>)}
                  <div className="folder-menu-divider" />
                  <button className="folder-item folder-action" type="button" data-testid={`button-folder-add-current-${entry.id}`} onClick={() => { addBookmark(entry.id); setOpenFolder(null); }}>Add current page</button>
                  <button className="folder-item folder-action" type="button" data-testid={`button-folder-rename-${entry.id}`} onClick={() => openRenameBookmarkDialog(entry)}>Rename folder</button>
                  <button className="folder-item folder-action danger" type="button" data-testid={`button-folder-delete-${entry.id}`} onClick={() => openDeleteBookmarkDialog(entry)}>Delete folder</button>
                </div>}
              </div>
            ) : (
              <button className="bookmark-item" key={entry.id} type="button" title={entry.url || entry.title} data-testid={`button-bookmark-${entry.id}`}
                onContextMenu={(event) => { event.preventDefault(); bookmarkAction(entry); }}
                onClick={() => entry.url && navigateTab(activeTab.id, entry.url)}>{entry.title}</button>
            ))}
          </div>
          <button ref={folderCreateButtonRef} className="bookmark-create-folder" type="button" title="Create a bookmark folder"
            aria-label="Create a bookmark folder" data-testid="button-new-folder" onClick={openCreateFolderDialog}>
            <FolderPlus size={13} /><span>New folder</span>
          </button>
        </nav>
      </header>

      {moreOptionsOpen && (
        <section className="extensions-popover" ref={moreOptionsPopupRef} role="dialog" aria-label="More options" data-testid="panel-more-options">
          <div className="extensions-popover-header">
            <strong>More options</strong>
            <button className="chrome-icon" type="button" aria-label="Close More options" onClick={() => setMoreOptionsOpen(false)}><X size={15} /></button>
          </div>
          <div className="extensions-popover-list">
            {toolbarVisibility.movies && <button className="extension-shortcut" type="button" aria-label="Open Movies and Shows"
              aria-pressed={moviesPageOpen} data-testid="button-open-movies" onClick={openMoviesPage}>
              <span className="extension-shortcut-icon is-movies"><Film size={17} /></span>
              <span className="extension-shortcut-copy"><strong>Movies &amp; Shows</strong><small>Browse your movie and show sites</small></span>
              <ChevronRight size={15} />
            </button>}
            {toolbarVisibility.diagnostics && <button className="extension-shortcut" type="button"
              aria-label="Open proxy diagnostics" data-testid="button-diagnostics"
              onClick={() => { setMoviesPageOpen(false); setMoreOptionsOpen(false); setDrawer('diagnostics'); }}>
              <span className={`extension-shortcut-icon diagnostics-shortcut-icon${proxyDiagnostics.length ? ' has-diagnostics' : ''}`}>
                <Activity size={16} />
                {proxyDiagnostics.length > 0 && <span className="diagnostics-badge">{proxyDiagnostics.length > 9 ? '9+' : proxyDiagnostics.length}</span>}
              </span>
              <span className="extension-shortcut-copy"><strong>Proxy diagnostics</strong><small>{proxyDiagnostics.length ? `${proxyDiagnostics.length} recent request issues` : 'Recent request errors'}</small></span>
              <ChevronRight size={15} />
            </button>}
            {!toolbarVisibility.movies && !toolbarVisibility.diagnostics && <p className="extension-popover-empty">No extra options are enabled.</p>}
          </div>
        </section>
      )}

      {extensionsPopupOpen && (
        <section className="extensions-popover" ref={extensionsPopupRef} role="dialog" aria-label="Installed extensions" data-testid="panel-extensions-popover">
          <div className="extensions-popover-header">
            <strong>Extensions</strong>
            <button className="chrome-icon" type="button" aria-label="Close Extensions" onClick={() => setExtensionsPopupOpen(false)}><X size={15} /></button>
          </div>
          <div className="extensions-popover-list">
            {installedExtensions.map((id) => {
              const extension = EXTENSION_CATALOG.find((candidate) => candidate.id === id);
              if (!extension) return null;
              const spotify = id === 'spotify-mini-player';
              return (
                <button className="extension-shortcut" type="button" key={id}
                  aria-label={`Open ${extension.name}`} data-testid={`button-open-extension-${id}`}
                  onClick={spotify ? openSpotifyMiniPlayer : openDiscordMiniPanel}>
                  <span className={`extension-shortcut-icon${spotify ? ' is-spotify' : ' is-discord'}`}>
                    {spotify ? <Music2 size={17} /> : <MessageCircle size={17} />}
                  </span>
                  <span className="extension-shortcut-copy"><strong>{extension.name}</strong><small>{spotify ? 'Open mini-player' : 'Open Discord panel'}</small></span>
                  <ChevronRight size={15} />
                </button>
              );
            })}
            {installedExtensions.length === 0 && <p className="extension-popover-empty">No extensions installed yet.</p>}
          </div>
          <button className="extension-store-open" type="button" data-testid="button-open-extension-store" onClick={openExtensionStore}>
            Open Extension Store <ArrowUpRight size={14} />
          </button>
        </section>
      )}

      <main className="view-container" aria-live="polite" data-testid="browser-content">
        {tabs.map((tab) => (
          <section className={`tab-view${tab.id === activeTabId ? ' active' : ''}`} key={tab.id} data-testid={`panel-tab-${tab.id}`}>
            <div className="new-tab-page" hidden={!tab.home}>
              <div className="new-tab-inner">
                <div className="brand-mark" aria-hidden="true"><img src={`${basePath}/logo.png`} alt="" /></div>
                <div className="title-block">
                  <h1>TPG&apos;s Proxy Server!</h1>
                  <div className={`proxy-status${runtimeState === 'ready' ? ' is-ready' : runtimeState === 'error' ? ' is-error' : ''}`} data-testid="status-proxy-runtime">
                    <span className="status-dot" /><span className="status-label">{runtimeLabel}</span>
                  </div>
                  <p className="status-sub">ScramJet Ultra · compatibility diagnostics enabled</p>
                </div>
                <form className="home-search-form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); const input = event.currentTarget.elements.namedItem('home-search') as HTMLInputElement; navigateTab(tab.id, input.value); }}>
                  <Search aria-hidden="true" />
                  <input className="home-search-input" name="home-search" placeholder={`Search ${SEARCH_ENGINES.find((engine) => engine.url === searchEngine)?.label || 'Google'} or enter URL...`} spellCheck={false} aria-label="Search or enter URL" data-testid={`input-home-search-${tab.id}`} />
                  <button className="go-btn" type="submit" data-testid={`button-home-go-${tab.id}`}>Go</button>
                </form>
                <section className="quick-section">
                  <h2 className="section-label">Quick Links</h2>
                  <div className="links-grid">{renderSites(QUICK_LINKS, tab.id, 'quick')}</div>
                </section>
                <section className="quick-section">
                  <h2 className="section-label">TPG&apos;s Favs</h2>
                  <div className="links-grid">{renderSites(FAVORITES, tab.id, 'favorite')}</div>
                </section>
                <p className="home-footer">Created by ThatPumplinGuy <span>·</span> Made with Replit</p>
                <p className="usage-note">A proxy changes how requests are routed; it does not make browsing anonymous. Avoid entering sensitive credentials.</p>
              </div>
            </div>
            <iframe ref={(element) => { iframeRefs.current[tab.id] = element; }} className={`proxy-frame${tab.home ? '' : ' visible'}`} title="Proxied website" referrerPolicy="no-referrer" allow="fullscreen; picture-in-picture; encrypted-media" data-testid={`frame-proxy-${tab.id}`} />
          </section>
        ))}
        {moviesPageOpen && (
          <section className="movies-hub" aria-label="Movies and shows" data-testid="page-movies">
            <div className="movies-hub-topbar">
              <button className="movies-back-button" type="button" onClick={() => setMoviesPageOpen(false)} data-testid="button-movies-back">
                <ArrowLeft size={15} /> <span>Back to browser</span>
              </button>
            </div>
            <div className="movies-hub-content">
              <div className="movies-hub-heading">
                <span className="movies-hub-icon"><Film size={20} /></span>
                <div><h1>Movies &amp; Shows</h1><p>Your watch sites, together in one place.</p></div>
              </div>
              <div className="movie-site-grid" data-testid="grid-movie-sites">
                {MOVIE_SITES.map((site) => (
                  <button className="movie-site-tile" key={site.domain} type="button" title={site.name}
                    style={{ backgroundColor: site.accentColor }}
                    data-testid={`tile-movie-${site.domain}`}
                    onClick={() => activeTab && navigateTab(activeTab.id, site.url || `https://${site.domain}`)}>
                    <span className="movie-site-tile-icon">
                      <img
                        src={site.faviconUrl || `https://www.google.com/s2/favicons?domain=${encodeURIComponent(site.domain)}&sz=128`}
                        alt=""
                        data-testid={`favicon-movie-${site.domain}`}
                        onError={(event) => {
                          if (site.faviconFallbackUrl && event.currentTarget.dataset.fallback !== 'used') {
                            event.currentTarget.dataset.fallback = 'used';
                            event.currentTarget.src = site.faviconFallbackUrl;
                          }
                        }}
                      />
                    </span>
                    <strong>{site.name}</strong>
                  </button>
                ))}
              </div>
              <p className="movies-footer">
                If there options aren't the best, aren't working or just looking for more check out{' '}
                <a href="https://www.bestfreestreaming.org" onClick={(event) => {
                  event.preventDefault();
                  if (activeTab) navigateTab(activeTab.id, 'https://www.bestfreestreaming.org');
                }}>https://www.bestfreestreaming.org</a>!
              </p>
            </div>
          </section>
        )}
      </main>

      {(runtimeState !== 'ready' || frameError) && (
        <div className="runtime-banner" data-state={runtimeState === 'error' || frameError ? 'error' : 'starting'} role="status" data-testid="status-runtime-banner">
          {runtimeState === 'starting' && !frameError ? <LoaderCircle className="loading-pulse" size={13} /> : <Circle size={9} />}
          <strong>{runtimeState === 'error' || frameError ? 'Proxy unavailable' : 'Proxy starting'}</strong>
          <span>{frameError || runtimeMessage || (runtimeState === 'starting' ? 'Waiting for server bootstrap.' : 'Check the proxy server status.')}</span>
        </div>
      )}

      {drawer && <aside className="drawer" aria-label={drawer === 'settings' ? 'Settings' : drawer === 'extension-store' ? 'Extension Store' : 'Proxy diagnostics'} data-testid={`panel-${drawer}`}>
        <button className="drawer-overlay" type="button" aria-label="Close panel" data-testid="button-close-drawer-overlay" onClick={() => setDrawer(null)} />
        <div className={`drawer-content${drawer === 'extension-store' ? ' extension-store-drawer' : ''}`}>
          <div className="drawer-header"><h2>{drawer === 'settings' ? 'Settings' : drawer === 'extension-store' ? 'Extension Store' : 'Proxy Diagnostics'}</h2><button className="chrome-icon" type="button" aria-label="Close panel" data-testid="button-close-drawer" onClick={() => setDrawer(null)}><X size={17} /></button></div>
          {drawer === 'diagnostics' ? <>
            <p className="panel-copy">Recent request failures, upstream HTTP errors, and detected provider sign-in refusals. Only the site host, error type, and request type are shown; paths and query strings are not recorded.</p>
            {proxyDiagnostics.length === 0 ? (
              <div className="extension-note" data-testid="text-diagnostics-empty">
                No request errors have been captured. Security or anti-bot pages that return HTTP 200 may not appear here; detection is best-effort.
              </div>
            ) : (
              <div className="diagnostic-list" data-testid="list-proxy-diagnostics">
                {proxyDiagnostics.map((item, index) => (
                  <article className="diagnostic-item" key={item.key} data-testid={`item-proxy-diagnostic-${index}`}>
                    <div className="diagnostic-heading"><strong>{item.site}</strong><span>{item.code}</span></div>
                    <p>{item.message}</p>
                    <small>Tab {item.tabId} · {item.destination} · {new Date(item.lastSeen).toLocaleTimeString()} · {item.count}×</small>
                  </article>
                ))}
              </div>
            )}
            <button className="panel-link" type="button" data-testid="button-clear-diagnostics" disabled={proxyDiagnostics.length === 0} onClick={() => setProxyDiagnostics([])}>Clear diagnostics</button>
          </> : drawer === 'settings' ? <>
            <section className="settings-section">
              <h3>Search Engine</h3>
              <div className="engine-list">{SEARCH_ENGINES.map((engine) => <button key={engine.url} className={`engine-option${searchEngine === engine.url ? ' active' : ''}`} type="button" data-testid={`button-search-engine-${engine.label.toLowerCase()}`} onClick={() => setSearchEngine(engine.url)}>{engine.label}</button>)}</div>
            </section>
            <section className="settings-section">
              <h3>Toolbar and menu buttons</h3>
              <label className="setting-toggle-row">
                <span className="setting-toggle-copy"><strong>More options</strong><small>Show the V menu in the toolbar.</small></span>
                <input type="checkbox" role="switch" aria-label="Show More options button" checked={toolbarVisibility.moreOptions}
                  data-testid="input-toolbar-more-options" onChange={(event) => {
                    const visible = event.target.checked;
                    setToolbarVisibility((previous) => ({ ...previous, moreOptions: visible }));
                    if (!visible) setMoreOptionsOpen(false);
                  }} />
              </label>
              <label className="setting-toggle-row">
                <span className="setting-toggle-copy"><strong>Extensions</strong><small>Show the puzzle button in the toolbar.</small></span>
                <input type="checkbox" role="switch" aria-label="Show Extensions button" checked={toolbarVisibility.extensions}
                  data-testid="input-toolbar-extensions" onChange={(event) => {
                    const visible = event.target.checked;
                    setToolbarVisibility((previous) => ({ ...previous, extensions: visible }));
                    if (!visible) setExtensionsPopupOpen(false);
                  }} />
              </label>
              <label className="setting-toggle-row">
                <span className="setting-toggle-copy"><strong>Movies &amp; Shows</strong><small>Show this option inside the More menu.</small></span>
                <input type="checkbox" role="switch" aria-label="Show Movies and Shows button" checked={toolbarVisibility.movies}
                  data-testid="input-toolbar-movies" onChange={(event) => {
                    const visible = event.target.checked;
                    setToolbarVisibility((previous) => ({ ...previous, movies: visible }));
                    if (!visible) setMoviesPageOpen(false);
                  }} />
              </label>
              <label className="setting-toggle-row">
                <span className="setting-toggle-copy"><strong>Proxy diagnostics</strong><small>Show recent request diagnostics inside the More menu.</small></span>
                <input type="checkbox" role="switch" aria-label="Show Proxy Diagnostics in More options" checked={toolbarVisibility.diagnostics}
                  data-testid="input-extension-diagnostics" onChange={(event) => setToolbarVisibility((previous) => ({ ...previous, diagnostics: event.target.checked }))} />
              </label>
              <p className="setting-note">Settings and Profile remain available.</p>
            </section>
            <section className="settings-section">
              <h3>Privacy &amp; Media</h3>
              <label className="setting-toggle-row">
                <span className="setting-toggle-copy">
                  <strong>Block known ads</strong>
                  <small id="text-ad-block-description">Filters a small list of ad requests on pages opened here. Some sites may need this off.</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="Block known ads on proxied pages"
                  aria-describedby="text-ad-block-description"
                  checked={adBlockEnabled}
                  data-testid="input-ad-block-enabled"
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    adBlockEnabledRef.current = enabled;
                    setAdBlockEnabled(enabled);
                    saveAdBlockEnabled(enabled);
                  }}
                />
              </label>
              <p className="setting-note" data-testid="text-ad-block-scope">This setting only affects pages loaded in ScramJet Ultra. Video and login hosts are kept out of the built-in block list.</p>
            </section>
            <section className="settings-section">
              <h3>Accent Color</h3>
              <label className="color-setting"><span>Interface accent</span><input type="color" value={accent} aria-label="Interface accent color" data-testid="input-accent-color" onChange={(event) => setAccent(event.target.value)} /></label>
            </section>
            <AccountDataSettings
              bookmarks={bookmarks}
              setBookmarks={setBookmarks}
              signedIn={signedIn}
              userId={user?.id}
              bookmarkSync={bookmarkSync}
            />
            <section className="settings-section">
              <h3>Bookmarks</h3>
              <div className="settings-row"><span>Saved items</span><strong data-testid="text-bookmark-count">{bookmarks.length}</strong></div>
              <button className="danger-btn" type="button" data-testid="button-clear-bookmarks" onClick={() => { if (window.confirm('Clear all saved bookmarks on this browser? When cloud sync is enabled, this removal will sync to your account.')) setBookmarks([]); }}>Clear all bookmarks</button>
            </section>
            <section className="settings-section">
              <h3>Proxy Runtime</h3>
              <p className="runtime-detail" data-testid="text-runtime-detail">{detail}{proxyQuery.data?.transport ? ` Transport: ${proxyQuery.data.transport}.` : ''}</p>
            </section>
            <section className="settings-section">
              <h3>About</h3>
              <div className="about-card"><strong>TPG&apos;s Proxy Server!</strong><span>Created by ThatPumplinGuy</span><span>Powered by Scramjet</span></div>
            </section>
          </> : <ExtensionStore installedExtensions={installedExtensions} onToggleInstalled={toggleInstalledExtension} />}
        </div>
      </aside>}
      {discordMiniPanelOpen && (
        <aside className="discord-mini-panel" ref={discordMiniPanelRef} role="region" aria-label="Discord mini panel" data-testid="panel-discord-mini">
          <div className="mini-panel-header">
            <div className="mini-panel-title"><MessageCircle size={16} /><strong>Discord</strong></div>
            <button className="chrome-icon" type="button" title="Close Discord panel" aria-label="Close Discord panel" onClick={() => setDiscordMiniPanelOpen(false)}><X size={15} /></button>
          </div>
          <p>
            Discord&apos;s server widget is a public server preview, not a signed-in chat client.
            Activities run inside Discord rather than embedding Discord in another site, so this panel
            cannot show your DMs or authenticated chats.
          </p>
          <div className="discord-doc-links">
            <a href="https://docs.discord.com/developers/resources/guild.md#guild-widget-object" target="_blank" rel="noopener noreferrer">
              Server widget details
            </a>
            <a href="https://docs.discord.com/developers/activities/overview.md" target="_blank" rel="noopener noreferrer">
              How Discord Activities work
            </a>
          </div>
          <p className="discord-tab-note">Discord opens in a new proxy tab; this page stays open.</p>
          <button className="discord-open-button" type="button" data-testid="button-discord-open-tab" onClick={launchDiscord}>
            Open Discord in a new tab <ArrowUpRight size={14} />
          </button>
        </aside>
      )}
      {spotifyPlayerInitialized && (
        <aside className={`spotify-mini-player${spotifyMiniPlayerOpen ? '' : ' is-hidden'}`} ref={spotifyPlayerPopupRef}
          role="region" aria-label="Spotify mini-player" aria-hidden={!spotifyMiniPlayerOpen} data-testid="panel-spotify-mini-player">
          <div className="spotify-mini-player-header">
            <div className="spotify-mini-player-title"><Music2 size={16} /><strong>Spotify mini-player</strong></div>
            <div className="mini-player-actions">
              <button className="chrome-icon mini-player-stop" type="button" title="Stop playback" aria-label="Stop Spotify playback" data-testid="button-stop-spotify-mini-player" onClick={stopSpotifyPlayer}><Square size={13} /></button>
              <button className="chrome-icon" type="button" title="Hide Spotify mini-player" aria-label="Hide Spotify mini-player" data-testid="button-close-spotify-mini-player" onClick={() => setSpotifyMiniPlayerOpen(false)}><X size={16} /></button>
            </div>
          </div>
          <iframe
            className="spotify-mini-player-frame"
            title="Spotify player"
            src={spotifyEmbedUrlFromUrl(spotifyPlayerSource) || spotifyEmbedUrlFromUrl(DEFAULT_SPOTIFY_ITEM_URL) || ''}
            allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            tabIndex={spotifyMiniPlayerOpen ? 0 : -1}
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <form className="spotify-link-form" onSubmit={submitSpotifyLink} aria-hidden={!spotifyMiniPlayerOpen}>
            <label className="visually-hidden" htmlFor="spotify-link-input">Spotify track, album, or playlist link</label>
            <input id="spotify-link-input" type="url" inputMode="url" autoComplete="off" placeholder="Paste a Spotify link"
              aria-label="Spotify track, album, or playlist link" data-testid="input-spotify-link"
              tabIndex={spotifyMiniPlayerOpen ? 0 : -1} value={spotifyLinkDraft} onChange={(event) => setSpotifyLinkDraft(event.target.value)} />
            <button className="chrome-icon" type="submit" title="Load Spotify link" aria-label="Load Spotify link" tabIndex={spotifyMiniPlayerOpen ? 0 : -1} data-testid="button-load-spotify-link"><ArrowRight size={14} /></button>
          </form>
          {spotifyMiniPlayerOpen && spotifyLinkError && <p className="spotify-link-error" role="alert" data-testid="text-spotify-link-error">{spotifyLinkError}</p>}
        </aside>
      )}
      {socialOpen && <SocialPanel signedIn={signedIn} onClose={() => setSocialOpen(false)} onNavigate={(path) => { setSocialOpen(false); setLocation(path); }} onSignOut={signOut} notificationTarget={notificationTarget ?? undefined} />}
      {folderDialog && (
        <div className="folder-dialog-backdrop" role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closeFolderDialog(); }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              closeFolderDialog();
            } else if (event.key === 'Tab') {
              const focusable = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)');
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }
          }}>
          <section className="folder-dialog" role="dialog" aria-modal="true" aria-labelledby="folder-dialog-title" aria-describedby="folder-dialog-description" data-testid="dialog-bookmark">
            <div className="folder-dialog-heading">
              <h2 id="folder-dialog-title">
                {folderDialog.mode === 'create' ? 'New bookmark folder'
                  : folderDialog.mode === 'actions' ? 'Bookmark options'
                  : folderDialog.mode === 'rename' ? `Rename ${folderDialog.entryType === 'folder' ? 'folder' : 'bookmark'}`
                  : `Remove ${folderDialog.entryType === 'folder' ? 'folder' : 'bookmark'}?`}
              </h2>
              <p id="folder-dialog-description">
                {folderDialog.mode === 'create' || folderDialog.mode === 'rename'
                  ? 'Choose a name that is easy to recognize.'
                  : folderDialog.mode === 'actions'
                    ? `Choose what to do with “${folderDialog.title}”.`
                    : folderDialog.entryType === 'folder'
                      ? `Delete “${folderDialog.title}” and its saved pages?`
                      : `Remove “${folderDialog.title}” from bookmarks?`}
              </p>
            </div>
            {folderDialog.mode === 'actions' ? (
              <div className="folder-dialog-actions">
                <button className="folder-dialog-secondary" type="button" data-testid="button-cancel-folder" onClick={closeFolderDialog}>Cancel</button>
                <button className="folder-dialog-secondary" type="button" data-testid="button-rename-bookmark-action" onClick={() => chooseBookmarkAction('rename')}>Rename</button>
                <button className="folder-dialog-danger" type="button" data-testid="button-remove-bookmark-action" onClick={() => chooseBookmarkAction('delete')}>Remove</button>
              </div>
            ) : folderDialog.mode === 'delete' ? (
              <div className="folder-dialog-actions">
                <button className="folder-dialog-secondary" type="button" data-testid="button-cancel-folder" onClick={closeFolderDialog}>Cancel</button>
                <button className="folder-dialog-danger" type="button" data-testid="button-confirm-delete-bookmark" autoFocus onClick={confirmBookmarkDeletion}>
                  {folderDialog.entryType === 'folder' ? 'Delete folder' : 'Remove bookmark'}
                </button>
              </div>
            ) : (
              <form onSubmit={submitFolderDialog}>
                <label className="folder-dialog-label" htmlFor="bookmark-name-input">
                  {folderDialog.mode === 'create' || folderDialog.entryType === 'folder' ? 'Folder name' : 'Bookmark name'}
                </label>
                <input id="bookmark-name-input" className="folder-dialog-input" autoFocus required maxLength={60}
                  data-testid="input-bookmark-name" value={folderNameDraft} onChange={(event) => setFolderNameDraft(event.target.value)}
                  placeholder="e.g. Favorites" />
                <div className="folder-dialog-actions">
                  <button className="folder-dialog-secondary" type="button" data-testid="button-cancel-folder" onClick={closeFolderDialog}>Cancel</button>
                  <button className="folder-dialog-primary" type="submit" data-testid="button-submit-folder" disabled={!folderNameDraft.trim()}>
                    {folderDialog.mode === 'create' ? 'Create folder' : 'Save changes'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const client = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== userId) {
        client.clear();
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, client]);

  return null;
}

function ClerkAuthBridge({ children }: { children: ReactNode }) {
  const { isSignedIn, user } = useUser();
  const { signOut } = useClerk();
  const authState = useMemo<BrowserAuthState>(() => ({
    isSignedIn: Boolean(isSignedIn),
    user: user ?? null,
    signOut: () => signOut({ redirectUrl: `${window.location.origin}${import.meta.env.BASE_URL}` }),
  }), [isSignedIn, signOut, user]);

  return <BrowserAuthContext.Provider value={authState}>{children}</BrowserAuthContext.Provider>;
}

function AppRoutes({ authEnabled }: { authEnabled: boolean }) {
  const [, setLocation] = useLocation();
  return (
    <QueryClientProvider client={queryClient}>
      {authEnabled && <ClerkQueryClientCacheInvalidator />}
      <TooltipProvider>
        <ErrorBoundary resetKey="/">
          <Switch>
            <Route path="/sign-in/*?">
              <AccountPage mode="sign-in" onNavigate={setLocation} authEnabled={authEnabled} />
            </Route>
            <Route path="/sign-up/*?">
              <AccountPage mode="sign-up" onNavigate={setLocation} authEnabled={authEnabled} />
            </Route>
            <Route path="/" component={ProxyBrowser} />
            <Route component={ProxyBrowser} />
          </Switch>
        </ErrorBoundary>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();
  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: 'Welcome back',
            subtitle: 'Sign in to access your account',
          },
        },
        signUp: {
          start: {
            title: 'Create your account',
            subtitle: 'Set up a profile to find friends and start private conversations.',
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <ClerkAuthBridge>
        <AppRoutes authEnabled />
      </ClerkAuthBridge>
    </ClerkProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      {clerkPubKey
        ? <ClerkProviderWithRoutes />
        : (
          <BrowserAuthContext.Provider value={{ isSignedIn: false, user: null, signOut: async () => {} }}>
            <AppRoutes authEnabled={false} />
          </BrowserAuthContext.Provider>
        )}
    </WouterRouter>
  );
}

export default App;
