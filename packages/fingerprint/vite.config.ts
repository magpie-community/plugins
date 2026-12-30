import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const deferStylesheet = (): Plugin => ({
  name: 'defer-stylesheet',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      return html.replace(
        /<link\b([^>]*)\brel="stylesheet"([^>]*)>/g,
        '<link$1rel="preload"$2 as="style">',
      );
    },
  },
});

export default defineConfig({
  root: 'web',
  base: './',
  plugins: [react(), deferStylesheet()],
  build: { outDir: '../dist/ui', emptyOutDir: true },
});
