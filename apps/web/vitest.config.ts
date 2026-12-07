import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    server: { deps: { inline: ['next-intl'] } },
  },
});
