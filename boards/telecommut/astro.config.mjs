// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'server',
  adapter: cloudflare({
    // Images are served as they are (R2 behind /images/*); no Cloudflare Images binding.
    imageService: 'passthrough',
  }),
  // No Astro sessions: better-auth keeps its own session cookie, and the adapter
  // would otherwise provision a SESSION KV namespace.
  session: false,
  vite: {
    plugins: [tailwindcss()],
    server: { cors: true },
  },
});
