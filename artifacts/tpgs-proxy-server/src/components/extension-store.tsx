import { useMemo, useState } from 'react';
import { MessageCircle, Music2, Search } from 'lucide-react';

export const EXTENSIONS_STORAGE_KEY = 'tpgs_installed_extensions_v1';

export const EXTENSION_CATALOG = [
  {
    id: 'spotify-mini-player',
    name: 'Spotify Mini Player',
    category: 'Music',
    description: 'Keep Spotify in a small floating player while you browse.',
  },
  {
    id: 'discord-mini-panel',
    name: 'Discord Mini Panel',
    category: 'Communication',
    description: 'A Discord launcher; public server widgets do not provide authenticated chat.',
  },
] as const;

export type ExtensionId = (typeof EXTENSION_CATALOG)[number]['id'];

const DEFAULT_INSTALLED_EXTENSIONS: ExtensionId[] = ['spotify-mini-player'];

export function loadInstalledExtensions(): ExtensionId[] {
  try {
    const saved = localStorage.getItem(EXTENSIONS_STORAGE_KEY);
    if (saved === null) return DEFAULT_INSTALLED_EXTENSIONS;
    const value: unknown = JSON.parse(saved);
    if (!Array.isArray(value)) return DEFAULT_INSTALLED_EXTENSIONS;
    return [...new Set(value.filter((id): id is ExtensionId =>
      typeof id === 'string' && EXTENSION_CATALOG.some((extension) => extension.id === id)))];
  } catch {
    return DEFAULT_INSTALLED_EXTENSIONS;
  }
}

type ExtensionStoreProps = {
  installedExtensions: ExtensionId[];
  onToggleInstalled: (id: ExtensionId) => void;
};

export function ExtensionStore({ installedExtensions, onToggleInstalled }: ExtensionStoreProps) {
  const [search, setSearch] = useState('');
  const visibleExtensions = useMemo(() => {
    const query = search.trim().toLowerCase();
    return EXTENSION_CATALOG.filter((extension) =>
      !query || `${extension.name} ${extension.category} ${extension.description}`.toLowerCase().includes(query));
  }, [search]);

  return (
    <div className="extension-store">
      <p className="extension-store-intro">Discover built-in tools made for this proxy. Installing enables a tool here; it does not install Chrome code.</p>
      <label className="extension-store-search">
        <Search size={15} aria-hidden="true" />
        <span className="visually-hidden">Search the extension store</span>
        <input
          type="search"
          placeholder="Search extensions"
          aria-label="Search extensions"
          data-testid="input-extension-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <div className="extension-store-results" data-testid="list-extension-catalog">
        {visibleExtensions.map((extension) => {
          const installed = installedExtensions.includes(extension.id);
          return (
            <article className="extension-store-card" key={extension.id} data-testid={`card-extension-${extension.id}`}>
              <div className={`extension-store-icon ${extension.id === 'spotify-mini-player' ? 'is-spotify' : 'is-discord'}`}>
                {extension.id === 'spotify-mini-player' ? <Music2 size={19} /> : <MessageCircle size={19} />}
              </div>
              <div className="extension-store-copy">
                <div className="extension-store-title-row">
                  <h3>{extension.name}</h3>
                  {installed && <span className="extension-installed-badge">Installed</span>}
                </div>
                <span className="extension-store-category">{extension.category}</span>
                <p>{extension.description}</p>
              </div>
              <button
                className={`extension-store-action${installed ? ' is-installed' : ''}`}
                type="button"
                aria-pressed={installed}
                aria-label={`${installed ? 'Remove' : 'Install'} ${extension.name}`}
                data-testid={`button-extension-${installed ? 'remove' : 'install'}-${extension.id}`}
                onClick={() => onToggleInstalled(extension.id)}
              >
                {installed ? 'Remove' : 'Install'}
              </button>
            </article>
          );
        })}
        {visibleExtensions.length === 0 && <p className="extension-store-empty">No extensions match that search.</p>}
      </div>
    </div>
  );
}
