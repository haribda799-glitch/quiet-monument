import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

function emitDecoderHtmlCopy(): Plugin {
  return {
    name: 'quiet-monument-emit-decoder-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const indexAsset = bundle['index.html'];
      if (indexAsset !== undefined && indexAsset.type === 'asset') {
        this.emitFile({
          type: 'asset',
          fileName: 'decoder.html',
          source: indexAsset.source,
        });
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    viteSingleFile({ removeViteModuleLoader: true }),
    emitDecoderHtmlCopy(),
  ],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    sourcemap: false,
    minify: 'esbuild',
    cssMinify: true,
  },
});
