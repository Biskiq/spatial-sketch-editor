import { describe, expect, it } from 'vitest';
import type { ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { traceForwardRoot } from '$lib/render/g4/forward-transport';
import { createGeometryLaunchGuide } from '$lib/render/g4/launch-guide';
import { computeConservativeLedgerBound } from '$lib/render/gpu-photons/resident-photons';
import { buildEastRig, buildEastCohortScene, EAST_SUN_TOWARD } from '../g4/c2-fixture';

const ROOTS = 64;
const pathBudget = (stream: string) => ({ stream, cycle: ROOTS, general: ROOTS / 4, aimed: [ROOTS / 2] });

describe('the bound of a source on the GPU', async () => {
	const { scene } = await buildEastCohortScene();
	const [path, pane] = [...scene.occurrences].find(([id]) => id.includes('pane-east'))!;
	const guide = createGeometryLaunchGuide({
		supportKey: 'pane',
		boxes: [{ targetId: 'pane', occurrencePath: path, min: pane.bounds.min.toArray(), max: pane.bounds.max.toArray() }],
	});
	if (!guide.ok) throw new Error(JSON.stringify(guide));

	it.each([
		['grey', [100, 100, 100]],
		['warm', [120, 105, 85]],
		['red', [120, 0, 0]],
		['blue', [0, 0, 120]],
	] as const)('holds the light that a root of a %s sun starts with', (_, irradiance) => {
		const source: ForwardSourceCandidate = {
			kind: 'distant',
			sourceId: 'sun',
			storedGain: 1,
			irradiance: [...irradiance],
			cone: { kind: 'cone', direction: EAST_SUN_TOWARD, angularRadius: 0.00465 },
			calibration: 'exact-normal-irradiance',
		};
		const { ctx } = buildEastRig(scene, 'spectral-first', { source, launchGuide: guide.value, pathBudget }).makeContext('bound', 1, ROOTS, false, { sheets: false });
		const starts = Array.from({ length: ROOTS }, (_, ordinal) => traceForwardRoot(ctx, 'r0', ordinal).exclusiveBreakdown.launchPower);
		expect(Math.max(...starts)).toBeGreaterThan(0);
		// More would pass the event limit of the ledger, and the source would lose the GPU.
		expect(Math.max(...starts)).toBeLessThanOrEqual(computeConservativeLedgerBound(ctx));
	});
});
