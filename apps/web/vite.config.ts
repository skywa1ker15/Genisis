import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** After the build, bake the list of shell files into the service worker so the app opens offline. */
function serviceWorkerManifest(): Plugin {
  return {
    name: 'genesis-sw-manifest',
    apply: 'build',
    closeBundle() {
      const dist = fileURLToPath(new URL('./dist', import.meta.url));
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const f of readdirSync(dir)) {
          const p = join(dir, f);
          if (statSync(p).isDirectory()) walk(p);
          else files.push('/' + relative(dist, p).split('\\').join('/'));
        }
      };
      walk(dist);
      const shell = files.filter((f) => !['/sw.js', '/_headers', '/_routes.json'].includes(f) && !f.endsWith('.map')).map((f) => (f === '/index.html' ? '/' : f));
      const hash = createHash('sha256');
      for (const f of files.sort()) hash.update(f).update(readFileSync(join(dist, f)));
      const swPath = join(dist, 'sw.js');
      const sw = readFileSync(swPath, 'utf8')
        .replace('"__SHELL__"', JSON.stringify(shell))
        .replace('__VERSION__', hash.digest('hex').slice(0, 12));
      writeFileSync(swPath, sw);
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // The static GitHub Pages build lives under /<repository>/, so it uses relative URLs.
  base: process.env.VITE_GENESIS_STATIC === '1' ? './' : '/',
  resolve: { alias: { '@genesis/engine': fileURLToPath(new URL('../../packages/engine/src/index.ts', import.meta.url)) } },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        timeline: fileURLToPath(new URL('./timeline.html', import.meta.url)),
        story: fileURLToPath(new URL('./story.html', import.meta.url)),
        evolution: fileURLToPath(new URL('./evolution.html', import.meta.url)),
        history: fileURLToPath(new URL('./history.html', import.meta.url)),
        observatory: fileURLToPath(new URL('./observatory.html', import.meta.url)),
      },
    },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8788' } },
  plugins: [serviceWorkerManifest()],
});
