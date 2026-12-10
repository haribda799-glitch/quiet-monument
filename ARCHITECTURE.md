# Quiet Monument — Architecture & Agent Specification (V0.1)

## 1. Product Philosophy ("Sunlit Archival Herbarium")
Quiet Monument is a non-commercial, private digital memorial built as a permanent family heirloom ("own once, keep forever" — no subscriptions, no social feeds, no backend database).
- **Primary Screen (`MonumentView`):** Strictly single-viewport (`100dvh`, zero vertical scrolling on desktop, tablet, and mobile). Shows ONLY Portrait, `ARCHIVE NO. XXX`, Name, Dates, 1-line Note, discreet Voice trigger, unified `Hold to Remember` ritual, and whisper-quiet bottom links.
- **Hidden Drawers (`ArchivalDrawer`):** `Stories`, `Photos`, `Links`, and `Ownership Deed` open as a calm slide-over archival paper sheet on the right without leaving the monument screen. Empty optional sections are hidden automatically.
- **Language Policy:** All system UI labels, buttons, placeholders, and technical messages MUST be strictly in **English**. User-entered content (names, dates, stories, notes) MUST fully support any script (especially Latin and Cyrillic).

## 2. Hard Invariants (NEVER VIOLATE)
1. **Zero Crypto Jargon in UI:** NEVER display words like `NFT`, `mint`, `gas`, `wallet`, `blockchain`, `hash`, `token`, or `seed phrase` in user-facing UI (except inside the explicit technical verification section of the `Ownership Deed` drawer and printable PDF passport). Use: *Ownership Deed*, *Keeper*, *Family Shelf*, *Family Pass*, *Edition*, *Dual Permanent Archiving*.
2. **Zero PII On-Chain:** `FamilyRelicRegistry.vy` MUST NEVER store names, dates, emails, photos, or notes. On-chain state holds only cryptographic pointers, `content_hash`, edition numbers, statuses, and EVM addresses.
3. **Key-in-Fragment Security:** The symmetric decryption key (`DEK`) MUST ONLY be passed in the URL hash fragment (`/r/<relicId>#k=<BASE58_DEK>`). NEVER put `DEK` in URL path segments, query parameters (`?k=`), or send it over HTTP.
4. **Law of Untouched Originals:** Media files (portrait, voice, photos) are packed into the archive unmodified without lossy re-compression; SHA-256 checksums are recorded in `manifest.json`.
5. **Storage-Agnostic Dual Replication:** Arweave (`primary_uri`, `ar://...`) is the mandatory primary commit. 0G Storage (`mirror_uri`, `0g://...`) is an independent asynchronous mirror. A timeout or failure in 0G MUST NOT block primary sealing on Base + Arweave.
6. **V0.1 Privacy Scope:** Implement `Private Family Pass` (100% client-side encrypted single `.relic.enc` container) as the active mode. Display `Open Cover, Private Drawers` as disabled / `Coming in V0.2`.
7. **Design Contract:** Strictly follow `docs/design/DESIGN.md` and visual references in `docs/design/stitch/`. Never introduce dark mode, neon, top navbars on the Guest view, likes, counters, or SaaS widgets.

## 3. Data & Cryptography Contract (`packages/crypto-core`)
### A. `manifest.json` (Schema v1.0)
- `schema_version`: `"1.0"`
- `relic_meta`: `{ edition: number, created_at_iso: string, language: string }`
- `core`: `{ full_name, birth_date_display, death_date_display, birth_mmdd?, death_mmdd?, note?, portrait: MediaRef, voice?: VoiceRef }`
- `stories`: `Array<{ id, period_display, title, text }>` (optional)
- `photos`: `Array<{ id, date_display, people, story, original_path, restored_path?, mime, sha256 }>` (optional)
- `links`: `Array<{ id, label, url }>` (optional)
- `extensions_v2`: `{ inner_circle: [], time_capsules: [] }` (reserved empty fields)

### B. Binary Encrypted Container (`.relic.enc`)
Standard Web Crypto API only (`window.crypto.subtle`), zero proprietary crypto libraries:
- Inner payload: Standard `.zip` containing `manifest.json` and `media/*` (same format used for local Keeper backup `.relic-draft.zip`).
- Encrypted envelope:
  - Bytes `0..3`: ASCII magic `"RLC1"`
  - Byte `4`: Cipher suite `0x01` (`AES-256-GCM`, 96-bit IV, 128-bit auth tag)
  - Bytes `5..16`: 12-byte random IV (`crypto.getRandomValues`)
  - Bytes `17..N`: `AES-256-GCM` ciphertext + 16-byte authentication tag
- `DEK`: 256-bit random key encoded in **Base58**.
- `content_hash`: `SHA-256` of the entire `.relic.enc` byte array (`bytes32` stored on-chain).

## 4. Smart Contract Contract (`contracts/src/FamilyRelicRegistry.vy`)
- Target: Vyper (latest 0.4.x) on Base Sepolia / Base Mainnet.
- Model: **"Family Shelf"** — one Keeper address can own multiple independent `relicId`s, each with isolated `co_guardian`, `primary_uri`, `mirror_uri`, `content_hash`, `edition`, `status` (`ACTIVE`, `SEALED`, `REVOKED`), and 30-day inheritance timelock.
- Soulbound / Non-tradable: NO ERC-721 marketplace approvals. Keepership moves only via explicit `transfer_keepership` or completed inheritance timelock (`initiate_inheritance` -> 30 days -> `finalize_inheritance`; cancellable anytime by `keeper` via `cancel_inheritance`).
- On-chain index: maintain a clean `keeper_relics` index so the Family Shelf loads directly via RPC with zero external indexer/backend.

## 5. Signature Ritual Component (`RemembranceRitual.tsx`)
- Must be strictly isolated from smart contract and `manifest.json`.
- V0.1 Interaction: Unified press-and-hold gesture (`3000ms` via pointer events). Render a clean minimalist stemless 5-petal SVG blossom (no mechanical outer progress circle). As the user holds, the petals smoothly fill with warm golden-amber light from center outward while a soft paper warmth aura blooms behind it. On completion, trigger subtle haptic feedback (if supported), persist lit state in `localStorage` for 24h, and show `"Warmth rests here today"`.
