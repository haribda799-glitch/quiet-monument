import { AppLink } from '../router.js';
import { SunlitCanvas } from './SunlitCanvas.js';

/**
 * Entry Cover screen (`/`) matching `sunlit_archival_herbarium_entry_cover/code.html`.
 */
export function EntryCover() {
  return (
    <SunlitCanvas className="px-4 sm:px-gutter-2xl py-gutter-md sm:py-gutter-lg">
      {/* 1. Ultra-minimal top bar */}
      <header className="relative z-10 w-full max-w-[820px] mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-light-outline pb-gutter-sm sm:pb-gutter-md">
        <AppLink
          to="/"
          className="font-display wordmark-serif text-light-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm py-1"
        >
          Quiet Monument
        </AppLink>
        <AppLink
          to="/workspace"
          className="inline-flex items-center min-h-[44px] px-2 font-body text-[0.9375rem] font-medium text-[#2A2621] hover:text-[#1C1A17] hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] rounded-sm"
        >
          Sign in as Keeper
        </AppLink>
      </header>

      {/* 2. Centered editorial hero */}
      <main className="relative z-10 w-full max-w-[820px] mx-auto my-auto flex flex-col items-center text-center py-gutter-lg sm:py-gutter-xl">
        <p className="font-label text-[0.75rem] leading-4 font-medium tracking-[0.07em] sm:tracking-[0.11em] uppercase text-[#5A5247] mb-gutter-md">
          PRIVATE DIGITAL MONUMENTS
        </p>

        <h1 className="font-display qm-heading-landing text-light-on-surface text-balance max-w-2xl mb-gutter-md sm:mb-gutter-lg">
          A quiet place to remember, owned by your family forever.
        </h1>

        <p className="font-body text-[1rem] leading-[1.6] sm:text-[1.125rem] sm:leading-[1.6] text-[#5A5247] text-pretty max-w-xl mb-gutter-lg sm:mb-gutter-xl">
          One calm screen for a loved one&apos;s portrait, voice, and remembrance — with deeper
          stories tucked quietly away. No subscriptions, no social feeds.
        </p>

        <div className="w-full sm:w-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 sm:gap-gutter-md">
          <AppLink
            to="/workspace"
            className="qm-btn-primary w-full sm:w-auto rounded-full px-6"
          >
            Create a Monument
          </AppLink>

          <AppLink
            to="/example"
            className="qm-btn-secondary w-full sm:w-auto rounded-full px-6"
          >
            View an Example
          </AppLink>
        </div>
      </main>

      {/* 3. Three quiet text-only editorial pillars */}
      <section
        aria-label="Archival principles"
        className="relative z-10 w-full max-w-[820px] mx-auto border-t border-light-outline pt-gutter-lg"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 md:divide-x divide-light-outline gap-gutter-lg md:gap-0">
          <div className="md:pr-gutter-lg flex flex-col gap-gutter-xs text-left">
            <h2 className="font-label text-label-sm uppercase text-light-on-surface">
              Yours Forever
            </h2>
            <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
              Confirmed by a permanent Ownership Deed. Never locked behind recurring fees.
            </p>
          </div>

          <div className="md:px-gutter-lg flex flex-col gap-gutter-xs text-left">
            <h2 className="font-label text-label-sm uppercase text-light-on-surface">
              Private by Default
            </h2>
            <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
              Encrypted on your device. Relatives enter via one private Family Pass without
              creating an account.
            </p>
          </div>

          <div className="md:pl-gutter-lg flex flex-col gap-gutter-xs text-left">
            <h2 className="font-label text-label-sm uppercase text-light-on-surface">
              Built for Decades
            </h2>
            <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
              Dual independent archiving and a printable paper Relic Passport for future
              generations.
            </p>
          </div>
        </div>
      </section>
    </SunlitCanvas>
  );
}
