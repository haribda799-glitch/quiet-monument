import { validateManifest, type RelicManifest } from '@quiet-monument/crypto-core';
import northernPierPhotoUrl from '../assets/example/northern-pier.jpg';
import portraitPhotoUrl from '../assets/example/portrait.jpg';
import workbenchPhotoUrl from '../assets/example/workbench.jpg';

export interface OwnershipDeedMetadata {
  archiveNumber: string;
  keeperDisplay: string;
  statusLabel: string;
  dualArchivingLabel: string;
  primaryUri: string;
  primaryGatewayUrl?: string;
  mirrorUri: string;
  contentHash: `0x${string}`;
  registryRelicId: string;
  networkLabel: string;
  registryAddress?: `0x${string}`;
  registryExplorerUrl?: string;
  loadedFrom?: 'primary' | 'mirror';
}

/**
 * Generates a gentle 6-second warm harmonic WAV data URL so the example Voice Note
 * plays cleanly offline with zero external audio fetches.
 */
function createExampleVoiceWavDataUrl(durationSec = 6): string {
  const sampleRate = 8000;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  // Soft warm acoustic chord envelope (D3, A3, F#4)
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.8);
    const release = Math.min(1, Math.max(0, (durationSec - t) / 1.4));
    const envelope = attack * release * 0.12;
    const tone =
      0.55 * Math.sin(2 * Math.PI * 146.83 * t) +
      0.3 * Math.sin(2 * Math.PI * 220.0 * t) +
      0.15 * Math.sin(2 * Math.PI * 293.66 * t);
    const sample = Math.max(-1, Math.min(1, tone * envelope));
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  const base64 =
    typeof globalThis.btoa === 'function' ? globalThis.btoa(binary) : '';
  return `data:audio/wav;base64,${base64}`;
}

export const EXAMPLE_VOICE_WAV_URL = createExampleVoiceWavDataUrl(6);

const SAMPLE_SHA256 = 'a'.repeat(64);

export const EXAMPLE_RELIC_MANIFEST: RelicManifest = validateManifest({
  schema_version: '1.0',
  relic_meta: {
    edition: 1,
    created_at_iso: '2026-05-14T09:30:00.000Z',
    language: 'en',
  },
  core: {
    full_name: 'Arthur Mercer',
    birth_date_display: '1941',
    death_date_display: '2018',
    birth_mmdd: '05-14',
    death_mmdd: '11-03',
    note: 'He knew how to listen to the sea and fix any watch.',
    portrait: {
      original_path: 'media/arthur-mercer-portrait.jpg',
      mime: 'image/jpeg',
      sha256: SAMPLE_SHA256,
    },
    voice: {
      original_path: 'media/arthur-mercer-voice.wav',
      duration_sec: 6,
      transcript: 'Listen closely — you can hear the wind coming across the harbor before sunrise.',
      mime: 'audio/wav',
      sha256: SAMPLE_SHA256,
    },
  },
  stories: [
    {
      id: 'story-north',
      period_display: 'Late 1960s',
      title: 'First Expedition to the North',
      text: 'Arthur spent three winters aboard coastal hydrographic vessels, mapping quiet inlets where fog lingered until noon. In the evenings he kept a small brass compass beside his bunk and wrote letters home to Clara on thin telegraph paper, always noting the color of the water before a storm.',
    },
    {
      id: 'story-watchmaker',
      period_display: 'Mid-1980s',
      title: "The Watchmaker's Table",
      text: 'Every Sunday morning the kitchen table became a quiet workshop. Neighbors brought stopped pocket watches and heirloom clocks, and Arthur would listen to each movement with patience before touching a single screw.',
    },
  ],
  photos: [
    {
      id: 'photo-pier',
      date_display: 'Autumn 1978',
      people: 'Northern Pier',
      story: 'Calm afternoon by the wooden pier after the coastal survey vessel returned to harbor.',
      original_path: 'media/photos/northern-pier-1978.jpg',
      mime: 'image/jpeg',
      sha256: SAMPLE_SHA256,
    },
    {
      id: 'photo-workbench',
      date_display: 'May 1986',
      people: 'The Workbench',
      story: 'Arthur’s brass loupe, open pocket watch movement, and cedar box of mainsprings in the morning light.',
      original_path: 'media/photos/workbench-1986.jpg',
      mime: 'image/jpeg',
      sha256: SAMPLE_SHA256,
    },
  ],
  links: [
    {
      id: 'link-hydrography',
      label: 'Family Maritime & Horology Collection Notes',
      url: 'https://quietmonument.example/collection/mercer-notes',
    },
  ],
  extensions_v2: {
    inner_circle: [],
    time_capsules: [],
  },
});

export const EXAMPLE_MEDIA_URLS: Record<string, string> = {
  'media/arthur-mercer-portrait.jpg': portraitPhotoUrl,
  'media/arthur-mercer-voice.wav': EXAMPLE_VOICE_WAV_URL,
  'media/photos/northern-pier-1978.jpg': northernPierPhotoUrl,
  'media/photos/workbench-1986.jpg': workbenchPhotoUrl,
};

export const EXAMPLE_OWNERSHIP_DEED: OwnershipDeedMetadata = {
  archiveNumber: '001',
  keeperDisplay: 'Clara Mercer',
  statusLabel: 'Sealed Archive',
  dualArchivingLabel: 'Dual Permanent Archiving Verified',
  primaryUri: 'ar://ExampleMercerArchive001PermanentRecord',
  mirrorUri: '0g://ExampleMercerMirror001PermanentRecord',
  contentHash: `0x${'a'.repeat(64)}`,
  registryRelicId: '1',
  networkLabel: 'Base Sepolia Demonstration Record',
};
