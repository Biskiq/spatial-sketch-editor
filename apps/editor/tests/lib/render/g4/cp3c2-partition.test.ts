import { describe, expect, it } from 'vitest';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import type { ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { buildPlanarReceiverIndex, integratePlanarWordsSteps } from '$lib/render/g4/planar-integrator';
import { PlanarOwnershipTracker, type PlanarOwnedWord } from '$lib/render/g4/planar-ownership';
import { discoverPlanarWords } from '$lib/render/g4/planar-words';
import { projectSpectralBundle, type SpectralBundlePayload } from '$lib/render/g4/wavelength-lanes';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildEastCohortScene, buildEastRig, type EastCohortOptions } from './c2-fixture';

const REPLICATES = 8;
const LAMP: ForwardSourceCandidate = {
	kind: 'rect',
	sourceId: 'sun',
	storedGain: 1,
	emitter: { kind: 'rect', center: [12.6, 1.5, 4.3], u: [0, 0.2, 0], v: [0, 0, -0.2] },
	radiance: [90, 80, 70],
	shadow: true,
} as ForwardSourceCandidate;

/** Light of one word by where it lands: what photons lose to the guard, and what the integral says. */
async function partition(options: EastCohortOptions, roots: number, lamp = false) {
	const built = await buildEastCohortScene(options);
	// All light of the words passes the block, so photons need no wider disc than its ball.
	const { min, max } = built.scene.occurrences.get(built.blockPath)!.bounds;
	const radius = min.distanceTo(max) / 2 + 0.01;
	const aperture = {
		...computeOpticalSceneAperture(built.scene),
		center: min.clone().add(max).multiplyScalar(0.5).toArray() as [number, number, number],
		radius,
		area: Math.PI * radius * radius,
	};
	const rig = buildEastRig(built.scene, 'spectral-first', lamp ? { source: LAMP, words: { lamps: true } } : { aperture });
	const words = rig.ownedPlanarWords as PlanarOwnedWord[];
	const labels = new Map<string, number>();
	const paths = [built.plinthPath, built.floorPath];
	const lost = paths.map(() => new Float64Array(REPLICATES));
	const [base, guarded] = [false, true].map((guard) => rig.makeContext('partition', REPLICATES, roots, guard));
	const power = (payload: unknown) => projectSpectralBundle(payload as SpectralBundlePayload)[1] / roots;
	let kept = 0;
	for (let r = 0; r < REPLICATES; r++) {
		const [all, rest] = [base!, guarded!].map(({ ctx }) => validateForwardProducerBinding(ctx, `r${r}`, 0, roots));
		for (let o = 0; o < roots; o++) {
			const tracker = new PlanarOwnershipTracker(words);
			const predicted: string[] = [];
			const whole = traceForwardRoot(base!.ctx, `r${r}`, o, all!, undefined, (event) => {
				if (event.kind === 'opaque' && event.deposited) {
					const { owned, label } = tracker.classification(event.insidePaths);
					if (owned) labels.set(label, (labels.get(label) ?? 0) + 1);
					else predicted.push(event.path);
				}
				tracker.observe(event);
			}).rawHistory.sink.filter(({ payload }) => payload.kind === 'spectral-bundle');
			const left = traceForwardRoot(guarded!.ctx, `r${r}`, o, rest!).rawHistory.sink.filter(({ payload }) => payload.kind === 'spectral-bundle');
			// The guard takes out exactly what the word is said to own, and moves nothing else.
			if (left.length !== predicted.length || left.some(({ address }, i) => address!.occurrencePath !== predicted[i]))
				throw new Error(`root ${r}/${o}: guard and ownership disagree`);
			kept += left.length;
			for (const [i, path] of paths.entries()) {
				for (const { payload, address } of whole) if (address!.occurrencePath === path) lost[i]![r]! += power(payload);
				for (const { payload, address } of left) if (address!.occurrencePath === path) lost[i]![r]! -= power(payload);
			}
		}
	}
	const index = buildPlanarReceiverIndex(rig.v1.mesh, rig.v1.patchBindings, rig.v1.leafPatchKeys);
	const result = drainSteps(
		integratePlanarWordsSteps({
			scene: built.scene,
			index,
			dispatch: rig.dispatch,
			sources: [rig.sun],
			replicates: REPLICATES,
			seed: 9,
			draws: { distantSmooth: 8, lamp: 128 },
		}),
	).get('sun');
	const pathOf = new Map(rig.v1.mesh.cells.map((cell) => [cell.cellId, cell.occurrencePath]));
	const integrated = paths.map((path) => {
		const by = new Float64Array(REPLICATES);
		if (result)
			for (const [leaf, id] of index.leafIds.entries())
				if (pathOf.get(id) === path)
					for (let r = 0; r < REPLICATES; r++) by[r]! += result.replicateExtensive[3 * (r * index.leafIds.length + leaf) + 1]!;
		return by;
	});
	built.dispose();
	return { words: words.length, labels, kept, lost, integrated };
}

const stats = (values: ArrayLike<number>) => {
	const v = Array.from(values);
	const mean = v.reduce((a, b) => a + b, 0) / v.length;
	return { mean, se: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length * (v.length - 1))) };
};

function expectRecovered({ lost, integrated }: Awaited<ReturnType<typeof partition>>) {
	for (const [i, by] of lost.entries()) {
		const [photons, integral] = [stats(by), stats(integrated[i]!)];
		const sigma = Math.hypot(photons.se, integral.se);
		expect(Math.abs(photons.mean - integral.mean), `${i}: ${photons.mean} ± ${photons.se} vs ${integral.mean} ± ${integral.se}`).toBeLessThanOrEqual(5 * sigma + 1e-9);
	}
	const total = lost.reduce((sum, by) => sum + stats(by).mean, 0);
	expect(total).toBeGreaterThan(0);
}

describe('CP3C.2 one owner for each path, up to every boundary', () => {
	it.each([
		['touching its plinth', {}],
		['a millimetre above it', { blockLift: 0.001 }],
		['well above it', { blockLift: 0.25 }],
		['overhanging it, so that light leaves by the sides and below', { plinthShift: 0.45 }],
	] as const)('recovers what the guard takes from photons for a block %s', async (_, options) => {
		const found = await partition({ paneRoughness: 0.04, blockRoughness: 0.03, ...options }, 512);
		expect(found.words).toBeGreaterThan(0);
		expect(found.kept).toBeGreaterThan(0);
		expectRecovered(found);
		const seen = [...found.labels.keys()];
		expect(seen.some((label) => label.includes(':side:'))).toBe(true);
		// Total reflection inside belongs to the same word up to its first order.
		expect(seen.some((label) => label.endsWith(':o1'))).toBe(true);
		expect(seen.some((label) => label.includes(':contact:'))).toBe(!('blockLift' in options));
	}, 120_000);

	it.each([0, 0.03, 0.04, 0.045])('owns the word through a block of roughness %s', async (blockRoughness) => {
		const found = await partition({ paneRoughness: 0.04, blockRoughness }, 512);
		expect(found.words).toBeGreaterThan(0);
		expectRecovered(found);
	}, 120_000);

	it('leaves every path to photons through a pane past the smooth law', async () => {
		const found = await partition({ paneRoughness: 0.05, blockRoughness: 0.03 }, 256);
		expect([...found.labels.keys()].filter((label) => label.startsWith('sheet:'))).toEqual([]);
		expect(found.kept).toBeGreaterThan(0);
	}, 120_000);

	it('splits the light of a lamp the same way, once asked, and never by itself', async () => {
		const { scene, dispose } = await buildEastCohortScene({ pane: false });
		const { sun } = buildEastRig(scene, 'spectral-first', { source: LAMP });
		expect(discoverPlanarWords(scene, [sun]).entries).toEqual([]);
		dispose();
		const found = await partition({ pane: false }, 2048, true);
		expect(found.words).toBe(1);
		expectRecovered(found);
	}, 120_000);
});
