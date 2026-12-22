import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/test/**/*.test.ts', 'server/test/**/*.test.ts', 'client/test/**/*.test.ts'],
    environment: 'node',
    // Des milliers de tirages prennent deux secondes ici, et le triple sur une
    // machine occupée : ce délai arrête un test bloqué, il ne juge pas la vitesse.
    testTimeout: 20_000,
  },
});
