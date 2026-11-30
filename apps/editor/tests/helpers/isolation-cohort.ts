/**
 * The audited shared-isolation cohort.
 *
 * Membership admits a file only when all of these hold:
 *
 *  - it runs in the `node` environment;
 *  - it installs no global mock, fake timer or working-directory change;
 *  - it passes with `isolate: false` in two shuffled orders.
 *
 * A shared-mode failure is rerun isolated to classify it; a file whose failure
 * depends on order is evicted here. Mounted routes stay isolated and are never
 * admitted. The list is explicit so a new file cannot join by accident, and the
 * fast lane excludes exactly these files so every file runs once.
 */
export const ISOLATION_COHORT = [
	'tests/lib/authoring/stage/stage-facade.s03-facade-dispatch-to-the-layout.test.ts',
	'tests/lib/authoring/stage/stage-facade.s03-investigation-retained-layout-halo.test.ts',
	'tests/lib/authoring/stage/stage-facade.s03-layout-host-tool-picks.test.ts',
	'tests/lib/authoring/stage/stage-facade.s03-layout-priority-at-a-hosted.test.ts',
	'tests/lib/authoring/stage/stage-facade.s03-no-task-press-routing.test.ts',
	'tests/lib/authoring/stage/stage-facade.stage-facade-one-evaluation-one-plan.test.ts',
	'tests/lib/authoring/stage/stage-facade.stage-facade-the-indexed-hit-path.test.ts',
	'tests/lib/authoring/stage/stage-facade.stage-facade-the-plan-is-retained.test.ts',
	'tests/lib/authoring/stage/stage-facade.stage-viewport-output-identity-e3.test.ts',
	'tests/lib/authoring/stage/stage-facade.the-height-sheet-drives-the-plan.test.ts'
] as const;
