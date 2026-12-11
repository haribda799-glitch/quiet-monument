import { AppLink } from '../router.js';
import { SunlitCanvas } from './SunlitCanvas.js';

interface PlaceholderCardProps {
  eyebrow: string;
  title: string;
  description: string;
}

function EditorialPlaceholder({ eyebrow, title, description }: PlaceholderCardProps) {
  return (
    <SunlitCanvas className="px-gutter-lg sm:px-gutter-2xl py-gutter-lg">
      <header className="relative z-10 w-full max-w-[820px] mx-auto flex items-center justify-between border-b border-light-outline pb-gutter-md">
        <AppLink
          to="/"
          className="font-display wordmark-serif text-light-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          Quiet Monument
        </AppLink>
        <AppLink
          to="/example"
          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          View an Example
        </AppLink>
      </header>

      <main className="relative z-10 w-full max-w-[640px] mx-auto my-auto py-gutter-xl">
        <div className="bg-archival-sheet border border-archival-rule passport-card-shadow rounded-sm p-gutter-lg sm:p-gutter-xl">
          <p className="font-label text-label-sm uppercase text-amber-text mb-gutter-sm">
            {eyebrow}
          </p>
          <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-md">
            {title}
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant text-pretty mb-gutter-xl">
            {description}
          </p>

          <div className="flex flex-wrap items-center gap-gutter-md">
            <AppLink
              to="/example"
              className="inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 rounded-full px-gutter-lg py-gutter-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              <span className="font-label text-label-lg">Explore Example Monument</span>
            </AppLink>
            <AppLink
              to="/"
              className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-lg py-gutter-sm text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              <span className="font-label text-label-lg">Back to Entry Cover</span>
            </AppLink>
          </div>
        </div>
      </main>

      <div className="h-1" aria-hidden="true" />
    </SunlitCanvas>
  );
}

export function WorkspacePlaceholderView() {
  return (
    <EditorialPlaceholder
      eyebrow="Keeper Workspace · Coming in Step 4B"
      title="Keeper Desk & Family Shelf"
      description="The Keeper editor, local draft preservation, and Family Shelf management will arrive in Step 4B. In the meantime, you can explore the complete Guest Experience in the example monument."
    />
  );
}

export function SealPlaceholderView() {
  return (
    <EditorialPlaceholder
      eyebrow="Sealing & Ownership Deed · Coming in Step 4B"
      title="Dual Permanent Archiving & Relic Passport"
      description="Permanent sealing, Ownership Deed registration, and printable A4 Family Relic Passport PDF generation will arrive in Step 4B."
    />
  );
}

export function NotFoundView() {
  return (
    <EditorialPlaceholder
      eyebrow="Quiet Monument"
      title="This archival page could not be found"
      description="Return to the Entry Cover or open the example monument to continue."
    />
  );
}
