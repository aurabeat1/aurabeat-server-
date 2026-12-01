import type { Config } from '../config.js';
import type { QobuzProvider } from '../types.js';
import { StubQobuzProvider } from './stub.js';
import { HttpQobuzProvider } from './http.js';
import { QobuzDlProvider } from './qobuzdl.js';
import { LastBabeProvider } from './lastbabe.js';
import { RacingProvider, createRacingProvider } from './racing.js';
import { MonochromeProvider } from './monochrome.js';
import { RemoteAddonProvider } from './remote-addon.js';
import { InstableProvider } from './instable.js';
import { QobuzDirectProvider } from './qobuz-direct.js';
import { TidalProvider } from './tidal.js';
import { createCatalogProviders, createCatalogProviderById, toCatalogDynamicSources } from './registry.js';

export { createCatalogProviders, createCatalogProviderById, toCatalogDynamicSources };

export type IsolatedSource = 'qobuzdl' | 'lastbabe' | 'monochrome' | 'deezer' | 'eljohnzc' | 'instable' | 'qobuz' | 'tidal';

export function createProvider(config: Config): RacingProvider | QobuzProvider {
  if (config.provider === 'tidal') return new TidalProvider(config);
  if (config.provider === 'qobuz') return new QobuzDirectProvider(config);
  if (config.provider === 'qobuzdl') return new QobuzDlProvider(config);
  if (config.provider === 'multi') {
    const qobuzDirect = new QobuzDirectProvider(config);
    const tidal = new TidalProvider(config);
    return new RacingProvider([
      { id: 'tidal', name: 'Tidal Direct API', type: 'built-in', baseUrl: config.tidalApiBaseUrl, provider: tidal, enabled: tidal.isConfigured, atmosSelectionSupported: true, forwardsAtmosQuery: true },
      { id: 'qobuz', name: 'Qobuz Direct API', type: 'built-in', baseUrl: config.qobuzDirectBaseUrl, provider: qobuzDirect, enabled: qobuzDirect.isConfigured, atmosSelectionSupported: false },
      { id: 'instable', name: 'Arcod Lossless Source', type: 'built-in', baseUrl: config.instableBaseUrl ?? 'https://arcod.xyz', provider: new InstableProvider(config), enabled: true, atmosSelectionSupported: false },
      { id: 'monochrome', name: 'Monochrome Lossless Core', type: 'built-in', baseUrl: config.monochromeBaseUrl ?? 'https://tracks.monochrome.st', provider: new MonochromeProvider(config), enabled: true, atmosSelectionSupported: false },
      ...(config.enablePublicCatalogRacing ? toCatalogDynamicSources(config) : []),
    ]);
  }
  if (config.provider === 'http') return new HttpQobuzProvider(config);
  return new StubQobuzProvider();
}

export function createSourceProvider(config: Config, source: IsolatedSource): QobuzProvider {
  if (source === 'qobuzdl') return new QobuzDlProvider({ ...config, apiBaseUrl: config.apiBaseUrl ?? 'https://qobuz-dll.foreyou.workers.dev' });
  if (source === 'monochrome') return new MonochromeProvider(config);
  if (source === 'deezer') return new RemoteAddonProvider(config);
  if (source === 'eljohnzc') return new RemoteAddonProvider(config, config.eljohnzcBaseUrl);
  if (source === 'instable') return new InstableProvider(config);
  if (source === 'qobuz') return new QobuzDirectProvider(config);
  if (source === 'tidal') return new TidalProvider(config);
  return new LastBabeProvider(config);
}
