import { validateManifest, type RelicManifest } from '@quiet-monument/crypto-core';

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

function encodeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Self-contained archival 35mm-style portrait illustration for Ivan Petrovich Sokolov.
 * Ensures crisp offline rendering without relying on external CDN image hosts.
 */
const EXAMPLE_PORTRAIT_SVG = encodeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600" viewBox="0 0 480 600" fill="none">
  <defs>
    <linearGradient id="filmBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#E8DFCF"/>
      <stop offset="55%" stop-color="#DFD3BE"/>
      <stop offset="100%" stop-color="#C9B99F"/>
    </linearGradient>
    <radialGradient id="sunWash" cx="78%" cy="18%" r="58%">
      <stop offset="0%" stop-color="#F6DFB1" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#E8DFCF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="coatGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4A4A44"/>
      <stop offset="100%" stop-color="#2E2D29"/>
    </linearGradient>
  </defs>
  <rect width="480" height="600" fill="url(#filmBg)"/>
  <rect width="480" height="600" fill="url(#sunWash)"/>
  <!-- Horizon & coastal lighthouse silhouette -->
  <path d="M0 398 Q140 388 265 402 T480 395 L480 600 L0 600 Z" fill="#C7BCA6" opacity="0.55"/>
  <path d="M78 395 L88 282 L104 282 L114 395 Z" fill="#9D9381" opacity="0.45"/>
  <circle cx="96" cy="276" r="10" fill="#E8C688" opacity="0.55"/>
  <!-- Shoulders & wool overcoat -->
  <path d="M88 600 C102 486 142 442 240 442 C338 442 378 486 392 600 Z" fill="url(#coatGrad)"/>
  <path d="M196 444 L240 508 L284 444" fill="#EAE2D2"/>
  <path d="M210 446 L240 494 L270 446" stroke="#8E7E67" stroke-width="2" fill="none"/>
  <!-- Neck & warm face -->
  <rect x="216" y="388" width="48" height="64" rx="18" fill="#D4AE8C"/>
  <ellipse cx="240" cy="296" rx="78" ry="98" fill="#DFBC9B"/>
  <!-- Silver hair & beard -->
  <path d="M162 280 C160 202 204 176 242 178 C288 180 320 212 318 278 C306 238 276 222 240 224 C204 226 176 244 162 280 Z" fill="#CFC8BC"/>
  <path d="M174 328 C178 378 206 408 240 408 C274 408 302 378 306 328 C290 356 268 370 240 370 C212 370 190 356 174 328 Z" fill="#D4CEC2" opacity="0.88"/>
  <!-- Gentle expression lines -->
  <path d="M194 274 Q208 267 222 273" stroke="#7A6A58" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M258 273 Q272 267 286 274" stroke="#7A6A58" stroke-width="3.2" stroke-linecap="round"/>
  <circle cx="209" cy="288" r="4.5" fill="#3B352E"/>
  <circle cx="271" cy="288" r="4.5" fill="#3B352E"/>
  <path d="M240 286 L236 324 Q240 329 246 325" stroke="#9B7558" stroke-width="2.5" stroke-linecap="round"/>
  <path d="M222 346 Q240 356 258 346" stroke="#7C5E49" stroke-width="2.6" stroke-linecap="round"/>
  <!-- Subtle pocket watch chain detail -->
  <path d="M168 532 Q204 558 240 538" stroke="#C47A3B" stroke-width="2" stroke-dasharray="3 3" opacity="0.7"/>
  <!-- Soft archival matte border -->
  <rect x="10" y="10" width="460" height="580" stroke="#FAF8F3" stroke-opacity="0.35" stroke-width="2"/>
</svg>
`);

const EXAMPLE_PHOTO_PIER_SVG = encodeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" fill="none">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ECE3D2"/>
      <stop offset="100%" stop-color="#D7C8AE"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" fill="url(#sky)"/>
  <circle cx="490" cy="96" r="46" fill="#E8BE7A" opacity="0.52"/>
  <rect y="218" width="640" height="142" fill="#9AA49C" opacity="0.55"/>
  <path d="M0 245 Q160 236 320 248 T640 242" stroke="#FAF8F3" stroke-opacity="0.45" stroke-width="2"/>
  <rect x="64" y="210" width="320" height="16" fill="#6B655D"/>
  <rect x="92" y="226" width="12" height="58" fill="#544E47"/>
  <rect x="192" y="226" width="12" height="58" fill="#544E47"/>
  <rect x="292" y="226" width="12" height="58" fill="#544E47"/>
  <path d="M448 220 L488 182 L542 182 L556 220 Z" fill="#4A4741"/>
</svg>
`);

const EXAMPLE_PHOTO_WORKBENCH_SVG = encodeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" fill="none">
  <rect width="640" height="360" fill="#EAE2D1"/>
  <rect x="0" y="238" width="640" height="122" fill="#C9B99F"/>
  <circle cx="240" cy="184" r="64" fill="#FAF8F3" stroke="#8E6C48" stroke-width="6"/>
  <circle cx="240" cy="184" r="52" stroke="#DCD6C8" stroke-width="2"/>
  <line x1="240" y1="184" x2="240" y2="146" stroke="#1E1D1B" stroke-width="3" stroke-linecap="round"/>
  <line x1="240" y1="184" x2="272" y2="196" stroke="#C47A3B" stroke-width="2.2" stroke-linecap="round"/>
  <circle cx="240" cy="184" r="4" fill="#C47A3B"/>
  <circle cx="386" cy="212" r="26" fill="#D8CEBA" stroke="#6E7462" stroke-width="2"/>
  <rect x="444" y="196" width="110" height="10" rx="5" fill="#6B655D"/>
  <rect x="462" y="218" width="92" height="8" rx="4" fill="#8E6C48"/>
</svg>
`);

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
    full_name: 'Ivan Petrovich Sokolov',
    birth_date_display: '1941',
    death_date_display: '2018',
    birth_mmdd: '05-14',
    death_mmdd: '11-03',
    note: 'He knew how to listen to the sea and fix any watch.',
    portrait: {
      original_path: 'media/ivan-sokolov-portrait.svg',
      mime: 'image/svg+xml',
      sha256: SAMPLE_SHA256,
    },
    voice: {
      original_path: 'media/ivan-sokolov-voice.wav',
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
      text: 'He spent three winters aboard coastal hydrographic vessels, mapping quiet inlets where fog lingered until noon. In the evenings he kept a small brass compass beside his bunk and wrote letters home on thin telegraph paper, always mentioning the color of the water before a storm.',
    },
    {
      id: 'story-watchmaker',
      period_display: 'Mid-1980s',
      title: "The Watchmaker's Table",
      text: 'Every Sunday morning the kitchen table became a quiet workshop. Neighbors brought stopped pocket watches and heirloom clocks, and he would listen to each movement with patience before touching a single screw.',
    },
  ],
  photos: [
    {
      id: 'photo-pier',
      date_display: 'Autumn 1978',
      people: 'Northern Pier',
      story: 'Calm afternoon by the wooden pier after the coastal survey vessel returned to harbor.',
      original_path: 'media/photos/northern-pier-1978.svg',
      mime: 'image/svg+xml',
      sha256: SAMPLE_SHA256,
    },
    {
      id: 'photo-workbench',
      date_display: 'May 1986',
      people: 'The Workbench',
      story: 'His brass loupe, open pocket watch movement, and cedar box of mainsprings in the morning light.',
      original_path: 'media/photos/workbench-1986.svg',
      mime: 'image/svg+xml',
      sha256: SAMPLE_SHA256,
    },
  ],
  links: [
    {
      id: 'link-hydrography',
      label: 'Family Maritime & Horology Collection Notes',
      url: 'https://quietmonument.example/collection/sokolov-notes',
    },
  ],
  extensions_v2: {
    inner_circle: [],
    time_capsules: [],
  },
});

export const EXAMPLE_MEDIA_URLS: Record<string, string> = {
  'media/ivan-sokolov-portrait.svg': EXAMPLE_PORTRAIT_SVG,
  'media/ivan-sokolov-voice.wav': EXAMPLE_VOICE_WAV_URL,
  'media/photos/northern-pier-1978.svg': EXAMPLE_PHOTO_PIER_SVG,
  'media/photos/workbench-1986.svg': EXAMPLE_PHOTO_WORKBENCH_SVG,
};

export const EXAMPLE_OWNERSHIP_DEED: OwnershipDeedMetadata = {
  archiveNumber: '001',
  keeperDisplay: 'Elena Sokolova',
  statusLabel: 'Sealed Archive',
  dualArchivingLabel: 'Dual Permanent Archiving Verified',
  primaryUri: 'ar://ExampleSokolovArchive001PermanentRecord',
  mirrorUri: '0g://ExampleSokolovMirror001PermanentRecord',
  contentHash: `0x${'a'.repeat(64)}`,
  registryRelicId: '1',
  networkLabel: 'Base Sepolia Demonstration Record',
};
