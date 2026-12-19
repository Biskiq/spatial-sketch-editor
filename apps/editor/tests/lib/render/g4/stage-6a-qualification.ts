/**
 * Stage 6a · integration evidence. Drives the production producer, worker
 * host, client, controller and publication binding on representative scenes
 * and records accuracy, per-update variability, temporal stability, fallback,
 * memory, timings, paired performance and W8 lifecycle counters.
 *
 * Accuracy is established before any performance figure: each run reports
 * its analytic flux z-score against its own sampling-law-aware standard error.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import type { SurfaceShading } from '$lib/render/optics/types';
import {
	DEFAULT_CAUSTIC_BUDGET,
	produceCaustic,
	type CausticBudget,
	type CausticJob,
	type CausticOutcome,
	type CausticReleaseState,
} from '$lib/render/g4/caustic-producer';
import { CAUSTIC_MODES, CAUSTIC_MODE_REGISTRY_VERSION } from '$lib/render/g4/caustic-modes';
import { createRootRandomStream, referenceDraw } from '$lib/render/g4/forward-rng';
import { BOUNCE_DIMENSION_SLOTS, bounceDimension } from '$lib/render/g4/sampling-plan';
import { lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { makeSamplingPlan, makeSnapshot } from './g4-fixtures';
import {
	ANALYTIC_CAUSTIC_FLUX,
	PRODUCTION_OPTIONS,
	SUN_E,
	mirrorScene,
	opaqueShading,
} from './stage-6a-fixtures';
import { SceneWorker, setup, until } from './stage-6a-worker-harness';

type Published = Extract<CausticOutcome, { status: 'published' }>;
const COS45 = Math.SQRT1_2;
const round = (value: number, digits = 4) => Number(value.toPrecision(digits));

// ─── Field helpers ──────────────────────────────────────────────────────────

/** Flux per occurrence (luminance-free green channel, W) and its covered area. */
function fluxByOccurrence(outcome: Published) {
	const { field, mesh } = outcome.candidate;
	const pathOf = new Map(mesh.cells.map((cell) => [cell.cellId, cell.occurrencePath]));
	const out = new Map<string, { flux: number; area: number }>();
	for (const id of field.cellIds) {
		const cell = field.cells[id]!;
		const path = pathOf.get(id)!;
		const entry = out.get(path) ?? { flux: 0, area: 0 };
		entry.flux += cell.coveredAreaM2 * cell.combinedValues[1]!;
		entry.area += cell.coveredAreaM2;
		out.set(path, entry);
	}
	return out;
}

/** Floors are the 4×4 m receivers: 16 m² single-sided, 32 m² double-sided. */
const isFloorArea = (area: number) => Math.abs(area - 16) < 1e-6 || Math.abs(area - 32) < 1e-6;

function floorFluxes(outcome: Published): number[] {
	return [...fluxByOccurrence(outcome).values()]
		.filter((entry) => isFloorArea(entry.area))
		.map((entry) => entry.flux);
}

/** Leaf irradiance (green) on the floors, keyed by cell id. */
function floorField(outcome: Published): Map<string, number> {
	const { field, mesh } = outcome.candidate;
	const floors = new Set(
		[...fluxByOccurrence(outcome)].filter(([, e]) => isFloorArea(e.area)).map(([p]) => p),
	);
	const pathOf = new Map(mesh.cells.map((cell) => [cell.cellId, cell.occurrencePath]));
	const out = new Map<string, number>();
	for (const id of field.cellIds)
		if (floors.has(pathOf.get(id)!)) out.set(id, field.cells[id]!.combinedValues[1]!);
	return out;
}

function relativeL1(a: Map<string, number>, b: Map<string, number>): number | null {
	let diff = 0;
	let norm = 0;
	for (const [id, value] of a) {
		const other = b.get(id);
		if (other === undefined) return null;
		diff += Math.abs(value - other);
		norm += Math.abs(other);
	}
	return norm > 0 ? diff / norm : null;
}

// ─── Statistics ─────────────────────────────────────────────────────────────

function mean(values: readonly number[]) {
	return values.reduce((s, v) => s + v, 0) / values.length;
}
function sd(values: readonly number[]) {
	const m = mean(values);
	return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

/** Seeded percentile bootstrap and Student t 95% intervals of a paired mean. */
function pairedInterval(differences: readonly number[]) {
	let state = 0x6a6a6a6a;
	const rand = () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const n = differences.length;
	const boot: number[] = [];
	for (let b = 0; b < 10_000; b++) {
		let s = 0;
		for (let i = 0; i < n; i++) s += differences[Math.floor(rand() * n)]!;
		boot.push(s / n);
	}
	boot.sort((a, b) => a - b);
	const m = mean(differences);
	const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228][n - 2] ?? 1.96;
	const half = (T975 * sd(differences)) / Math.sqrt(n);
	return {
		n,
		meanSaving: m,
		bootstrap95: [boot[249]!, boot[9749]!] as const,
		t95: [m - half, m + half] as const,
		worstPair: Math.min(...differences),
	};
}

/** Adoption-gate disposition: positive paired 95% saving on both intervals, no worse pair. */
function disposition(interval: ReturnType<typeof pairedInterval>) {
	if (interval.n < 8) return 'inconclusive';
	if (interval.bootstrap95[0] > 0 && interval.t95[0] > 0)
		return interval.worstPair > 0 ? 'confirmed-improvement' : 'improvement-with-worst-pair-regression';
	if (interval.bootstrap95[1] < 0 && interval.t95[1] < 0) return 'confirmed-regression';
	return 'inconclusive';
}

// ─── Scenes ─────────────────────────────────────────────────────────────────

async function settledCabinet() {
	const fixture = await mirrorScene();
	const outcome = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	if (outcome.status !== 'published') throw new Error('cabinet D1 did not settle');
	return fixture;
}

/** A multi-room Hall: `rooms` 4×4 m rooms in a row, partition walls, one mirror per room. */
async function settledHall(rooms: number) {
	const floorMaterial = lambert(0.5, DoubleSide);
	(floorMaterial as { uuid: string }).uuid = 'hall-floor';
	const wallMaterial = lambert(0.6, DoubleSide);
	(wallMaterial as { uuid: string }).uuid = 'hall-wall';
	const mirrorMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	(mirrorMaterial as { uuid: string }).uuid = 'hall-mirror';
	const roots: Mesh[] = [];
	for (let i = 0; i < rooms; i++) {
		const x = i * 5;
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(x, 0, 0);
		const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMaterial);
		mirror.position.set(x - 1, 1, 0);
		mirror.rotation.y = Math.PI / 2;
		const wall = new Mesh(new BoxGeometry(0.1, 3, 4), wallMaterial);
		wall.position.set(x + 2.5, 1.5, 0);
		roots.push(floor, mirror, wall);
	}
	const world = opticalWorld(roots);
	await world.install();
	const host = createDiffuseHost(world.scene);
	host.installed(world.take());
	const shading: [string, SurfaceShading][] = [
		['hall-floor', opaqueShading({ rho: [0.5, 0.5, 0.5] })],
		['hall-wall', opaqueShading({ rho: [0.6, 0.6, 0.6] })],
		['hall-mirror', opaqueShading({ f0: [0.9, 0.9, 0.9], metalness: 1, roughness: 0 })],
	];
	const lights: DiffuseLight[] = [
		{ kind: 'distant', key: 'sun', direction: [COS45, COS45, 0], irradiance: [SUN_E, SUN_E, SUN_E] },
	];
	const sources: DiffuseSources = { sky: null, lights, key: 'sun' };
	const reflectance: DiffuseJob['reflectance'] = [
		['hall-floor', { rho: [0.5, 0.5, 0.5] }],
		['hall-wall', { rho: [0.6, 0.6, 0.6] }],
		['hall-mirror', { rho: [0, 0, 0] }],
	];
	const epoch = () => world.scene.epoch()!;
	const d1Job = (): DiffuseJob => ({
		options: PRODUCTION_OPTIONS,
		reflectance,
		sources,
		receivers: [],
		gatherRays: 0,
	});
	const settled = await host.run(1, epoch(), d1Job());
	if (settled.status !== 'published') throw new Error('hall D1 did not settle');
	const causticJob = (budget: Partial<CausticBudget>): CausticJob => ({
		revision: 'hall',
		sources,
		reflectance,
		options: PRODUCTION_OPTIONS,
		shading,
		budget,
	});
	return { world, host, epoch, causticJob };
}

type Runner = {
	world: { scene: Parameters<typeof produceCaustic>[0] };
	host: Parameters<typeof produceCaustic>[1];
	epoch: () => Parameters<typeof produceCaustic>[3];
	causticJob: (budget: Partial<CausticBudget>) => CausticJob;
};

async function update(scene: Runner, budget: Partial<CausticBudget>) {
	const released: CausticReleaseState[] = [];
	const wall = performance.now();
	const outcome = await produceCaustic(
		scene.world.scene,
		scene.host,
		2,
		scene.epoch(),
		// Explicit production defaults: shared fixtures default to a smaller test budget.
		scene.causticJob({ ...DEFAULT_CAUSTIC_BUDGET, ...budget }),
		() => false,
		{ onReleased: (state) => released.push(state) },
	);
	return { outcome, released: released.at(-1) ?? null, wallMs: performance.now() - wall };
}

function summary(outcome: CausticOutcome) {
	if (outcome.status !== 'published') return { status: outcome.status, reason: outcome.reason };
	const v = outcome.report.variability!;
	const se = v.meanFlux * v.meanFluxRelativeSe;
	return {
		status: outcome.status,
		cellSizeM: outcome.report.cellSizeM,
		roots: outcome.report.roots,
		reconstruction: outcome.report.reconstruction,
		meanFlux: round(v.meanFlux, 6),
		standardError: round(se, 4),
		relativeSe: round(v.meanFluxRelativeSe, 4),
		singleReplicateRelativeSd: round(v.singleReplicateRelativeSd, 4),
		labels: outcome.report.labels,
		timingsMs: Object.fromEntries(
			Object.entries(outcome.report.timingsMs).map(([k, t]) => [k, round(t, 4)]),
		),
		memory: outcome.report.memory,
	};
}

// ─── Visual sheet (PNG, node zlib only) ─────────────────────────────────────

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function u32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value >>> 0);
	return out;
}

function png(width: number, height: number, rgb: Uint8Array): Uint8Array {
	const crcTable = new Int32Array(256).map((_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c;
	});
	const crc = (bytes: Uint8Array) => {
		let c = -1;
		for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
		return (c ^ -1) >>> 0;
	};
	const chunk = (type: string, data: Uint8Array) => {
		const body = concat([new TextEncoder().encode(type), data]);
		return concat([u32(data.length), body, u32(crc(body))]);
	};
	const header = concat([u32(width), u32(height), new Uint8Array([8, 2, 0, 0, 0])]);
	const raw = new Uint8Array((width * 3 + 1) * height);
	for (let y = 0; y < height; y++)
		raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
	return concat([
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', new Uint8Array(deflateSync(raw))),
		chunk('IEND', new Uint8Array(0)),
	]);
}

/** Floor irradiance panels (inferno-like ramp), one per published update, side by side. */
function floorSheet(panels: readonly Published[], scale: number): Uint8Array {
	const size = 192;
	const gap = 8;
	const width = panels.length * size + (panels.length - 1) * gap;
	const rgb = new Uint8Array(width * size * 3).fill(24);
	const ramp = (t: number): [number, number, number] => {
		const x = Math.max(0, Math.min(1, t));
		return [255 * Math.min(1, 1.6 * x), 255 * Math.max(0, Math.min(1, 1.8 * x - 0.6)), 255 * Math.max(0, 2.5 * x - 1.5)];
	};
	panels.forEach((outcome, index) => {
		const values = floorField(outcome);
		const cells = new Map(outcome.candidate.mesh.cells.map((cell) => [cell.cellId, cell]));
		for (const [id, value] of values) {
			// Double-sided floors share chart coordinates: draw only the lit (front) face.
			const cell = cells.get(id)!;
			if (cell.side !== 'front') continue;
			const { uMin, uMax, vMin, vMax } = cell.bounds;
			const px = (u: number) => Math.round(((u + 2) / 4) * size);
			for (let y = px(vMin); y < px(vMax); y++)
				for (let x = px(uMin); x < px(uMax); x++) {
					if (x < 0 || y < 0 || x >= size || y >= size) continue;
					const o = (y * width + index * (size + gap) + x) * 3;
					const [r, g, b] = ramp(value / scale);
					rgb[o] = r;
					rgb[o + 1] = g;
					rgb[o + 2] = b;
				}
		}
	});
	return png(width, size, rgb);
}

// ─── Evidence sections ──────────────────────────────────────────────────────

async function accuracy() {
	const cabinet = await settledCabinet();
	const production = await update(cabinet, {});
	const coarse = await update(cabinet, { replicates: 8, rootsPerReplicate: 1024, cellSizeM: 0.25 });
	const out = (run: Awaited<ReturnType<typeof update>>) => {
		const s = summary(run.outcome);
		const { meanFlux, standardError } = s as { meanFlux?: number; standardError?: number };
		const z =
			meanFlux !== undefined && standardError
				? round((meanFlux - ANALYTIC_CAUSTIC_FLUX) / standardError, 4)
				: null;
		return { ...s, analyticFlux: round(ANALYTIC_CAUSTIC_FLUX, 6), z, wallMs: round(run.wallMs, 4), released: run.released };
	};
	return {
		scene: 'cabinet: Lambert floor 4×4 m, metal mirror 1 m² (f0 0.9, roughness 0) at 45° sun, E = 10',
		productionBudget: DEFAULT_CAUSTIC_BUDGET,
		production: out(production),
		coarseCellsFallback: out(coarse),
		published: [production.outcome, coarse.outcome].filter((o): o is Published => o.status === 'published'),
	};
}

/**
 * Note 2: successive accepted epochs reseed every replicate. The spread of
 * the update fluxes is compared with the per-update standard errors the
 * store reports (calibration), and successive floor fields are compared cell
 * by cell (temporal flicker of one update relative to the next).
 */
/** Student-t, 7 dof: two-sided 95% point, and P(|t| > 2). */
const T7_975 = 2.3646;
const T7_BEYOND_TWO = 0.0856;

async function temporal(updates: number, budget: Partial<CausticBudget>) {
	const fixture = await mirrorScene();
	const rows: {
		epoch: number;
		flux: number;
		se: number;
		z: number;
		selected: string;
		patchL1: number;
		successiveFieldL1: number | null;
	}[] = [];
	let previous: Map<string, number> | null = null;
	for (let k = 0; k < updates; k++) {
		if (k > 0) {
			await fixture.world.install();
			fixture.host.installed(fixture.world.take());
		}
		const settled = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		if (settled.status !== 'published') throw new Error('temporal D1 did not settle');
		const { outcome } = await update(fixture, budget);
		if (outcome.status !== 'published') throw new Error(`temporal update ${k}: ${JSON.stringify(outcome).slice(0, 600)}`);
		const v = outcome.report.variability!;
		const se = v.meanFlux * v.meanFluxRelativeSe;
		const field = floorField(outcome);
		rows.push({
			epoch: fixture.epoch().acceptance,
			flux: round(v.meanFlux, 6),
			se: round(se, 4),
			z: round((v.meanFlux - ANALYTIC_CAUSTIC_FLUX) / se, 4),
			selected: outcome.report.reconstruction!.selected,
			patchL1: round(outcome.report.reconstruction!.patchRelativeL1 ?? Number.NaN, 4),
			successiveFieldL1: previous ? round(relativeL1(field, previous) ?? Number.NaN, 4) : null,
		});
		previous = field;
	}
	const fluxes = rows.map((r) => r.flux);
	const ses = rows.map((r) => r.se);
	const crossUpdateSd = sd(fluxes);
	const rmsReportedSe = Math.sqrt(mean(ses.map((s) => s * s)));
	return {
		budget: { ...DEFAULT_CAUSTIC_BUDGET, ...budget },
		updates: rows,
		meanFlux: round(mean(fluxes), 6),
		analyticFlux: round(ANALYTIC_CAUSTIC_FLUX, 6),
		crossUpdateSd: round(crossUpdateSd, 4),
		rmsReportedSe: round(rmsReportedSe, 4),
		sdToSeRatio: round(crossUpdateSd / rmsReportedSe, 4),
		withinTwoSe: rows.filter((r) => Math.abs(r.z) <= 2).length,
		// With R replicates the per-update z is Student-t with R−1 dof (here 7), not normal:
		// a single update's 95% interval is ±2.365·SE, and |z| > 2 is expected 8.6% of the time.
		perUpdateZ: {
			dof: 7,
			t95: T7_975,
			beyondTwo: rows.filter((r) => Math.abs(r.z) > 2).length,
			expectedBeyondTwo: round(rows.length * T7_BEYOND_TWO, 3),
			beyondT95: rows.filter((r) => Math.abs(r.z) > T7_975).length,
			expectedBeyondT95: round(rows.length * 0.05, 3),
			maxAbsZ: round(Math.max(...rows.map((r) => Math.abs(r.z))), 4),
			// Bias check across updates: the pooled mean against the analytic flux.
			pooledMeanZ: round(
				(mean(fluxes) - ANALYTIC_CAUSTIC_FLUX) / (crossUpdateSd / Math.sqrt(rows.length)),
				4,
			),
		},
		neumannSelected: rows.filter((r) => r.selected === 'neumann-diffusion').length,
		meanSuccessiveFieldL1: round(
			mean(rows.flatMap((r) => (r.successiveFieldL1 === null ? [] : [r.successiveFieldL1]))),
			4,
		),
	};
}

async function hall(rooms: number, budget: Partial<CausticBudget>) {
	const scene = await settledHall(rooms);
	const run = await update(scene, budget);
	const s = summary(run.outcome);
	const floors = run.outcome.status === 'published' ? floorFluxes(run.outcome).sort((a, b) => a - b) : [];
	return {
		scene: `${rooms}-room Hall: 4×4 m rooms, 3 m partition walls, one mirror per room, 45° sun`,
		...s,
		perRoomFloorFlux: floors.map((f) => round(f, 5)),
		analyticPerRoom: round(ANALYTIC_CAUSTIC_FLUX, 6),
		wallMs: round(run.wallMs, 4),
		released: run.released,
	};
}

/** Paired AB/BA timing of the IID stream fast path versus the reference draw (equal output). */
function rngPaired(pairs: number, draws: number) {
	const plan = makeSamplingPlan(makeSnapshot());
	// As in transport: one stream per root, many draws per root.
	const drawsPerRoot = 64;
	const work = (fast: boolean) => {
		const started = performance.now();
		let acc = 0;
		for (let root = 0; root < draws / drawsPerRoot; root++) {
			const ordinal = root % 16;
			const stream = fast ? createRootRandomStream(plan, 'rep-0', ordinal) : null;
			for (let d = 0; d < drawsPerRoot; d++) {
				const bounce = d % 16;
				const slot = BOUNCE_DIMENSION_SLOTS[d % BOUNCE_DIMENSION_SLOTS.length]!;
				acc += stream
					? stream.bounce(bounce, slot, { role: 'bounce' })
					: referenceDraw(plan, {
							replicateId: 'rep-0',
							ordinal,
							role: 'bounce',
							lane: 0,
							bounce,
							eventDimension: bounceDimension(bounce, slot),
							rejectionAttempt: 0,
						});
			}
		}
		return { ms: performance.now() - started, acc };
	};
	work(true);
	work(false);
	const savings: number[] = [];
	let identical = true;
	for (let p = 0; p < pairs; p++) {
		const order = p % 2 === 0 ? [true, false] : [false, true];
		const result = new Map(order.map((fast) => [fast, work(fast)]));
		identical &&= result.get(true)!.acc === result.get(false)!.acc;
		savings.push(result.get(false)!.ms - result.get(true)!.ms);
	}
	const interval = pairedInterval(savings);
	return {
		comparison: 'reference draw − IID fast path, ms per batch',
		draws,
		identicalOutput: identical,
		...Object.fromEntries(
			Object.entries(interval).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => round(x)) : typeof v === 'number' ? round(v) : v]),
		),
		disposition: disposition(interval),
	};
}

/** W8 through the production worker path, with the integration-gate counters. */
async function lifecycle() {
	const state = setup({ replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.25 });
	const log: { step: string; status: string; starts: number; valid: boolean; binding: string; reason: string | null }[] = [];
	let wrongEpochFrames = 0;
	let staleInstalls = 0;
	let validFrames = 0;
	const frame = (view = 'view-a') => {
		const status = state.frame(view);
		if (status.state === 'valid') {
			validFrames++;
			// The same frame's request (read() is pure while the key is unchanged).
			const request = state.controller.read();
			// A shown layer the controller no longer offers is a stale install.
			if (!request) staleInstalls++;
			// A shown layer produced for another capture/epoch is wrong-epoch light.
			else {
				// The revision is the update key [scope, sources, shading]; scope = [epoch, capture].
				const [scope] = JSON.parse(request.identity.sceneRevision) as [string];
				const [, capture] = JSON.parse(scope) as [string, string];
				if (capture !== state.queries.dependencyKey()) wrongEpochFrames++;
			}
		}
		return status;
	};
	const settleAndPublish = async (step: string, expect: 'published' | 'absent' | 'withheld') => {
		const counter = () => state.controller.stats()[expect];
		const target = counter() + 1;
		frame();
		await until(() => counter() >= target, step);
		const status = frame();
		log.push({ step, status: state.controller.stats().lastStatus ?? 'none', starts: state.controller.stats().starts, valid: status.state === 'valid', binding: status.state, reason: status.reason ?? null });
	};
	try {
		await state.settle();
		await settleAndPublish('first update', 'published');
		const startsBeforeOrbit = state.controller.stats().starts;
		for (let i = 0; i < 24; i++) frame(`orbit-${i % 6}`);
		frame('resize-wide');
		const motionSolves = state.controller.stats().starts - startsBeforeOrbit;

		// Two-source gain: add a second distant source, then change its gain.
		(state.sources.lights as DiffuseLight[]).push({
			kind: 'distant',
			key: 'moon',
			direction: [-COS45, COS45, 0],
			irradiance: [2.5, 2.5, 2.5],
		});
		(state.sources as { key: string }).key = 'sun+moon';
		await state.settle();
		await settleAndPublish('second source added', 'published');
		(state.sources.lights[1] as { irradiance: number[] }).irradiance = [5, 5, 5];
		(state.sources as { key: string }).key = 'sun+moon@5';
		await state.settle();
		await settleAndPublish('second source gain', 'published');
		// Hidden then reborn source (ABA on the source set).
		(state.sources.lights as DiffuseLight[]).pop();
		(state.sources as { key: string }).key = 'sun';
		await state.settle();
		await settleAndPublish('source hidden', 'published');
		(state.sources.lights as DiffuseLight[]).push({
			kind: 'distant',
			key: 'moon',
			direction: [-COS45, COS45, 0],
			irradiance: [2.5, 2.5, 2.5],
		});
		(state.sources as { key: string }).key = 'sun+moon';
		await state.settle();
		await settleAndPublish('source reborn', 'published');

		// Albedo-only edit (floor ρ): the response table changes S, so a new update.
		(state.reflectance[0]![1] as { rho: number[] }).rho = [0.4, 0.4, 0.4];
		state.floorMaterial.color.setRGB(0.4, 0.4, 0.4);
		await state.settle();
		await settleAndPublish('albedo edit', 'published');
		// Material changing S: the mirror becomes rough, then Undo/Redo/ABA.
		state.mirrorMaterial.roughness = 0.6;
		await settleAndPublish('mirror rough (no caster)', 'absent');
		state.mirrorMaterial.roughness = 0;
		await settleAndPublish('undo', 'published');
		state.mirrorMaterial.roughness = 0.6;
		await settleAndPublish('redo', 'absent');
		state.mirrorMaterial.roughness = 0;
		await settleAndPublish('undo again (ABA)', 'published');

		// Accepted-epoch change (geometry), then crash mid-update and recovery.
		state.mirror.position.x = -1.2;
		state.mirror.updateMatrixWorld();
		state.queries.invalidate('source');
		frame();
		await state.settle();
		await settleAndPublish('geometry epoch', 'published');
		const crashed = state.worker();
		state.mirrorMaterial.roughness = 0.1;
		frame();
		crashed.onerror?.({ message: 'injected crash' });
		await until(() => !state.controller.stats().running, 'crash settled');
		const afterCrashValid = frame().state === 'valid';
		await state.settle();
		await settleAndPublish('recovered after crash', 'published');

		// Rapid edits: supersession and stale rejection.
		for (let i = 0; i < 5; i++) {
			state.mirrorMaterial.roughness = i % 2 ? 0.05 : 0.15;
			frame();
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		await until(() => !state.controller.stats().running, 'rapid edits settled');
		frame();
		const controller = state.controller.stats();
		const binding = state.binding.status();
		// Disposal mid-update.
		state.mirrorMaterial.roughness = 0;
		frame();
		state.controller.dispose();
		await until(() => SceneWorker.residency.at(-1) === 0, 'disposal released');
		const residencyPeak = Math.max(...SceneWorker.residency);
		state.binding.release();
		const coordinator = state.coordinator.stats();
		return {
			steps: log,
			integrationGate: {
				staleInstalls,
				staleRejected: controller.staleRejected,
				cancelled: controller.cancelled,
				superseded: controller.superseded,
				failed: controller.failed,
				motionTriggeredSolves: motionSolves,
				wrongEpochFrames,
				validFrames,
				ghostFrames: binding.ghostFrames,
				validAfterCrashBeforeResettle: afterCrashValid,
				workerResidencyPeak: residencyPeak,
				workerResidentAfterDisposal: SceneWorker.residency.at(-1),
				coordinatorActiveTokens: coordinator.activeTokens,
				bindingResidencyAfterRelease: state.binding.status().residencyBytes,
				workers: state.workers.length,
			},
			controller,
		};
	} finally {
		state.dispose();
	}
}

export async function runStage6aQualification(outDir?: string) {
	const started = performance.now();
	const acc = await accuracy();
	const temporalStability = await temporal(24, {});
	const hall3 = await hall(3, {});
	const performanceEvidence = rngPaired(8, 20_000);
	const w8 = await lifecycle();
	const report = {
		stage: '6a',
		date: '2026-12-18',
		modes: { registry: CAUSTIC_MODE_REGISTRY_VERSION, entries: CAUSTIC_MODES },
		accuracy: { ...acc, published: undefined },
		temporalStability,
		hall: hall3,
		performance: performanceEvidence,
		lifecycle: w8,
		runtimeMs: round(performance.now() - started, 5),
	};
	if (outDir) {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, 'stage-6a-evidence.json'), `${JSON.stringify(report, null, 2)}\n`);
		const peak = Math.max(...acc.published.flatMap((o) => [...floorField(o).values()]));
		writeFileSync(join(outDir, 'floor-caustic-sheet.png'), floorSheet(acc.published, peak));
	}
	return report;
}
