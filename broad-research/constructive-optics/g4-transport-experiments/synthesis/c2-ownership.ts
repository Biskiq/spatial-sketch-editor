// CP3C.2 exact physical ownership experiment on fresh development seeds.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-ownership.ts
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { buildEastCohortScene, buildEastRig } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import {
	PlanarBranchHistory,
	PlanarOwnershipTracker,
	type PlanarOwnedWord,
	type PlanarWalkDiagnosticEvent,
} from '../../../../apps/editor/src/lib/render/g4/planar-ownership';
import { projectSpectralBundle } from '../../../../apps/editor/src/lib/render/g4/wavelength-lanes';
import { traceForwardRoot, validateForwardProducerBinding } from '../../../../apps/editor/src/lib/render/g4/forward-transport';


const SEEDS = [8101, 8102, 8103, 8104, 8105, 8106, 8107, 8108];
const REPLICATES = 8;
const ROOTS = 256;
const TAGS = ['exhibit-glass-block', 'plinth-glass-block', 'wall-chain'] as const;
const tagOf = (path: string | null | undefined) => TAGS.find((tag) => path?.includes(tag)) ?? null;

type Sample = {
	readonly seed: number;
	readonly replicate: number;
	readonly score: number;
	readonly label: string;
	readonly broadThird: string | null;
	readonly exactOwned: boolean;
	readonly broadEastPair: boolean;
	readonly broadSelected: boolean;
};

async function run(mode: 'rgb-control' | 'spectral-first') {
const samples: Sample[] = [];
const guardMismatchSamples: string[] = [];
let totalRoots = 0;
let totalDeposits = 0;
let exactGuardChecked = true;

for (const seed of SEEDS) {
	const scene = await buildEastCohortScene({ blockRoughness: 0.03, paneRoughness: 0.04 });
	try {
		const rig = buildEastRig(scene.scene, mode);
		assert.equal(rig.dispatch.entries.length, 2, 'expected sheet+direct planar words');
		const designEpoch = `cp3c2-dev-seed-${seed}`;
		const base = rig.makeContext(designEpoch, REPLICATES, ROOTS, false);
		const guarded = rig.makeContext(designEpoch, REPLICATES, ROOTS, true);
		// Ownership is an estimator partition, not a sampling law change.
		assert.equal(
			base.recipe.samplingRecipeKey,
			guarded.recipe.samplingRecipeKey,
			'recipe sampling identity changed with ownership',
		);
		assert.equal(
			base.recipe.physicalRecipeKey,
			guarded.recipe.physicalRecipeKey,
			'recipe physical identity changed with ownership',
		);
		const ownedWords = rig.ownedPlanarWords as PlanarOwnedWord[];
		for (let r = 0; r < REPLICATES; r++) {
			const rep = `r${r}`;
			const baseBinding = validateForwardProducerBinding(base.ctx, rep, 0, ROOTS);
			const guardBinding = validateForwardProducerBinding(guarded.ctx, rep, 0, ROOTS);
			assert(baseBinding.ok && guardBinding.ok, `binding failed: ${!baseBinding.ok ? baseBinding.message : !guardBinding.ok ? guardBinding.message : ''}`);
			for (let o = 0; o < ROOTS; o++) {
				totalRoots += 1;
				const tracker = new PlanarOwnershipTracker(ownedWords);
				// Per branch: parted wavelengths share only what came before they parted.
				const history = new PlanarBranchHistory();
				const observed: { classification: ReturnType<PlanarOwnershipTracker['classification']>; event: Extract<PlanarWalkDiagnosticEvent, { kind: 'opaque' }>; third: string | null; eastPair: boolean }[] = [];
				tracker.reset();
				const baseRes = traceForwardRoot(base.ctx, rep, o, baseBinding, undefined, (event) => {
					if (event.kind !== 'opaque') {
						history.observe(event);
						tracker.observe(event);
						return;
					}
					const classification = tracker.classification(event.insidePaths);
					// The arrival is itself the third event of light that lands while still in the solid.
					history.observe(event);
					const events = history.current();
					const first = events.find((e) => e.kind === 'sheet' && e.outcome === 'transmit' && e.path.includes('pane-east'));
					const entry = events.find((e) => e.kind === 'dielectric' && e.side === 'front' && e.event === 'transmission' && e.path.includes('exhibit-glass-block'));
					const firstIdx = first ? events.indexOf(first) : -1;
					const entryIdx = entry ? events.indexOf(entry) : -1;
					const eastPair = firstIdx >= 0 && entryIdx > firstIdx;
					const thirdEvent = eastPair ? events[entryIdx + 1] : undefined;
					const third = eastPair ? tagOf(thirdEvent?.kind === 'opaque' ? thirdEvent.path : thirdEvent?.path) : null;
					tracker.observe(event);
					if (event.deposited) observed.push({ classification, event, third, eastPair });
				});
				const bundleSinks = baseRes.rawHistory.sink.filter((sink) => sink.payload.kind !== 'no-deposit');
				assert.equal(bundleSinks.length, observed.length, 'observer deposit count mismatch');
				const guardRes = traceForwardRoot(guarded.ctx, rep, o, guardBinding);
				const guardSinks = guardRes.rawHistory.sink.filter((sink) => sink.payload.kind !== 'no-deposit');
				// Per-root guard deposits must be exactly those observed deposits not owned by planar words.
				const expectedIndices = observed.flatMap((entry, index) =>
					entry.classification.owned ? [] : [index],
				);

				let localIndex = 0;
				for (const entry of observed) {
					const { payload } = bundleSinks[localIndex]!;
					const rgb =
						payload.kind === 'spectral-bundle'
							? projectSpectralBundle(payload)
							: (payload as { readonly linearRgb: readonly number[] }).linearRgb;
					const score = 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
					const broadSelected = entry.eastPair && entry.third !== null;
					samples.push({
						seed,
						replicate: r,
						score,
						label: entry.classification.label,
						broadThird: entry.third,
						exactOwned: entry.classification.owned,
						broadEastPair: entry.eastPair,
						broadSelected,
					});
					totalDeposits += 1;
					localIndex += 1;
				}
				// Compare destination address and full payload, not only counts or paths:
				// two deposits on the same occurrence can still differ by footprint and spectrum.
				const sinkKey = (sink: (typeof bundleSinks)[number]) =>
					`${JSON.stringify(sink.address)}\u0000${JSON.stringify(sink.payload)}`;
				const expectedKeys = expectedIndices.map((index) => sinkKey(bundleSinks[index]!)).sort();
				const guardKeys = guardSinks.map(sinkKey).sort();
				if (
					expectedKeys.length !== guardKeys.length ||
					expectedKeys.some((key, index) => key !== guardKeys[index])
				) {
					exactGuardChecked = false;
					guardMismatchSamples.push(
						`seed=${seed} rep=${rep} ord=${o} expected=${expectedKeys.join('|').slice(0, 240)} guard=${guardKeys.join('|').slice(0, 240)}`,
					);
				}
			}
		}
	} finally {
		scene.dispose();
	}
}

function summary(selected: (s: Sample) => boolean) {
	// Scores are already per-root weighted values; here each sample is one deposit.
	// Report deposit count and summed luminance score for attribution only.
	const chosen = samples.filter(selected);
	return {
		deposits: chosen.length,
		luminance: chosen.reduce((sum, s) => sum + s.score, 0),
	};
}

const labels = new Map<string, { deposits: number; luminance: number; owned: boolean }>();
for (const s of samples) {
	let entry = labels.get(s.label);
	if (!entry) labels.set(s.label, (entry = { deposits: 0, luminance: 0, owned: s.exactOwned }));
	entry.deposits += 1;
	entry.luminance += s.score;
}
const labelSummary = Object.fromEntries(
	[...labels.entries()].sort((a, b) => b[1].luminance - a[1].luminance),
);
const exactTotal = summary(() => true);
const exactSelected = summary((s) => s.exactOwned);
const exactComplement = summary((s) => !s.exactOwned);
const broadSelected = summary((s) => s.broadSelected);
const broadNotExact = samples.filter((s) => s.broadSelected && !s.exactOwned);
const exactNotBroad = samples.filter((s) => s.exactOwned && !s.broadSelected);
const breakdown = (rows: Sample[]) => {
	const map = new Map<string, { deposits: number; luminance: number }>();
	for (const s of rows) {
		const entry = map.get(s.label) ?? { deposits: 0, luminance: 0 };
		entry.deposits += 1;
		entry.luminance += s.score;
		map.set(s.label, entry);
	}
	return Object.fromEntries(map);
};

// Replicate totals per development seed: matched R8 noise of total and residual flux.
function seedTotals() {
	return SEEDS.map((seed) => {
		const rep = Array.from({ length: REPLICATES }, () => ({ total: 0, exactSel: 0, exactRes: 0, broadSel: 0, broadRes: 0 }));
		for (const s of samples) {
			if (s.seed !== seed) continue;
			const r = rep[s.replicate]!;
			r.total += s.score;
			if (s.exactOwned) r.exactSel += s.score; else r.exactRes += s.score;
			if (s.broadSelected) r.broadSel += s.score; else r.broadRes += s.score;
		}
		const stats = (pick: (r: (typeof rep)[number]) => number) => {
			const vals = rep.map(pick);
			const mean = vals.reduce((a, v) => a + v, 0) / vals.length;
			const se = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / (vals.length * (vals.length - 1)));
			return { mean, se, ratio: mean > 0 ? se / mean : 0 };
		};
		return { seed, total: stats((r) => r.total), exactSelected: stats((r) => r.exactSel), exactResidual: stats((r) => r.exactRes), broadSelected: stats((r) => r.broadSel), broadResidual: stats((r) => r.broadRes) };
	});
}

return {
	mode,
	seeds: SEEDS,
	replicates: REPLICATES,
	rootsPerReplicate: ROOTS,
	totalRoots,
	totalDeposits,
	exactGuardChecked,
	guardMismatchCount: guardMismatchSamples.length,
	guardMismatchSamples: guardMismatchSamples.slice(0, 5),
	exactTotal,
	exactSelected,
	exactComplement,
	broadSelected,
	exactNotBroad: { deposits: exactNotBroad.length, luminance: exactNotBroad.reduce((a, s) => a + s.score, 0), labels: breakdown(exactNotBroad) },
	broadNotExact: { deposits: broadNotExact.length, luminance: broadNotExact.reduce((a, s) => a + s.score, 0), labels: breakdown(broadNotExact) },
	labels: labelSummary,
	freshSeedReplicateTotals: seedTotals(),
};
}

const result = {
	contract: 'g4-cp3c2-ownership/v2',
	modes: [await run('spectral-first'), await run('rgb-control')],
};
for (const m of result.modes) console.log(JSON.stringify({ ...m, freshSeedReplicateTotals: undefined }, null, 1));
for (const { mode, guardMismatchCount } of result.modes) assert.equal(guardMismatchCount, 0, mode);
const outPath = new URL('./c2-ownership-result.json', import.meta.url);
writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
