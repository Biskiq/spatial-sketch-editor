/** WS8 · the compact U table answers exactly what the explicit events would. */
import { describe, expect, it } from 'vitest';
import { tangentFrame } from '$lib/render/emitters/sampling';
import type { SurfaceShading } from '$lib/render/optics/types';
import { LAMBDA_PDF, projection, upsample } from '$lib/render/transport/spectrum';
import { toLocal } from '$lib/render/transport/context';
import { createProductionUCollector } from '$lib/render/g4/production-u-store';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
} from '$lib/render/g4/receiver-families';
import { evaluateExactResponse, type Dir } from '$lib/render/g4/response-eval';
import {
	SpectralLanes,
	nodeWavelength,
	spectralBundleLanes,
} from '$lib/render/g4/wavelength-lanes';
import {
	queryUReceiver,
	relightUReceiverStore,
	type UReceiverIncidentEvent,
	type UReceiverStore,
} from '$lib/render/g4/u-receiver';
import {
	U_MOMENT_STRIDE,
	evaluateUReceiverTable,
	evaluateUReceiverTableAt,
	validateUReceiverTable,
	type UReceiverTable,
} from '$lib/render/g4/u-receiver-table';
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

function build(input: CollectorInput, roots: readonly Root[], last = false) {
	const collector = createProductionUCollector(input);
	for (const closedRoot of roots)
		collector.collect({ closedRoot } as unknown as Parameters<typeof collector.collect>[0]);
	const collected = collector.bytes;
	let peak = 0;
	const charge = (bytes: number) => ((peak = bytes), true);
	const steps = collector.buildSteps({ totalRootsBySource: ROOTS, last, charge });
	let step = steps.next();
	while (!step.done) step = steps.next();
	return { collector, collected, peak, outcome: step.value };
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
					const share = extensiveWeight / (AREA * ROOTS[deposit.sourceId as keyof typeof ROOTS]);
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

	it('withholds everything when gathered light comes from behind its cell', () => {
		const { input, normal, roots } = scene(PLAIN, 'front');
		const { payload, leafId } = roots.flatMap((root) => root.deposits)[0]!;
		const gather = (away: number) => {
			const collector = createProductionUCollector(input);
			const incomingDirection: [number, number, number] = [0, 0, 0];
			for (let c = 0; c < 3; c++) incomingDirection[c] = away * normal[c]!;
			collector.collectGathered({
				sourceId: 'key',
				leafId,
				payload,
				incomingDirection,
				shadingNormal: [normal[0]!, normal[1]!, normal[2]!],
			});
			const steps = collector.buildSteps({
				totalRootsBySource: ROOTS,
				gatheredSamples: { key: 8 },
				last: true,
				charge: () => true,
			});
			let step = steps.next();
			while (!step.done) step = steps.next();
			return step.value;
		};
		expect(gather(1)).toMatchObject({ withheldReason: null });
		expect(gather(-1)).toMatchObject({
			store: null,
			withheldReason: 'u-store-gathered-from-behind',
		});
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

	it('scales moments, power and every band of a brighter sky by 1.5, and nothing of the other source', () => {
		for (const shading of [PLAIN, CHARLIE_SHADING as unknown as SurfaceShading]) {
			const { roots, input } = scene(shading, 'front');
			const store = build({ ...input, keepSpectrum: true }, roots).outcome.store!;
			const table = store.table!;
			const relit = relightUReceiverStore(store, { key: 1.5, fill: 1 }).table!;
			expect(relit.spectrum).toBe(table.spectrum);
			expect(table.spectrum).toBeDefined();
			const leaf = table.leafIds.indexOf('lit');
			for (const [id, gain] of [['key', 1.5], ['fill', 1]] as const) {
				const source = table.sourceIds.indexOf(id);
				for (const wo of EXITS) {
					const [before, after] = [table, relit].map((own) => evaluateUReceiverTable(own, leaf, source, wo));
					expect(after!.incidentPower).toBeCloseTo(gain * before!.incidentPower, 9);
					after!.rgb.forEach((value, c) => expect(value).toBeCloseTo(gain * before!.rgb[c]!, 12));
					for (const nm of [410, 480, 550, 620, 690]) {
						const band = evaluateUReceiverTableAt(table, leaf, source, wo, nm)!;
						evaluateUReceiverTableAt(relit, leaf, source, wo, nm)!.forEach((value, c) =>
							expect(value).toBeCloseTo(gain * band[c]!, 12),
						);
					}
				}
			}
		}
	});

	it('still refuses bad gains and changed rows over a table that passed', () => {
		const { roots, input } = scene(PLAIN, 'front');
		const table = build(input, roots).outcome.store!.table!;
		const codes = (change: Partial<UReceiverTable>) =>
			validateUReceiverTable({ ...table, ...change }).map((issue) => issue.code);
		expect(codes({})).toEqual([]);
		expect(codes({ gains: [-1, 1] })).toEqual(['invalid-source-gain']);
		expect(codes({ leafIds: [...table.leafIds, 'more'] })).toEqual(['invalid-u-table-leaves']);
		const moments = table.moments.slice();
		moments[0] = Number.NaN;
		expect(codes({ moments })).toEqual(['non-finite-u-table']);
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

	it('keeps a leaf that was split after the geometry was built, and counts one nobody can name', () => {
		const { input } = scene(PLAIN, 'front');
		const split = (cellId: string, baseCellId: string) => ({
			cellId,
			baseCellId,
			isLeaf: true,
			side: 'front',
			coveredAreaM2: AREA / 4,
		});
		const cells = [
			...input.mesh.cells.map((cell) => ({ ...cell, isLeaf: cell.cellId !== 'lit' })),
			...['a', 'b', 'c', 'd'].map((name) => split(`lit/${name}`, 'lit')),
			split('stray', 'unknown'),
		];
		const { collector, outcome } = build({ ...input, mesh: { cells } } as unknown as CollectorInput, []);
		expect(outcome.store!.table!.leafIds).toEqual(['dark', 'lit/a', 'lit/b', 'lit/c', 'lit/d']);
		expect(collector.withheldLeafCount).toBe(1);
	});

	it('frees collected rows as the last build reads them, and answers the same', () => {
		for (const shading of [PLAIN, CHARLIE_SHADING]) {
			const { roots, input } = scene(shading, 'front');
			const spectral = { ...input, keepSpectrum: true };
			const kept = build(spectral, roots);
			const freed = build(spectral, roots, true);
			expect(freed.outcome.store!.table).toEqual(kept.outcome.store!.table);
			expect(kept.collector.bytes).toBe(kept.collected);
			expect(freed.collector.bytes).toBeLessThan(freed.collected / 5);
			// Sheen rows are the last to go, so only separable rows lower the peak.
			const saved = kept.peak - freed.peak;
			if (shading === PLAIN) expect(saved).toBeGreaterThan(0);
			else expect(saved).toBe(0);
			expect(() =>
				freed.collector.collect({ closedRoot: roots[0]! } as unknown as Parameters<
					typeof freed.collector.collect
				>[0]),
			).toThrow('closed');
		}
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

	const LAMBERT: SurfaceShading = { ...PLAIN, f0: [0, 0, 0] };
	/** What eye paths of one wavelength each see on average, through glass of colour `tint`. */
	const throughGlass = (
		store: UReceiverStore,
		wo: Dir,
		tint: readonly [number, number, number],
		light: (lambda: number) => readonly number[],
	) => {
		const sum = [0, 0, 0];
		for (let node = 0; node < 800; node++) {
			const lambda = nodeWavelength(node);
			const seen = light(lambda);
			for (let c = 0; c < 3; c++) sum[c]! += (upsample(tint, lambda) * seen[c]!) / 800;
		}
		return sum;
	};

	for (const [name, shading] of [
		['a matte wall', LAMBERT],
		['a glossy wall', PLAIN],
		['sheen', CHARLIE_SHADING as unknown as SurfaceShading],
	] as const)
		it(`keeps the colour of light on ${name} seen through dispersive glass`, () => {
			const { input, normal } = scene(shading, 'front');
			// Every wavelength once, half as whole bundles and half as the hero alone, so what is
			// left is the bands' own error and no sampling noise.
			const roots = Array.from({ length: 1600 }, (_, i) => {
				const lanes = new SpectralLanes(8, ((i % 800) + 0.5) / 800);
				lanes.scale([0.9, 0.5, 0.3]);
				if (i >= 800) lanes.collapse();
				return {
					deposits: [
						{
							sourceId: 'key',
							leafId: 'lit',
							payload: lanes.payload('b', 'radiometric-extensive'),
							incomingDirection: [0.6, normal[1] * 0.8, 0],
							address: { shadingNormal: normal },
						},
					],
				} as unknown as Root;
			});
			const { outcome } = build({ ...input, keepSpectrum: true }, roots);
			expect(outcome.withheldReason).toBeNull();
			const store = outcome.store!;
			const table = store.table!;
			const lit = table.leafIds.indexOf('lit');
			const wo = EXITS[1]!;
			const response = productionReceiverDescriptor({
				id: 'reference',
				shading,
				spectral: 'spectral-first',
				materialGeneration: 'g',
				frameGeneration: 'f',
				side: 'front',
				explicit: true,
			});
			const reference = events(roots, shading, 'front').filter((event) => event.sourceId === 'key');
			const banded = (lambda: number) =>
				evaluateUReceiverTableAt(table, lit, table.sourceIds.indexOf('key'), wo, lambda)!;
			let worstBanded = 0;
			for (const tint of [
				[1, 1, 1],
				[0.9, 0.2, 0.05],
				[0.1, 0.8, 0.3],
				[0.05, 0.2, 0.9],
			] as const) {
				const exact = evaluateExactResponse(
					response,
					reference.map((event) =>
						event.kind === 'spectral'
							? { ...event, measure: event.measure * upsample(tint, event.wavelengthNm) }
							: event,
					),
					wo,
				).rgb;
				const scale = Math.max(...exact.map(Math.abs));
				const error = (light: (lambda: number) => readonly number[]) =>
					Math.max(
						...throughGlass(store, wo, tint, light).map(
							(value, c) => Math.abs(value - exact[c]!) / scale,
						),
					);
				if (tint[0] === 1 && tint[1] === 1) expect(error(banded)).toBeLessThan(1e-6);
				worstBanded = Math.max(worstBanded, error(banded));
			}
			expect(worstBanded).toBeLessThan(0.01);
		});

	it('reads light of one narrow colour only on eye paths of that colour', () => {
		const { input, normal } = scene(LAMBERT, 'front');
		const lanes = new SpectralLanes(8, 0.21);
		lanes.collapse();
		const root = {
			deposits: [
				{
					sourceId: 'key',
					leafId: 'lit',
					payload: lanes.payload('b', 'radiometric-extensive'),
					incomingDirection: normal,
					address: { shadingNormal: normal },
				},
			],
		} as unknown as Root;
		const table = build({ ...input, keepSpectrum: true }, [root]).outcome.store!.table!;
		const lit = table.leafIds.indexOf('lit');
		const at = (lambda: number) => evaluateUReceiverTableAt(table, lit, 0, [0, 0, 1], lambda)!;
		expect(at(lanes.heroNm).some((value) => value !== 0)).toBe(true);
		for (const lambda of [400, 540, 590, 650]) expect(at(lambda)).toEqual([0, 0, 0]);
	});

	it('keeps no spectrum, and no matte leaf, unless a spectral eye path can need them', () => {
		const matte = scene(LAMBERT, 'front');
		expect(createProductionUCollector(matte.input).active).toBe(false);
		const { roots, input } = scene(PLAIN, 'front');
		const table = build(input, roots).outcome.store!.table!;
		expect(table.spectrum).toBeUndefined();
		expect(evaluateUReceiverTableAt(table, 0, 0, [0, 0, 1], 550)).toBeNull();
	});
});
