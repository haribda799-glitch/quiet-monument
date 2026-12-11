import { AppLink } from '../router.js';
import { SunlitCanvas } from './SunlitCanvas.js';

/**
 * Entry Cover screen (`/`) matching `sunlit_archival_herbarium_entry_cover/code.html`.
 */
export function EntryCover() {
  return (
    <SunlitCanvas className="px-gutter-lg sm:px-gutter-2xl py-gutter-lg">
      {/* 1. Ultra-minimal top bar */}
      <header className="relative z-10 w-full max-w-[820px] mx-auto flex items-center justify-between border-b border-light-outline pb-gutter-md">
        <AppLink
          to="/"
          className="font-display wordmark-serif text-light-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          Quiet Monument
        </AppLink>
        <AppLink
          to="/workspace"
          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          Sign in as Keeper
        </AppLink>
      </header>

      {/* 2. Centered editorial hero */}
      <main className="relative z-10 w-full max-w-[820px] mx-auto my-auto flex flex-col items-center text-center py-gutter-xl">
        <p className="font-label text-label-sm uppercase text-light-on-surface-variant mb-gutter-md">
          PRIVATE DIGITAL MONUMENTS
        </p>

        <h1 className="font-display text-display-lg-mobile sm:text-display-lg text-light-on-surface text-balance max-w-2xl mb-gutter-lg">
          A quiet place to remember, owned by your family forever.
        </h1>

        <p className="font-body text-body-lg text-light-on-surface-variant text-pretty max-w-xl mb-gutter-xl">
          One calm screen for a loved one&apos;s portrait, voice, and remembrance — with deeper
          stories tucked quietly away. No subscriptions, no social feeds.
        </p>

        <div className="flex flex-wrap items-center justify-center gap-gutter-md">
          <AppLink
            to="/workspace"
            className="inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 rounded-full px-gutter-lg py-gutter-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <span className="font-label text-label-lg">Create a Monument</span>
          </AppLink>

          <AppLink
            to="/example"
            className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-lg py-gutter-sm text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <span className="font-label text-label-lg">View an Example</span>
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
