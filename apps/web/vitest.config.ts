import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, 'e2e/**'],
    server: { deps: { inline: ['next-intl'] } },
  },
});
