import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Inline the single-source theme bootstrap in production builds to avoid a render-blocking request.
function inlineThemeBootstrap() {
  return {
    name: 'inline-theme-bootstrap',
    apply: 'build',
    transformIndexHtml(html) {
      const sourcePath = path.resolve(__dirname, 'public/theme-bootstrap.js');
      const script = fs
        .readFileSync(sourcePath, 'utf8')
        .replace(/<\/script/gi, '<\\/script')
        .trim();
      return html.replace(
        '<script src="/theme-bootstrap.js"></script>',
        () => `<script>${script}</script>`,
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), inlineThemeBootstrap()],
});
