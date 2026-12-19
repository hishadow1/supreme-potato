import { defineConfig } from 'vite';

export default defineConfig({
  preview: {
    allowedHosts: ['.preview.usehoplite.com'],
  },
  server: {
    allowedHosts: [
      '.preview.usehoplite.com',
      'a-ta-01ma7cr8hhp0z8cka7r6fvmt1s-ugfki-t8omgp6kvugi2qbjz63pg4ypc.preview.usehoplite.com',
    ],
  },
});
