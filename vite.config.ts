import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';
import { serviceWorker } from './sw/plugin';

export default defineConfig({
  plugins: [cloudflare(), serviceWorker()],
});
