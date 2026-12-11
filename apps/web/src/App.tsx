import {
  EXAMPLE_MEDIA_URLS,
  EXAMPLE_OWNERSHIP_DEED,
  EXAMPLE_RELIC_MANIFEST,
} from './data/exampleRelic.js';
import { EntryCover } from './components/EntryCover.js';
import { MonumentView } from './components/MonumentView.js';
import {
  NotFoundView,
  SealPlaceholderView,
  WorkspacePlaceholderView,
} from './components/PlaceholderViews.js';
import { RelicRouteView } from './components/RelicRouteView.js';
import { useAppRoute } from './router.js';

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
        />
      );
    case 'relic':
      return <RelicRouteView relicId={route.relicId} />;
    case 'workspace':
      return <WorkspacePlaceholderView />;
    case 'seal':
      return <SealPlaceholderView />;
    case 'not-found':
      return <NotFoundView />;
  }
}
