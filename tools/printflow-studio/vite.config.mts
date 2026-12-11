import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/assets/atelier/atelier/printflow-studio/',
  plugins: [react()],
  publicDir: 'studio-public',
  worker: { format: 'es' },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
