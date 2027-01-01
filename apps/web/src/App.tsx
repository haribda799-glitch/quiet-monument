import { lazy, Suspense } from 'react';
import {
  EXAMPLE_MEDIA_URLS,
  EXAMPLE_OWNERSHIP_DEED,
  EXAMPLE_RELIC_MANIFEST,
} from './data/exampleRelic.js';
import { EntryCover } from './components/EntryCover.js';
import { MonumentView } from './components/MonumentView.js';
import { NotFoundView } from './components/PlaceholderViews.js';
import { RelicRouteView } from './components/RelicRouteView.js';
import { SunlitCanvas } from './components/SunlitCanvas.js';
import { useAppRoute } from './router.js';

const KeeperAuthProvider = lazy(() =>
  import('./components/KeeperAuthProvider.js').then((m) => ({
    default: m.KeeperAuthProvider,
  })),
);
const KeeperWorkspace = lazy(() =>
  import('./components/KeeperWorkspace.js').then((m) => ({ default: m.KeeperWorkspace })),
);
const SealingDesk = lazy(() =>
  import('./components/SealingDesk.js').then((m) => ({ default: m.SealingDesk })),
);

function RouteLoading() {
  return (
    <SunlitCanvas className="items-center justify-center px-gutter-lg">
      <p className="font-body text-body-md text-light-on-surface-variant">
        Opening archival desk...
      </p>
    </SunlitCanvas>
  );
}

export function App() {
  const route = useAppRoute();

  switch (route.kind) {
    case 'entry':
      return <EntryCover />;
    case 'example':
      return (
        <MonumentView
          manifest={EXAMPLE_RELIC_MANIFEST}
          mediaUrls={EXAMPLE_MEDIA_URLS}
          deed={EXAMPLE_OWNERSHIP_DEED}
          relicId="example-001"
          backLink={{ label: '← Back to Home', ariaLabel: 'Back to Home', to: '/' }}
        />
      );
    case 'relic':
      return <RelicRouteView relicId={route.relicId} />;
    case 'workspace':
      return (
        <Suspense fallback={<RouteLoading />}>
          <KeeperAuthProvider>
            <KeeperWorkspace />
          </KeeperAuthProvider>
        </Suspense>
      );
    case 'seal':
      return (
        <Suspense fallback={<RouteLoading />}>
          <KeeperAuthProvider>
            <SealingDesk />
          </KeeperAuthProvider>
        </Suspense>
      );
    case 'not-found':
      return <NotFoundView />;
  }
}
