import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  ['production', 24 * 60 * 60_000],
  ['test', 5000],
])('les vingt-quatre heures ne se règlent que pour un essai — %s', async (env, expected) => {
  // Le salon et les messages disent « 24 heures » : ce serait mentir ailleurs.
  vi.stubEnv('NODE_ENV', env);
  vi.stubEnv('JWT_SECRET', 'un-secret-de-test');
  vi.stubEnv('ASYNC_TURN_LIMIT_MS', '5000');
  vi.resetModules();
  expect((await import('../src/config')).config.asyncTurnLimitMs).toBe(expected);
});
