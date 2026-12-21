/**
 * Wall-clock test budgets shared by every Vitest project in CI.
 *
 * Vitest's built-in default timeout is 5 s. That is a hang detector for quick
 * unit tests, not a performance contract: CI runs CPU-bound suites on
 * GitHub-hosted runners whose speed varies between jobs. On 2026-12-21 the
 * same merge-group tree passed on one runner and timed out at 5 s on another
 * (one fast shard ran ~38% slower, every test file proportionally). The
 * architecture lane already carries a 30 s budget for the same reason; every
 * project now shares that explicit floor. Tests that need more still declare
 * their own larger timeout.
 */
export const LANE_TEST_TIMEOUT_MS = 30_000;
