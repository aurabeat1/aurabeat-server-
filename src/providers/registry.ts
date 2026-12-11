import type { Config } from '../config.js';
import type { ProviderCapabilities } from '../types.js';
import type { BasePublicProvider } from './universal-adapter.js';
import type { DynamicSource } from './racing.js';
import { ArchiveOrgProvider } from './catalog/archive-org.js';
import { RelistenProvider } from './catalog/relisten.js';
import { PhishInProvider } from './catalog/phishin.js';
import { WikimediaCommonsProvider } from './catalog/wikimedia.js';
import { CcMixterProvider } from './catalog/ccmixter.js';
import { LocAudioProvider } from './catalog/loc-audio.js';
import { OpenOpusMusopenProvider } from './catalog/openopus-musopen.js';
import { AudiusProvider } from './catalog/audius.js';
import { RadioBrowserProvider } from './catalog/radio-browser.js';
import { SomaFmProvider } from './catalog/somafm.js';
import { HearthisProvider } from './catalog/hearthis.js';
import { XiphIcecastProvider } from './catalog/xiph-icecast.js';
import { InvidiousProvider } from './catalog/invidious.js';
import { PipedProvider } from './catalog/piped.js';
import { JamendoProvider } from './catalog/jamendo.js';
import { FreesoundProvider } from './catalog/freesound.js';
import { PodcastIndexProvider } from './catalog/podcast-index.js';
import { EuropeanaProvider } from './catalog/europeana.js';
import { SoundCloudProvider } from './catalog/soundcloud.js';
import { FunkwhaleProvider } from './catalog/funkwhale.js';
import { PeerTubeProvider } from './catalog/peertube.js';
import { JellyfinProvider } from './catalog/jellyfin.js';
import { EmbyProvider } from './catalog/emby.js';
import { PlexProvider } from './catalog/plex.js';
import { OpenSubsonicProvider } from './catalog/opensubsonic.js';
import { AmpacheProvider } from './catalog/ampache.js';
import { AtmosTestVectorsProvider } from './catalog/atmos-test-vectors.js';

export interface CatalogEntry {
  id: string;
  provider: BasePublicProvider;
  capabilities: ProviderCapabilities;
  enabled: boolean;
  configured: boolean;
}

export function createCatalogProviders(config: Config, fetchImpl?: typeof fetch): CatalogEntry[] {
  const instances: BasePublicProvider[] = [
    new ArchiveOrgProvider(config, fetchImpl),
    new RelistenProvider(config, fetchImpl),
    new PhishInProvider(config, fetchImpl),
    new WikimediaCommonsProvider(config, fetchImpl),
    new CcMixterProvider(config, fetchImpl),
    new LocAudioProvider(config, fetchImpl),
    new OpenOpusMusopenProvider(config, fetchImpl),
    new AudiusProvider(config, fetchImpl),
    new RadioBrowserProvider(config, fetchImpl),
    new SomaFmProvider(config, fetchImpl),
    new HearthisProvider(config, fetchImpl),
    new XiphIcecastProvider(config, fetchImpl),
    new InvidiousProvider(config, fetchImpl),
    new PipedProvider(config, fetchImpl),
    new JamendoProvider(config, fetchImpl),
    new FreesoundProvider(config, fetchImpl),
    new PodcastIndexProvider(config, fetchImpl),
    new EuropeanaProvider(config, fetchImpl),
    new SoundCloudProvider(config, fetchImpl),
    new FunkwhaleProvider(config, fetchImpl),
    new PeerTubeProvider(config, fetchImpl),
    new JellyfinProvider(config, fetchImpl),
    new EmbyProvider(config, fetchImpl),
    new PlexProvider(config, fetchImpl),
    new OpenSubsonicProvider(config, fetchImpl),
    new AmpacheProvider(config, fetchImpl),
    new AtmosTestVectorsProvider(config, fetchImpl),
  ];

  return instances.map(provider => {
    const capabilities = provider.getCapabilities();
    const flag = config.providerFlags[capabilities.id];
    const configured = provider.isConfigured;
    const enabled = (flag ?? capabilities.enabledByDefault) && configured;
    return {
      id: capabilities.id,
      provider,
      capabilities,
      enabled,
      configured,
    };
  });
}

export function createCatalogProviderById(
  config: Config,
  id: string,
  fetchImpl?: typeof fetch,
): BasePublicProvider | undefined {
  return createCatalogProviders(config, fetchImpl).find(e => e.id === id)?.provider;
}

export function toCatalogDynamicSources(config: Config, fetchImpl?: typeof fetch): DynamicSource[] {
  return createCatalogProviders(config, fetchImpl)
    .filter(e => e.enabled && e.capabilities.category !== 'test-vector')
    .map(e => ({
      id: e.id,
      name: e.capabilities.name,
      type: 'built-in' as const,
      enabled: true,
      atmosSelectionSupported: e.capabilities.eac3Support === 'joc',
      forwardsAtmosQuery: e.capabilities.eac3Support === 'joc',
      provider: e.provider,
    }));
}
