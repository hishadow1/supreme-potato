import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    allowedHosts: ['.preview.usehoplite.com'],
  },
});
