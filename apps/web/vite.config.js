import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// An opt-in local preview proxy. Production configuration is unchanged.
const previewTarget = process.env.CINEBOOK_PREVIEW_API_TARGET;
export default defineConfig({
  plugins: [react(), tailwindcss()],
  ...(previewTarget ? { server: { proxy: { '/api/v1': { target: previewTarget, changeOrigin: true } } } } : {}),
});