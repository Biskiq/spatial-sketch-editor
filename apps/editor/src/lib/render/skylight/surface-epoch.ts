import type { Mesh, Object3D } from 'three';
import { occurrencePath } from '../optics/capture';
import type { CapacityBytes, CapacityLease, OpticalCapacity } from '../optics/capacity';
import { runOpticalWorker } from './optical-worker';
import {
	joinSurfaceVisibility,
	type SurfaceLight,
	type SurfaceTraceRequest,
	type SurfaceVisibility,
} from './surface-field';
import {
	layoutFromDirectory,
	makeSurfaceDirectory,
	MAX_CHART_CUTS,
	MAX_COARSE_LEVEL,
	MAX_SURFACE_CHARTS,
	SURFACE_BANKS,
	SURFACE_NORMALS,
	surfaceTextureRows,
	type SurfaceDirectory,
} from './surface-layout';
import { snapshotSurfaces, type SurfaceSources, type SurfaceTriangle } from './surface-meshes';
import type { SurfacePublication } from './surface-receiver';
import {
	createSurfaceResidency,
	editFootprint,
	triangleKeys,
	type ResidencyPlan,
	type ResidencyView,
} from './surface-residency';
import { DIRECTION_COUNT } from './sampling';
import { DataUtils } from 'three';

const WORDS = DIRECTION_COUNT / 32;
/** Workers that trace one field together, and the samples that are worth another one. */
const TRACE_WORKERS = 3;
const SAMPLES_PER_WORKER = 1024;
/** Bytes of one field sample in one bank: nine RGBA16F normals. */
const SAMPLE_BANK_BYTES = SURFACE_NORMALS * 8;
const META_BYTES = MAX_SURFACE_CHARTS * (20 + MAX_CHART_CUTS * 4) * 4;
/** LF6 hit record upper bound per sample (1,536 directions, half a sphere blocked). */
const HIT_RECORD_BYTES = (DIRECTION_COUNT / 2) * 11;

/**
 * Bytes a surface field of `capacity` samples with `samples` traced costs:
 * the `SURFACE_BANKS` GPU banks (direct, display, correction, caustic raw and
 * caustic return) plus their CPU images, chart meta and cuts, escape bits, the
 * packed light and, before upload, one staging copy of every bank.
 */
export function surfaceFieldBytes(
	capacity: number,
	samples: number,
	hits: boolean,
	sharedBanks = false,
): { reserve: CapacityBytes; resident: CapacityBytes } {
	const banks = SURFACE_BANKS * capacity * SAMPLE_BANK_BYTES;
	const traced = samples * (4 * WORDS + SAMPLE_BANK_BYTES + (hits ? HIT_RECORD_BYTES : 0));
	const cpu = banks + META_BYTES + traced;
	return {
		// A same-capacity replan writes into the installed banks and meta in place.
		reserve: sharedBanks ? { gpu: 0, cpu: traced } : { gpu: 2 * banks + META_BYTES, cpu },
		resident: { gpu: banks + META_BYTES, cpu },
	};
}

type Staged = {
	visibility: SurfaceVisibility;
	plan: ResidencyPlan | null;
	lease: CapacityLease | null;
};

export type SurfaceApproximation = {
	coarseLevel: number;
	fineSlots: number;
	resident: number;
	desired: number;
	refused: number;
	halvings: number;
	coarsened: number;
	/** Even the coarsest complete field exceeded the limit: it is charged as required coverage. */
	requiredOverrun: boolean;
};

/**
 * One geometry epoch of LF's surface field and its I2 residency. The snapshot is
 * captured once per geometry revision; each `prepare` stages a layout (complete
 * coarse field plus the plan's fine pages) whose bytes were reserved before any
 * trace was dispatched. Identical charts reuse their retained escape bits. The
 * staged field installs atomically after LF5 packs it (`installed`), releasing
 * the one prior field; a cancelled stage returns its reservation and slots.
 */
export function createSurfaceEpoch(
	options: {
		/** I2 fine pages: D1 production only (LF6 reads hit records per sample). */
		readonly paging?: boolean;
		readonly capacity?: () => OpticalCapacity | null;
		/** The device's largest 2D texture side: a field taller than it is refused like bytes. */
		readonly maxTextureSide?: () => number;
	} = {},
) {
	const paging = options.paging ?? false;
	let geometry: {
		readonly snapshot: Omit<
			NonNullable<Awaited<ReturnType<typeof snapshotSurfaces>>>,
			'objects' | 'sources'
		>;
		readonly objects: ReadonlyMap<Object3D, number>;
		readonly sources: SurfaceSources;
		readonly triangles: readonly SurfaceTriangle[];
	} | null = null;
	let directory: SurfaceDirectory | null = null;
	let current: Staged | null = null;
	let staged: Staged | null = null;
	let prepared = false;
	let captures = 0;
	let captureMs = 0;
	let traceMs = 0;
	let traced = 0;
	let reused = 0;
	let view: ResidencyView | null = null;
	let viewPlanned = false;
	let coarseFloor = 0;
	let requiredOverrun = false;
	/** A staged build was cancelled or failed: the next build prepares again. */
	let redo = false;
	const residency = createSurfaceResidency();
	const retained = new Map<string, Uint32Array>();
	let previousTriangles: Set<string> | null = null;
	let edited: Set<string> | null = null;
	const variance = new Map<string, number>();
	const pressure = { halvings: 0, coarsened: 0, refusals: 0 };

	function approximation(): SurfaceApproximation {
		const plan = (staged ?? current)?.plan;
		return {
			coarseLevel: directory?.coarseLevel ?? 0,
			fineSlots: residency.slots(),
			resident: plan?.resident.size ?? 0,
			desired: plan?.stats.desired ?? 0,
			refused: plan?.stats.refused ?? 0,
			halvings: pressure.halvings,
			coarsened: pressure.coarsened,
			requiredOverrun,
		};
	}

	/** The staged field once traced, else the installed one (a trace in flight has none). */
	function shown(): SurfaceVisibility | undefined {
		return staged?.visibility ?? current?.visibility;
	}

	function release(stage: Staged | null) {
		stage?.lease?.release();
	}

	function abandon() {
		if (staged === null) return;
		if (staged.plan) residency.abort(staged.plan);
		release(staged);
		staged = null;
	}

	/** A cancelled or failed build: return its reservation and slots and owe a new one. */
	function drop() {
		if (staged !== null) redo = true;
		abandon();
	}

	async function trace(
		request: SurfaceTraceRequest,
		signal: AbortSignal,
	): Promise<SurfaceVisibility> {
		const samples = request.layout!.charts.reduce(
			(sum, chart, i) => sum + (request.skip?.[i] ? 0 : chart.width * chart.height),
			0,
		);
		// One core stays with the page.
		const cores = (globalThis.navigator?.hardwareConcurrency ?? 2) - 1;
		const of = request.hits
			? 1
			: Math.max(1, Math.min(TRACE_WORKERS, cores, Math.ceil(samples / SAMPLES_PER_WORKER)));
		const together = new AbortController();
		const parts = await Promise.all(
			Array.from({ length: of }, (_, index) =>
				runOpticalWorker<SurfaceTraceRequest, SurfaceVisibility>(
					new Worker(new URL('./surface.worker.ts', import.meta.url), { type: 'module' }),
					{ ...request, part: { index, of } },
					AbortSignal.any([signal, together.signal]),
				),
			),
		).catch((error) => {
			together.abort(error); // Without one part the others are of no use.
			throw error;
		});
		return joinSurfaceVisibility(parts);
	}

	/**
	 * Reserve, plan and lay out under pressure, down to the required coarsest
	 * complete field; null when even that exceeds the device's texture side.
	 */
	function admit() {
		const capacity = options.capacity?.() ?? null;
		for (;;) {
			directory = makeSurfaceDirectory(geometry!.snapshot, coarseFloor);
			// Pages a changed triangle touches since the last geometry: the edit footprint.
			edited ??= editFootprint(previousTriangles, geometry!.snapshot.triangles, directory.tiles);
			const plan = paging
				? residency.plan({ tiles: directory.tiles, view, edited, variance })
				: null;
			const layout = layoutFromDirectory(directory, plan?.resident, paging ? residency.slots() : 0);
			const shared = current !== null && current.visibility.capacity === layout.capacity;
			const bytes = surfaceFieldBytes(layout.capacity, layout.samples, !paging, shared);
			if (capacity === null) return { plan, layout, lease: null, bytes };
			const floor =
				(!paging || residency.slots() === 0) && directory.coarseLevel >= MAX_COARSE_LEVEL;
			// The coarsest complete field is required coverage: charged even over the limit.
			const overruns = capacity.stats().overruns;
			const tall = surfaceTextureRows(layout.capacity) > (options.maxTextureSide?.() ?? Infinity);
			if (floor && tall) {
				// Nothing coarser exists and the device cannot hold it: stage no field.
				pressure.refusals += 1;
				if (plan) residency.abort(plan);
				return null;
			}
			const lease = floor
				? capacity.require('lf-surface', bytes.reserve)
				: tall
					? null
					: capacity.reserve('lf-surface', bytes.reserve);
			if (lease !== null) {
				requiredOverrun = floor && capacity.stats().overruns > overruns;
				return { plan, layout, lease, bytes };
			}
			pressure.refusals += 1;
			// Roll back this attempt before trying a smaller one.
			if (plan) residency.abort(plan);
			if (residency.slots() > 0 && paging) {
				residency.halve();
				pressure.halvings += 1;
			} else {
				coarseFloor = directory.coarseLevel + 1;
				pressure.coarsened += 1;
			}
		}
	}

	return {
		/**
		 * Capture (once per geometry revision) and stage a field for the current
		 * view. Returns false when nothing new was staged.
		 */
		async prepare(roots: readonly Object3D[], signal: AbortSignal): Promise<boolean> {
			if (prepared && !redo && (!paging || viewPlanned)) return false;
			redo = false;
			const start = performance.now();
			if (geometry === null && !prepared) {
				const captured = await snapshotSurfaces(roots, signal);
				signal.throwIfAborted();
				if (captured !== null) {
					const { objects, sources, ...snapshot } = captured;
					geometry = { snapshot, objects, sources, triangles: captured.triangles };
				}
				captures++;
				captureMs = performance.now() - start;
			}
			prepared = true;
			viewPlanned = true;
			if (geometry === null) return false;
			abandon();
			const admitted = admit();
			if (admitted === null) return false;
			const { plan, layout, lease, bytes } = admitted;
			const stage: Staged = { visibility: null!, plan, lease };
			staged = stage;
			try {
				if (
					plan &&
					current?.plan &&
					current.visibility.coarseLevel === layout.coarseLevel &&
					sameResidency(plan, current.plan)
				) {
					// Same coarse field and every page where the installed field has it: keep that field.
					residency.commit(plan);
					release(stage);
					staged = null;
					return false;
				}
				const skip = new Uint8Array(layout.charts.length);
				if (paging) {
					for (const [index, chart] of layout.charts.entries()) {
						const kept = chart.key && retained.get(chart.key);
						if (kept && kept.length === WORDS * chart.width * chart.height) skip[index] = 1;
					}
				}
				const traceStart = performance.now();
				const visibility = await trace(
					{ snapshot: geometry.snapshot, layout, hits: !paging, skip },
					signal,
				);
				signal.throwIfAborted();
				traceMs = performance.now() - traceStart;
				traced = 0;
				reused = 0;
				for (const [index, chart] of visibility.charts.entries()) {
					if (skip[index]) {
						visibility.escaped.set(retained.get(chart.key!)!, WORDS * chart.offset);
						reused += chart.width * chart.height;
					} else {
						traced += chart.width * chart.height;
					}
				}
				stage.visibility = visibility;
				return true;
			} catch (error) {
				if (staged === stage) drop();
				throw error;
			}
		},
		/** The field LF packs next: the staged one, else the installed one. */
		visibility: shown,
		/** The traced triangles and what each one is, for LF6 hit shading. */
		primitives: () => geometry && { sources: geometry.sources, triangles: geometry.triangles },
		isProvisional: () =>
			prepared &&
			(geometry === null || (shown()?.omitted ?? 0) > 0 || (shown()?.provisional ?? 0) > 0),
		/** Of each mesh that charts are laid out for: its occurrence, or `null` for one that repeats. */
		owners(): (string | null)[] {
			const owners: (string | null)[] = [];
			for (const [object, index] of geometry?.objects ?? [])
				owners[index] = 'isInstancedMesh' in object ? null : occurrencePath(object as Mesh).path;
			return Array.from(owners, (path) => path ?? null);
		},
		publication(light?: SurfaceLight): SurfacePublication | undefined {
			const visibility = shown();
			if (geometry && visibility && light) return { visibility, objects: geometry.objects, light };
		},
		/**
		 * The staged field is on screen: commit its pages, release the prior
		 * field, retain escape bits of the charts it holds and measure the parents'
		 * light variance for the next plan. True when the epoch wants a re-plan
		 * (a serviced edit footprint, or the epoch's first variance).
		 */
		installed(light?: SurfaceLight): boolean {
			if (staged === null) return false;
			if (staged.plan && !residency.commit(staged.plan)) {
				abandon();
				return false;
			}
			if (staged.plan && edited !== null && edited.size > 0) {
				// The edit footprint is serviced: its priority ends and the next plan
				// returns its slots to the view, so a rested view matches a cold open.
				edited = new Set();
				viewPlanned = false;
			}
			release(current);
			current = staged;
			staged = null;
			const { visibility } = current;
			const keep = new Set<string>();
			for (const chart of visibility.charts) {
				if (!chart.key) continue;
				keep.add(chart.key);
				if (!retained.has(chart.key)) {
					const at = WORDS * chart.offset;
					retained.set(
						chart.key,
						visibility.escaped.slice(at, at + WORDS * chart.width * chart.height),
					);
				}
			}
			for (const key of retained.keys()) if (!keep.has(key)) retained.delete(key);
			const bytes = surfaceFieldBytes(visibility.capacity, visibility.samples, !paging).resident;
			// The prior field is released above, so a shared-bank lease grows to the whole field net of it.
			current.lease?.commit(bytes);
			// The epoch's first variance ranks its pages once, as a cold open's would;
			// later measurements wait for the next plan, so the epoch still rests.
			const first = variance.size === 0;
			if (light) measureVariance(visibility, light, variance);
			if (first && variance.size > 0 && paging && view) viewPlanned = false;
			return paging && !viewPlanned;
		},
		abandon: drop,
		/** The camera settled: plan residency again on the next settled build. */
		setView(next: ResidencyView | null): boolean {
			view = next;
			if (!paging || directory === null || directory.tiles.length === 0) return false;
			viewPlanned = false;
			return true;
		},
		/**
		 * Retained optical state over the limit (a measured D1 overrun): halve
		 * optional fine detail, then fall back to a coarser complete field.
		 */
		pressure() {
			if (!paging || directory === null) return false;
			if (residency.slots() > 0) {
				residency.halve();
				pressure.halvings += 1;
			} else if (directory.coarseLevel < MAX_COARSE_LEVEL) {
				coarseFloor = directory.coarseLevel + 1;
				pressure.coarsened += 1;
			} else return false;
			abandon();
			viewPlanned = false;
			return true;
		},
		wantsPlan: () => paging && prepared && !viewPlanned,
		reset() {
			abandon();
			release(current);
			current = null;
			if (geometry) previousTriangles = triangleKeys(geometry.snapshot.triangles);
			edited = null;
			geometry = null;
			// Recovery: a new epoch retries the full budget; pressure re-applies if still bound.
			coarseFloor = 0;
			requiredOverrun = false;
			Object.assign(pressure, { halvings: 0, coarsened: 0, refusals: 0 });
			residency.restore();
			directory = null;
			retained.clear();
			variance.clear();
			prepared = false;
			viewPlanned = false;
			redo = false;
		},
		approximation,
		stats() {
			const visibility = shown();
			const lease = (staged ?? current)?.lease;
			return {
				captures,
				captureMs,
				traceMs,
				traced,
				reused,
				charts: visibility?.charts.length ?? 0,
				samples: visibility?.samples ?? 0,
				capacity: visibility?.capacity ?? 0,
				retainedBytes: visibility?.escaped.byteLength ?? 0,
				gpuBytes: visibility?.samples
					? surfaceFieldBytes(visibility.capacity, 0, false).resident.gpu
					: 0,
				leaseBytes: lease?.bytes() ?? null,
				omitted: visibility?.omitted ?? 0,
				trimmed: visibility?.trimmed ?? 0,
				provisional: visibility?.provisional ?? 0,
				overBudget: prepared && geometry === null,
				approximation: approximation(),
				residency: residency.stats(),
				pressure: { ...pressure },
				pendingPlan: paging && prepared && !viewPlanned,
			};
		},
	};
}

/** Same pages in the same slots: the field the plan describes is already installed. */
function sameResidency(a: ResidencyPlan, b: ResidencyPlan) {
	if (a.resident.size !== b.resident.size) return false;
	for (const [key, slot] of a.resident) if (b.resident.get(key) !== slot) return false;
	return true;
}

/**
 * Relative luminance variance of each coarse parent's samples (normal index 4).
 * Coarse samples only, so it follows the source, not the residency history.
 */
function measureVariance(
	visibility: SurfaceVisibility,
	light: SurfaceLight,
	into: Map<string, number>,
) {
	into.clear();
	const pages = new Set(visibility.pages.map(({ chart }) => chart));
	for (const [index, chart] of visibility.charts.entries()) {
		if (!chart.key || pages.has(index)) continue;
		let sum = 0;
		let square = 0;
		const count = chart.width * chart.height;
		for (let i = chart.offset; i < chart.offset + count; i++) {
			const base = 4 * (i * SURFACE_NORMALS + 4);
			const y =
				0.2126 * DataUtils.fromHalfFloat(light.values[base]!) +
				0.7152 * DataUtils.fromHalfFloat(light.values[base + 1]!) +
				0.0722 * DataUtils.fromHalfFloat(light.values[base + 2]!);
			sum += y;
			square += y * y;
		}
		const mean = sum / count;
		const parent = chart.key.slice(0, chart.key.lastIndexOf('|c'));
		into.set(parent, mean > 0 ? Math.max(0, square / count - mean * mean) / (mean * mean) : 0);
	}
}
