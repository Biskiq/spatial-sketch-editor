/** WS8 · the compact U table answers exactly what the explicit events would. */
import { describe, expect, it } from 'vitest';
import { tangentFrame } from '$lib/render/emitters/sampling';
import type { SurfaceShading } from '$lib/render/optics/types';
import { projection } from '$lib/render/transport/spectrum';
import { toLocal } from '$lib/render/transport/context';
import { createProductionUCollector } from '$lib/render/g4/production-u-store';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
} from '$lib/render/g4/receiver-families';
import { evaluateExactResponse, type Dir } from '$lib/render/g4/response-eval';
import { SpectralLanes, spectralBundleLanes } from '$lib/render/g4/wavelength-lanes';
import {
	queryUReceiver,
	relightUReceiverStore,
	type UReceiverIncidentEvent,
	type UReceiverStore,
} from '$lib/render/g4/u-receiver';
import { U_MOMENT_STRIDE } from '$lib/render/g4/u-receiver-table';
import { CHARLIE_SHADING, COUPLED_SHADING } from './stage-3b-fixtures';

type CollectorInput = Parameters<typeof createProductionUCollector>[0];
type Side = 'front' | 'back';

const PLAIN: SurfaceShading = {
	rho: [0.6, 0.4, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.4,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};
const metal = (base: SurfaceShading, metalness: number): SurfaceShading => ({
	...base,
	metalness,
	rho: base.rho.map((value) => value * (1 - metalness)) as [number, number, number],
	f0: base.f0.map((value, c) => value * (1 - metalness) + base.rho[c]! * metalness) as [
		number,
		number,
		number,
	],
});

const AREA = 0.25;
const SOURCES = ['key', 'fill'];
const ROOTS = { key: 64, fill: 48 };

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** Leaves `lit` and `dark`, and paths that land on `lit` zero to three times. */
function scene(shading: SurfaceShading, side: Side, seed = 7) {
	const next = random(seed);
	const normal: [number, number, number] = side === 'back' ? [0, -1, 0] : [0, 1, 0];
	const roots = SOURCES.flatMap((sourceId) =>
		Array.from({ length: ROOTS[sourceId as keyof typeof ROOTS] }, () => ({
			deposits: Array.from({ length: Math.floor(next() * 4) }, () => {
				const lanes = new SpectralLanes(8, next());
				lanes.scale([0.9 * next(), 0.5, 0.3 + 0.5 * next()]);
				if (next() < 0.3) lanes.collapse();
				const cosine = 0.02 + 0.98 * next();
				const angle = 2 * Math.PI * next();
				const flat = Math.sqrt(1 - cosine * cosine);
				return {
					sourceId,
					leafId: 'lit',
					payload: lanes.payload('b', 'radiometric-extensive'),
					incomingDirection: [
						flat * Math.cos(angle),
						normal[1] * cosine,
						flat * Math.sin(angle),
					] as [number, number, number],
					address: { shadingNormal: normal },
				};
			}),
		})),
	);
	const cells = ['lit', 'dark'].map((cellId) => ({
		cellId,
		isLeaf: true,
		side,
		coveredAreaM2: AREA,
	}));
	const input = {
		mesh: { cells },
		bindings: [{ patchKey: 'p', material: 'm' }],
		leafPatchKeys: { lit: 'p', dark: 'p' },
		shadingByMaterialId: new Map([['m', shading]]),
		spectralMode: 'spectral-first',
		sourceIds: SOURCES,
		basisKey: 'basis',
		snapshotKey: 'snapshot',
		partitionGeneration: 'partition',
		sourcesKey: 'sources',
	} as unknown as CollectorInput;
	return { roots, input, normal };
}

type Root = ReturnType<typeof scene>['roots'][number];

function build(input: CollectorInput, roots: readonly Root[]) {
	const collector = createProductionUCollector(input);
	for (const closedRoot of roots)
		collector.collect({ closedRoot } as unknown as Parameters<typeof collector.collect>[0]);
	const steps = collector.buildSteps({ totalRootsBySource: ROOTS });
	let step = steps.next();
	while (!step.done) step = steps.next();
	return { collector, outcome: step.value };
}

/** One explicit event per wavelength: the reference the table must match. */
function events(roots: readonly Root[], shading: SurfaceShading, side: Side) {
	const family = classifyProductionReceiverFamily(shading)!.family;
	return roots.flatMap((root, r) =>
		root.deposits.flatMap((deposit, d) => {
			const normal = deposit.address.shadingNormal;
			const [tx, bx] = tangentFrame(normal);
			const direction = toLocal(deposit.incomingDirection, tx, bx, normal) as Dir;
			return spectralBundleLanes(deposit.payload).map(
				({ wavelengthNm, extensiveWeight }, j): UReceiverIncidentEvent => {
					const share =
						extensiveWeight / (AREA * ROOTS[deposit.sourceId as keyof typeof ROOTS]);
					return {
						eventId: `${r}:${d}:${j}`,
						sourceId: deposit.sourceId,
						family,
						side,
						direction,
						power: share,
						kind: 'spectral',
						wavelengthNm,
						measure: share,
					};
				},
			);
		}),
	);
}

const ask = (
	store: UReceiverStore,
	leafId: string,
	side: Side,
	outgoingDirection: Dir,
	sourceIds: readonly string[] = SOURCES,
) => {
	const result = queryUReceiver(store, {
		contract: 'g4-u-receiver-query/v1',
		point: { kind: 's1-chart', chartKey: 'c', point: [0, 0], side, leafId },
		expected: { ...store.identity, leafId },
		family: store.table!.responses[0]!.family,
		sourceIds,
		outgoingDirection,
	});
	if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
	return result;
};

const EXITS: readonly Dir[] = [
	[0, 0, 1],
	[0.6, 0, 0.8],
	[-0.3, 0.9, Math.sqrt(1 - 0.9)],
	[0.995, 0, Math.sqrt(1 - 0.995 ** 2)],
];

const CASES: readonly (readonly [string, SurfaceShading])[] = [
	...[0, 0.02, 0.5, 0.98].map(
		(m) => [`plain metalness ${m}`, metal(PLAIN, m)] as readonly [string, SurfaceShading],
	),
	...[0, 0.02, 0.5, 0.98].map(
		(m) =>
			[
				`layered metalness ${m}`,
				metal(COUPLED_SHADING as unknown as SurfaceShading, m),
			] as readonly [string, SurfaceShading],
	),
	['sheen', CHARLIE_SHADING as unknown as SurfaceShading],
];

describe('WS8 compact U table', () => {
	for (const [name, shading] of CASES)
		for (const side of ['front', 'back'] as const)
			it(`matches the explicit events for ${name}, ${side} side`, () => {
				const { roots, input } = scene(shading, side);
				const { outcome } = build(input, roots);
				expect(outcome.withheldReason).toBeNull();
				const store = outcome.store!;
				const reference = events(roots, shading, side);
				const response = productionReceiverDescriptor({
					id: 'reference',
					shading,
					spectral: 'spectral-first',
					materialGeneration: 'g',
					frameGeneration: 'f',
					side,
				});
				for (const wo of EXITS)
					for (const sourceId of SOURCES) {
						const lit = reference.filter((event) => event.sourceId === sourceId);
						const exact = evaluateExactResponse(response, lit, wo).rgb;
						const answer = ask(store, 'lit', side, wo, [sourceId]);
						const scale = Math.max(...exact.map(Math.abs));
						expect(scale).toBeGreaterThan(0);
						exact.forEach((value, c) =>
							expect(Math.abs(answer.rgb[c]! - value)).toBeLessThan(1e-11 * scale),
						);
						const power = lit.reduce((sum, event) => sum + event.power, 0);
						expect(answer.incidentPower / power).toBeCloseTo(1, 11);
					}
			});

	it('gives a metal without diffuse light no leaf at all', () => {
		const { input } = scene(metal(PLAIN, 1), 'front');
		expect(createProductionUCollector(input).active).toBe(false);
	});

	it('keeps negative channels and answers dark cells with a sampled zero', () => {
		const { input, normal } = scene(PLAIN, 'front');
		const node = Array.from({ length: 800 }, (_, i) => i).find((i) =>
			projection(380.25 + i / 2).some((value) => value < 0),
		)!;
		const deposit = {
			sourceId: 'key',
			leafId: 'lit',
			payload: {
				kind: 'spectral-bundle',
				spectralBasisId: 'b',
				measureTag: 'radiometric-extensive',
				laneCount: 1,
				firstNode: node,
				weights: [1],
			},
			incomingDirection: normal,
			address: { shadingNormal: normal },
		};
		const { outcome } = build(input, [{ deposits: [deposit] } as unknown as Root]);
		const lit = ask(outcome.store!, 'lit', 'front', [0, 0, 1]);
		expect(lit.rgb.some((value) => value < 0)).toBe(true);
		expect(lit.labels).toContain('signed-negative-lobe-preserved');
		const dark = ask(outcome.store!, 'dark', 'front', [0, 0, 1]);
		expect(dark).toMatchObject({ sampledZero: true, rgb: [0, 0, 0], coverage: 'sampled-zero' });
		// One lit pair of the four gets a row.
		expect(outcome.store!.table!.momentKeys).toHaveLength(1);
	});

	it('measures the covariance of the mean over roots, not over landings', () => {
		const { roots, input } = scene(PLAIN, 'front');
		const table = build(input, roots).outcome.store!.table!;
		const n = ROOTS.key;
		// Per-root contribution to the first moment, from the explicit events of that root alone.
		const response = table.responses[0]!;
		const wo: Dir = [0, 0, 1];
		const total = evaluateExactResponse(response, events(roots.slice(0, n), PLAIN, 'front'), wo).rgb;
		const exit = total[0]! / table.moments[0]!;
		const samples = roots
			.slice(0, n)
			.map((root) =>
				evaluateExactResponse(response, events([root], PLAIN, 'front'), wo).rgb.map(
					(value) => (value * n) / exit,
				),
			);
		const mean = [0, 1, 2].map((c) => samples.reduce((sum, s) => sum + s[c]!, 0) / n);
		let slot = 4;
		for (let c = 0; c < 3; c++)
			for (let d = c; d < 3; d++, slot++) {
				const covariance =
					samples.reduce((sum, s) => sum + (s[c]! - mean[c]!) * (s[d]! - mean[d]!), 0) /
					(n * (n - 1));
				expect(table.moments[slot]! / covariance).toBeCloseTo(1, 9);
			}
		expect(table.moments.length).toBe(table.momentKeys.length * U_MOMENT_STRIDE);
	});

	it('relights by source gain without tracing, and names the new light', () => {
		for (const shading of [PLAIN, CHARLIE_SHADING as unknown as SurfaceShading]) {
			const { roots, input } = scene(shading, 'front');
			const store = build(input, roots).outcome.store!;
			const relit = relightUReceiverStore(store, { key: 2.5, fill: 0 });
			const [key] = ['key'].map((id) => ask(store, 'lit', 'front', EXITS[1]!, [id]));
			const after = ask(relit, 'lit', 'front', EXITS[1]!);
			after.rgb.forEach((value, c) => expect(value / (2.5 * key!.rgb[c]!)).toBeCloseTo(1, 12));
			expect(relit.identity.fieldGeneration).not.toBe(store.identity.fieldGeneration);
			expect(relit.table!.moments).toBe(store.table!.moments);
			expect(relightUReceiverStore(store, { key: 1, fill: 1 })).toBe(store);
		}
	});

	it('withholds every bit of U light, and frees it, when memory is refused', () => {
		const { roots, input } = scene(PLAIN, 'front');
		let asked = 0;
		const { collector, outcome } = build(
			{ ...input, reserve: (bytes) => (asked = bytes) < 60_000 },
			roots,
		);
		expect(asked).toBeGreaterThan(60_000);
		expect(outcome).toMatchObject({ store: null, withheldReason: 'u-store-capacity', bytes: 0 });
		expect(collector.bytes).toBe(0);
	});

	it('refuses stale identity, the other side, and an unknown source', () => {
		const { roots, input } = scene(PLAIN, 'front');
		const store = build(input, roots).outcome.store!;
		expect(() => ask(store, 'lit', 'back', [0, 0, 1])).toThrow('support-mismatch');
		expect(() => ask(store, 'lit', 'front', [0, 0, 1], ['other'])).toThrow('evidence-unavailable');
		const stale = { ...store.identity, leafId: 'lit', materialGeneration: 'old' };
		expect(
			queryUReceiver(store, {
				contract: 'g4-u-receiver-query/v1',
				point: { kind: 's1-chart', chartKey: 'c', point: [0, 0], side: 'front', leafId: 'lit' },
				expected: stale,
				family: store.table!.responses[0]!.family,
				sourceIds: SOURCES,
				outgoingDirection: [0, 0, 1],
			}),
		).toMatchObject({ ok: false, reason: 'material-generation-mismatch' });
	});
});
