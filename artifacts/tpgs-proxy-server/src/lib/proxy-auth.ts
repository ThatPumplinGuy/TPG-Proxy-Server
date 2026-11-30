const AUTH_PROVIDER_DOMAINS = [
  "google.com",
  "microsoftonline.com",
  "live.com",
  "discord.com",
  "spotify.com",
  "proton.me",
  "protonmail.com",
  "openai.com",
  "fandom.com",
];

const AUTH_ENTRY_SUBDOMAINS = /^(?:accounts|auth|login|signin|sso)\./i;
const GOOGLE_AUTH_HOSTS = new Set(["accounts.google.com", "auth.google.com"]);

export function isGoogleAuthHost(value: string): boolean {
  try {
    const host = value.includes("://")
      ? new URL(value).hostname.toLowerCase()
      : value.toLowerCase().replace(/\.$/, "");
    return GOOGLE_AUTH_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isAuthFlowUrl(value: string, base: string): boolean {
  try {
    const url = new URL(value, base);
    const host = url.hostname.toLowerCase();
    const knownAuthHost = AUTH_PROVIDER_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    );
    const oauthParameters = url.searchParams.has("client_id")
      && (url.searchParams.has("redirect_uri") || url.searchParams.has("response_type"));
    const authPath = /(?:oauth|authoriz|sign[-_]?in|log[-_]?in|sso)/i.test(url.pathname);
    const providerEntryPoint = knownAuthHost && AUTH_ENTRY_SUBDOMAINS.test(host);

    return oauthParameters || providerEntryPoint || (knownAuthHost && authPath);
  } catch {
    return false;
  }
}
