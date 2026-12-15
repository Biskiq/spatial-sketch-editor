/**
 * The retained D1 engine: one committed solution per accepted V1 epoch.
 *
 * An update builds the next patch set, carries retained exchange, shadow and gather
 * records forward, recasts only invalidated ones against the whole current scene,
 * replays the deterministic refinement on the retained prefixes, rebuilds the
 * operator generation when any exchange record changed, re-derives H0, closes the
 * global residual from a warm start and re-evaluates the gather. Work happens on
 * copies; nothing is committed unless the whole update completes, so a cancelled
 * update leaves the previous solution and its dependencies intact. Local
 * invalidation and global residual closure are separate: any change to F or H0 is
 * followed by a whole-domain residual check.
 */
import type { OpticalScene } from '../optics/scene';
import type { OccurrenceBoundsChange, OpticalHit } from '../optics/types';
import type { DisplayProduct, DisplayRequest } from './display';
import {
	buildPatchSet,
	castInto,
	emptyRow,
	extendRow,
	globalPatch,
	recount,
	type RayRow,
} from './exchange';
import { patchOfHit } from './patches';
import type { Vec3 } from '../atmosphere/types';
import { applyGather, compressGather, receiverKey } from './gather';
import { buildOperator, disagreement } from './operator';
import { buildHierarchy, type Hierarchy } from './hierarchy';
import { buildFineGraph } from './graph';
import { FactorCache } from './coarse';
import { buildPatchTree, buildPlan, type CompressionPlan, type PatchTree } from './compress';
import type { Accelerator } from './multigrid';
import {
	type DiffuseWork,
	displayPhase,
	gatherPhase,
	newWork,
	type Pass,
	type Phase,
	retainedDiagnostics,
	retainedTotal,
	type State,
	shadowPhase,
} from './passes';
import { stream, vec3 } from './random';
import { changedBoxes, cloneRow, retentionDomain, samePatch, staleRecords } from './retention';
import { allFinite, type Solution, solve } from './solve';
import { precipitation } from '../weather/bake';
import { saturation } from '@portfolio/project-model/materials';
import { addDirect, shadowKey, skyIrradiance, skyRadiance } from './sources';
import { memoryLedger } from './memory';
import {
	apertureKey,
	buildPortalTable,
	collectCrossings,
	emptyTable,
	newPortalStats,
	PortalGuide,
	type PortalTable,
} from './portal';
import {
	auditPaired,
	auditZ,
	contributionVariance,
	decidePaired,
	emptyPairedStore,
	pairedComponent,
	productionVariance,
	recordBaselines,
	tracePilot,
	traceProduction,
} from './paired';
import { createSkySampler, type SkySampler } from '../transport/sky-sampler';
import {
	type Components,
	DEFAULT_OPTIONS,
	type DiffuseOptions,
	type ReflectanceTable,
	type DiffuseSources,
	type Receiver,
} from './types';

export type DiffuseRequest = {
	reflectance: ReflectanceTable;
	sources: DiffuseSources;
	receivers: readonly Receiver[];
	/** Every occurrence bounds change accepted since the last committed update. */
	changes: readonly OccurrenceBoundsChange[];
	gatherRays?: number;
	/** LF display receivers to fill with this solution (coarse, then fine in a later update). */
	display?: DisplayRequest;
	/** Polled at every checkpoint; true abandons the update without committing. */
	shouldStop?: () => boolean;
	/** Awaited at checkpoints once a time slice has elapsed (a worker yields its task here). */
	pause?: () => Promise<void>;
	/** Milliseconds of work between pauses (default 12). */
	slice?: number;
};

export type { DiffuseWork, Phase } from './passes';

/**
 * `qualified`: converged with no unsupported, missing or uncertain participant;
 * `provisional`: a finite result that is converged with a label a consumer must
 * surface, or a bounded (finite certificate) unconverged approximation;
 * `unsupported`: a lossless component withheld its solution; `invalid`: unbounded
 * or numerically invalid (any non-finite coefficient, solution, receiver or packed
 * display value). An invalid result is never displayed.
 */
export type DiffuseQuality = 'qualified' | 'provisional' | 'unsupported' | 'invalid';

const quality = (status: Solution['status'], labels: ReadonlySet<string>): DiffuseQuality =>
	status === 'invalid' || status === 'unbounded'
		? 'invalid'
		: status === 'unsupported-lossless'
			? 'unsupported'
			: status === 'converged' && labels.size === 0
				? 'qualified'
				: 'provisional';

export type DiffuseResult = {
	status: Solution['status'];
	quality: DiffuseQuality;
	generation: number;
	patches: {
		keys: string[];
		area: Float64Array;
		rho: Float64Array;
		h0: Float64Array;
		b: Float64Array;
		withheld: Uint8Array;
	};
	receivers: Components;
	solve: Omit<Solution, 'x' | 'withheld'>;
	operator: {
		nonzeros: number;
		projectionMass: number;
		rawMass: number;
		bytes: number;
		q: number;
	};
	labels: string[];
	work: DiffuseWork;
	/** LF-packed display bank for `request.display`; fresh arrays. */
	display: DisplayProduct | null;
};

class Cancelled extends Error {
	constructor() {
		super('cancelled');
	}
}

function now() {
	return performance.now();
}

/**
 * G3's read of the retained solve: the outgoing diffuse radiance B/π of the
 * patch a V1 hit lands on. `null` from `radiance` means the hit has no
 * retained patch (non-receiving, removed or withheld), and the caller must
 * not read a value for it.
 */
export type DiffuseClosure = {
	radiance(hit: OpticalHit): Vec3 | null;
	readonly patches: number;
};

export class DiffuseEngine {
	#state: State | null = null;
	/** Per patch: 1 where the last published solve withheld B. */
	#withheld: Uint8Array | null = null;
	/** The retained ledger total of `#state` (the next update's coexisting epoch). */
	#retained = 0;
	#generation = 0;
	/** Exact-identity factorization reuse across updates of this engine. */
	#factors = new FactorCache(4);
	/** G3 sky proposal cache, keyed by the accepted source identity. */
	#samplerKey = '';
	#sampler: SkySampler | null = null;
	readonly options: DiffuseOptions;

	constructor(options: Partial<DiffuseOptions> = {}) {
		this.options = { ...DEFAULT_OPTIONS, ...options };
	}

	/** Buffers of retained state that must never leave this thread. */
	retainedBuffers(): ReadonlySet<ArrayBufferLike> {
		const s = this.#state;
		if (!s) return new Set();
		const out = new Set<ArrayBufferLike>([
			s.x.buffer,
			s.operator.area.buffer,
			s.operator.value.buffer,
			s.operator.col.buffer,
			s.operator.rowPtr.buffer,
			s.operator.rowSum.buffer,
			s.operator.observed.buffer,
		]);
		for (const row of s.rows)
			for (const a of [
				row.target,
				row.distance,
				row.origin,
				row.direction,
				row.transmission,
				row.weight,
				row.pdf,
				row.portal,
			])
				out.add(a.buffer);
		for (const portal of s.portal?.portals ?? [])
			for (const a of [...portal.measured, ...portal.probability, ...portal.cdf, portal.lookup])
				out.add(a.buffer);
		for (const baseline of s.paired?.baselines.values() ?? []) {
			out.add(baseline.directions.buffer);
			out.add(baseline.weight.buffer);
			out.add(baseline.sky.buffer);
			out.add(baseline.first.buffer);
			out.add(baseline.rest.buffer);
		}
		return out;
	}

	/**
	 * The retained solution as a read-only closure, or null when none is
	 * retained. The caller owns epoch and source matching (diffuse/host.ts).
	 */
	closure(): DiffuseClosure | null {
		const state = this.#state;
		if (!state) return null;
		const { set, x } = state;
		const withheld = this.#withheld;
		return {
			patches: set.patches.length,
			radiance(hit) {
				if (!hit.receives) return null;
				const entry = set.occurrences.get(hit.instancePath);
				if (!entry) return null;
				const local = patchOfHit(entry.local, hit);
				if (local < 0) return null;
				const g = globalPatch(entry, local, hit.position);
				if (g < 0 || withheld?.[g]) return null;
				return [x[3 * g]! / Math.PI, x[3 * g + 1]! / Math.PI, x[3 * g + 2]! / Math.PI];
			},
		};
	}

	/** The pinned D3 proposal this engine would sample next, or null. */
	portalTable(): PortalTable | null {
		return this.#state?.portal ?? null;
	}

	/** Drop every retained dependency (next update is cold). */
	reset() {
		this.#withheld = null;
		this.#state = null;
		this.#sampler = null;
		this.#samplerKey = '';
	}

	async update(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult | 'cancelled'> {
		try {
			return await this.#update(scene, request);
		} catch (error) {
			if (error instanceof Cancelled) return 'cancelled';
			throw error;
		}
	}

	async #update(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult> {
		const o = this.options;
		const prior = this.#state;
		const work = newWork();
		let mark = now();
		let resumed = mark;
		const slice = request.slice ?? 12;
		// The scene may change while paused: stop is checked after every pause, before any read.
		const checkpoint = async () => {
			if (request.pause && now() - resumed > slice) {
				const t = now();
				await request.pause();
				resumed = now();
				mark += resumed - t;
			}
			if (request.shouldStop?.()) throw new Cancelled();
		};
		const lap = async (phase: Phase) => {
			const t = now();
			work.milliseconds[phase] += t - mark;
			mark = t;
			await checkpoint();
		};
		const optionsKey = JSON.stringify([
			o.patch,
			o.rays,
			o.maxRays,
			o.shadowRays,
			o.seed,
			o.offset,
			o.projection,
			o.portals,
			o.portalResolution,
			o.portalShare,
			o.skyShare,
			o.portalExchange,
			o.portalGather,
			o.pairedRays,
			o.pairedProductionRays,
			o.pairedAuditRays,
		]);
		let previous = prior && prior.optionsKey === optionsKey ? prior : null;
		const fog = request.sources.fog;
		const radiance = skyRadiance(request.sources.sky, fog);
		if (request.sources.sky && o.skyShare > 0 && this.#samplerKey !== request.sources.key) {
			this.#samplerKey = request.sources.key;
			this.#sampler = createSkySampler((d) => radiance(d));
		}
		const portalStats = newPortalStats();
		const guideStart = now();
		let guide: PortalGuide | null = null;
		if (o.portals !== 'off' && scene.apertures.length > 0) {
			const resolution = o.portalResolution === 'auto' ? 4 : o.portalResolution;
			const geometry = apertureKey(scene.apertures);
			const retained = previous?.portal;
			const reusable =
				o.portals === 'histogram' &&
				retained !== undefined &&
				retained !== null &&
				retained.mode === 'histogram' &&
				retained.geometry === geometry &&
				(o.portalResolution === 'auto' || retained.resolution === resolution);
			// `area` and `auto` are pure shape proposals: they never read a measured
			// table, so a stale histogram can never leak into them. The matched D3
			// evidence finds histogram guidance unprofitable (and sometimes worse)
			// for a single uniform-sky opening, so `auto` keeps the qualified area
			// proposal; the measured table is an explicit opt-in experiment.
			const table =
				o.portals === 'histogram' && reusable ? retained : emptyTable(scene.apertures, resolution);
			guide = new PortalGuide(
				table,
				{ portal: o.portalShare, sky: o.skyShare },
				o.skyShare > 0 ? this.#sampler : null,
				portalStats,
				request.sources.key,
			);
		}
		portalStats.guideMilliseconds = now() - guideStart;
		const exchangeGuide = o.portalExchange ? guide : null;
		const gatherGuide = o.portalGather ? guide : null;

		// Patches.
		const { set, rebuilt, contact } = buildPatchSet(
			scene,
			o.patch,
			previous?.set ?? null,
			request.changes,
		);
		work.patches = set.patches.length;
		work.patchesRebuilt = rebuilt;
		work.contact = contact;
		const changed = changedBoxes(request.changes, previous?.set ?? null, set).boxes;
		// Outside the Float32/envelope retention domain nothing is retained.
		const domain = retentionDomain(set.patches, changed);
		if (!domain) {
			previous = null;
			work.retention = 'outside-domain';
		}
		const reused = new Set<string>();
		for (const [path, { local }] of set.occurrences)
			if (previous?.set.occurrences.get(path)?.local === local) reused.add(path);
		const pad = domain?.pad ?? 0;
		const boxes = changed.map(({ min, max }) => ({
			min: vec3((k) => min[k]! - pad),
			max: vec3((k) => max[k]! + pad),
		}));
		await lap('patches');

		// Exchange records: carry, invalidate, recast, birth.
		let exchangeChanged = !previous || previous.set.patches.length !== set.patches.length;
		const rows: RayRow[] = [];
		for (const [i, patch] of set.patches.entries()) {
			await checkpoint();
			const old = previous ? samePatch(previous.set, patch, reused) : undefined;
			if (old === undefined) {
				exchangeChanged = true;
				const row = emptyRow(patch.key);
				extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, exchangeGuide);
				rows.push(row);
				continue;
			}
			const row = cloneRow(previous!.rows[old]!);
			if (old !== i) exchangeChanged = true;
			// A retained ray's weight belongs to the proposal that cast it. When the
			// pinned proposal changes (area → histogram, or a new aperture frame),
			// every retained record is recast: a direction-selected subset must not be
			// mixed with fresh samples under another density.
			const stale =
				row.proposal !== (exchangeGuide?.key ?? '')
					? Array.from({ length: row.stored }, (_, k) => k)
					: staleRecords(row, previous!.set, set, reused, boxes);
			if (row.proposal !== (exchangeGuide?.key ?? '')) row.proposal = exchangeGuide?.key ?? '';
			if (stale.length) {
				exchangeChanged = true;
				const sample = stream(o.seed, patch.key);
				const occurrence = scene.occurrences.get(patch.path)!;
				for (const k of stale)
					castInto(
						scene,
						set,
						patch,
						occurrence,
						sample,
						row,
						k,
						o.offset,
						work.exchange,
						exchangeGuide,
					);
				work.exchange.recast += stale.length;
				recount(row);
			}
			work.exchange.retained += row.stored - stale.length;
			rows.push(row);
		}
		await lap('exchange');

		// Deterministic refinement replayed on retained prefixes.
		const before = rows.map((row) => row.cast);
		for (const [i, row] of rows.entries()) {
			await checkpoint();
			extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, exchangeGuide);
		}
		for (let pass = 0; o.rays * 2 ** pass < o.maxRays; pass++) {
			const z = disagreement(set, rows);
			let refined = 0;
			for (const [i, row] of rows.entries())
				if (z[i]! > 2 && row.cast < o.maxRays) {
					await checkpoint();
					extendRow(
						scene,
						set,
						i,
						row,
						Math.min(o.maxRays, row.cast * 2),
						o.seed,
						o.offset,
						work.exchange,
						exchangeGuide,
					);
					refined++;
				}
			if (!refined) break;
		}
		rows.forEach((row, i) => {
			if (row.cast !== before[i]) {
				exchangeChanged = true;
				if (row.cast > o.rays) work.refinedRows++;
			}
		});
		await lap('refine');

		const mediumKey = JSON.stringify(fog ?? []);
		const operator =
			!exchangeChanged && previous && previous.mediumKey === mediumKey
				? previous.operator
				: buildOperator(set, rows, ++this.#generation, o.projection, fog);
		work.operatorRebuilt = operator !== previous?.operator;
		// D2: the hierarchy is a function of the frozen operator's measured links.
		// A new operator generation invalidates it; a repaint does not.
		let accelerator: Accelerator | null = null;
		let hierarchy: Hierarchy | null = null;
		let hierarchyKey = '';
		if (o.multigrid !== 'off' && set.patches.length > o.mgTarget) {
			const graph = buildFineGraph(set, operator, scene);
			hierarchyKey = `${o.multigrid}|${o.mgTarget}|${operator.generation}|${operator.n}`;
			const retained = previous?.hierarchyKey === hierarchyKey ? previous.hierarchy : null;
			hierarchy = retained ?? buildHierarchy(graph, o.multigrid, o.mgTarget);
			let compression: { tree: PatchTree; plan: CompressionPlan } | null = null;
			if (o.mgBudget > 0) {
				const tree = buildPatchTree(graph);
				compression = { tree, plan: buildPlan(tree, operator, o.mgBudget, operator.bytes) };
			}
			accelerator = { graph, hierarchy, cache: this.#factors, compression };
			work.hierarchy = {
				built: retained === null,
				arm: hierarchy.arm,
				coarse: hierarchy.counts.coarse,
				bounded: hierarchy.usable,
				levels: hierarchy.counts.levels,
				dipoles: hierarchy.dipoles,
				bytes: hierarchy.bytes,
			};
		}
		await lap('hierarchy');
		await lap('operator');

		const pass: Pass = { scene, set, previous, reused, boxes, options: o, work, guide, checkpoint };

		// H0: sky from exchange escapes, direct from shadow rows.
		const n = set.patches.length;
		const h0 = new Float64Array(3 * n);
		rows.forEach((row, i) => {
			skyIrradiance(row, radiance, h0, i * 3);
		});
		const shadows = await shadowPhase(pass, request.sources.lights, h0, request.sources);
		await lap('shadows');

		// Reflectance and warm start.
		const labels = new Set<string>();
		if (fog?.length) {
			labels.add('fog-spatial-quadrature');
			labels.add('fog-extinction-only-surface-transport');
		}
		if (request.sources.sky?.field.weather) labels.add('cloud-column-closure');
		const rho = new Float64Array(3 * n);
		const sheltering = { uncertain: 0 };
		set.patches.forEach((patch, i) => {
			const entry = request.reflectance.get(patch.material);
			if (!entry) labels.add('missing-reflectance');
			for (const label of entry?.labels ?? []) labels.add(label);
			if (entry?.wet) {
				const amount = request.sources.sky?.field.weather?.layer.precipitation ?? 0;
				const exposure =
					amount && patch.normal[1] > 0 ? precipitation(scene, patch.centroid, sheltering) : 0;
				const s = saturation(entry.wet, amount, exposure);
				// A wet entry without its own integrated ρ is reported, never guessed.
				if (!entry.wetRho) labels.add('missing-wet-reflectance');
				const wet = entry.wetRho ?? entry.rho;
				rho.set(
					entry.rho.map((a, c) => a * (1 - s) + s * wet[c]!),
					i * 3,
				);
				labels.add('wet-flux-approximation');
			} else rho.set(entry?.rho ?? [0, 0, 0], i * 3);
		});
		if (sheltering.uncertain) labels.add('uncertain-rays');
		let x0: Float64Array | null = null;
		if (previous) {
			x0 = new Float64Array(3 * n);
			set.patches.forEach((patch, i) => {
				const old = previous.set.index.get(patch.key);
				if (old !== undefined) x0!.set(previous.x.subarray(old * 3, old * 3 + 3), i * 3);
			});
		}
		// The cycle appends the final refined basis and the albedo to this key, so a
		// residual dipole split or a repaint can never reuse another system's factors.
		if (accelerator) accelerator.cacheKey = hierarchyKey;
		const solution = solve(operator, rho, h0, x0, o, accelerator ?? undefined);
		work.multigrid = solution.multigrid;
		// The retained hierarchy is never mutated; the solve refines a clone. Report
		// the split count the cycle actually used, not the retained partition's zero.
		if (work.hierarchy && solution.multigrid) work.hierarchy.dipoles = solution.multigrid.dipoles;
		if (solution.status === 'unsupported-lossless') labels.add('unsupported-lossless');
		await lap('solve');

		const { lights } = request.sources;
		const gatherCount = request.gatherRays ?? 256;
		const gatherStart = now();
		const { receiverStates, gathered } = await gatherPhase(
			pass,
			request.receivers,
			lights,
			gatherCount,
		);
		const m = request.receivers.length;
		const W = compressGather(
			gathered.map((g) => g.row),
			fog,
		);
		const first = new Float64Array(3 * n);
		const rest = new Float64Array(3 * n);
		for (let k = 0; k < 3 * n; k++) {
			first[k] = rho[k]! * h0[k]!;
			rest[k] = solution.x[k]! - first[k]!;
		}
		const receivers: Components = {
			direct: new Float64Array(3 * m),
			sky: new Float64Array(3 * m),
			bounceOne: applyGather(W, first),
			remaining: applyGather(W, rest),
			uncertain: W.uncertain,
		};
		gathered.forEach((g, r) => {
			skyIrradiance(g.row, radiance, receivers.sky, r * 3);
			for (const light of lights)
				addDirect(
					g.shadows.get(shadowKey(light))!,
					light,
					receivers.direct,
					r * 3,
					request.sources,
				);
		});

		// D3: paired differences are a decision, not a default. The baseline mean
		// uses only B directions; the pilot P and production K are disjoint from B
		// and from each other. The current fresh row is the competitor at equal
		// work, and an independent audit sample can reject a bad paired value.
		const gatherMilliseconds = now() - gatherStart;
		const paired =
			o.paired === 'off' ? null : (previous?.paired ?? emptyPairedStore(o.pairedBudgetBytes));
		work.paired.mode = o.paired;
		if (paired && previous && request.changes.length > 0) {
			const start = now();
			const ratios: number[] = [];
			const costs: number[] = [];
			const times: number[] = [];
			const freshMs = gatherMilliseconds / Math.max(1, request.receivers.length);
			const reason = (value: string) => {
				if (work.paired.reasons.length < 6 && !work.paired.reasons.includes(value))
					work.paired.reasons.push(value);
			};
			for (const [r, receiver] of request.receivers.entries()) {
				const key = receiverKey(receiver);
				const baseline = paired.baselines.get(key);
				const state = receiverStates.get(key);
				const proposal = gatherGuide?.key ?? '';
				if (
					!state ||
					!baseline ||
					baseline.mediumKey !== mediumKey ||
					baseline.proposal !== proposal
				)
					continue;
				work.paired.eligible++;
				work.paired.baselineRays += baseline.count;
				work.paired.baselineBytes = paired.bytes;
				const freshVariance = contributionVariance(state.row, first, rest, radiance, fog);
				const pilotStart = now();
				const pilot = tracePilot(
					scene,
					set,
					receiver,
					baseline,
					o.pairedRays,
					o.pairedProductionRays,
					o.offset,
					first,
					rest,
					radiance,
					fog,
					work.gather,
				);
				if (!pilot) {
					work.paired.declined++;
					work.paired.fresh++;
					reason('pilot-too-small');
					continue;
				}
				const pilotMs = now() - pilotStart;
				work.paired.pilotMilliseconds += pilotMs;
				work.paired.pilotRays += pilot.pilot.indices.length;
				const decision = decidePaired(
					baseline,
					pilot,
					freshVariance,
					state.row.cast,
					o.pairedAuditRays,
					pilotMs,
					freshMs,
					o.pairedTarget,
				);
				work.paired.evaluated++;
				if (decision.retainedVariance > 0)
					ratios.push(decision.pairedVariance / decision.retainedVariance);
				if (Number.isFinite(decision.varianceCostRatio)) costs.push(decision.varianceCostRatio);
				if (Number.isFinite(decision.timeCostRatio)) times.push(decision.timeCostRatio);
				if (!decision.profitable && o.paired !== 'force') {
					work.paired.declined++;
					work.paired.fresh++;
					reason(decision.reason);
					continue;
				}
				const productionStart = now();
				const production = traceProduction(
					scene,
					set,
					receiver,
					baseline,
					pilot,
					o.offset,
					first,
					rest,
					radiance,
					fog,
					work.gather,
				);
				const productionMs = now() - productionStart;
				work.paired.productionMilliseconds += productionMs;
				if (!production) {
					work.paired.declined++;
					work.paired.fresh++;
					reason('production-too-small');
					continue;
				}
				work.paired.productionRays += production.indices.length;
				const actualVariance = productionVariance(baseline, pilot, production);
				const estimate = {
					sky: new Float64Array(3),
					first: new Float64Array(3),
					rest: new Float64Array(3),
				};
				pairedComponent(baseline, pilot, production, 'sky', estimate.sky, 0);
				pairedComponent(baseline, pilot, production, 'first', estimate.first, 0);
				pairedComponent(baseline, pilot, production, 'rest', estimate.rest, 0);
				const valid = [...estimate.sky, ...estimate.first, ...estimate.rest].every(
					(value) => Number.isFinite(value) && value >= 0,
				);
				if (!valid) {
					work.paired.declined++;
					work.paired.fresh++;
					reason('invalid-component');
					continue;
				}
				if (actualVariance > decision.retainedVariance && o.paired !== 'force') {
					work.paired.declined++;
					work.paired.fresh++;
					reason('production-variance');
					continue;
				}
				const auditStart = now();
				const audit = auditPaired(
					scene,
					set,
					receiver,
					gatherGuide,
					o.pairedAuditRays,
					o.seed,
					o.offset,
					first,
					rest,
					radiance,
					fog,
					work.gather,
				);
				const auditMs = now() - auditStart;
				work.paired.auditMilliseconds += auditMs;
				if (!audit) {
					work.paired.declined++;
					work.paired.fresh++;
					reason('audit-unavailable');
					continue;
				}
				work.paired.auditRays += audit.count;
				const actualMs = baseline.milliseconds + pilotMs + productionMs + auditMs;
				const actualTimeRatio =
					decision.retainedVariance > 0
						? (actualVariance * actualMs) / (decision.retainedVariance * Math.max(1e-9, freshMs))
						: Infinity;
				if (o.paired !== 'force' && !(actualTimeRatio <= 1 - o.pairedTarget)) {
					work.paired.declined++;
					work.paired.fresh++;
					reason('production-time');
					continue;
				}
				const total: [number, number, number] = [
					estimate.sky[0]! + estimate.first[0]! + estimate.rest[0]!,
					estimate.sky[1]! + estimate.first[1]! + estimate.rest[1]!,
					estimate.sky[2]! + estimate.first[2]! + estimate.rest[2]!,
				];
				const z = auditZ(total, actualVariance, audit);
				work.paired.auditZ = z;
				if (z > 4) {
					work.paired.auditRejected++;
					work.paired.declined++;
					work.paired.fresh++;
					reason('audit-rejected');
					continue;
				}
				receivers.sky.set(estimate.sky, r * 3);
				receivers.bounceOne.set(estimate.first, r * 3);
				receivers.remaining.set(estimate.rest, r * 3);
				work.paired.paired++;
				labels.add('paired-estimate');
			}
			work.paired.milliseconds = now() - start;
			if (ratios.length)
				work.paired.varianceRatio = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
			if (costs.length)
				work.paired.varianceCostRatio = costs.reduce((sum, value) => sum + value, 0) / costs.length;
			if (times.length)
				work.paired.timeCostRatio = times.reduce((sum, value) => sum + value, 0) / times.length;
			if (work.paired.declined && !work.paired.paired) labels.add('paired-declined');
		}
		if (paired) {
			recordBaselines(
				paired,
				receiverStates.values(),
				first,
				rest,
				radiance,
				fog,
				operator.generation,
				mediumKey,
				gatherGuide?.key ?? '',
				gatherMilliseconds,
			);
			work.paired.baselineBytes = paired.bytes;
			work.paired.evicted = paired.evicted;
		}

		// D3: the table this batch measured guides the next one. It is built from
		// verified first crossings only, after the solve that gives every hit its
		// retained exitance; this batch itself sampled the pinned table.
		let portal: PortalTable | null = null;
		if (guide && o.portals === 'histogram') {
			const crossings = collectCrossings(
				guide.table,
				rows,
				gathered.map((entry) => entry.row),
				{ set, x: solution.x, radiance, fog },
			);
			portal = buildPortalTable(scene.apertures, o.portalResolution, crossings);
			work.portal = {
				...portalStats,
				mode: guide.table.mode,
				cells: portal.portals.reduce((sum, entry) => sum + entry.cells.length, 0),
				portals: portal.portals.length,
				crossings: portal.crossings,
				zeroCells: portal.zeroCells,
				tableMilliseconds: portal.milliseconds,
				bytes: portal.bytes,
			};
		}
		if (guide) {
			work.portal = portal
				? {
						...portalStats,
						mode: guide.table.mode,
						cells: portal.portals.reduce((sum, entry) => sum + entry.cells.length, 0),
						portals: portal.portals.length,
						crossings: portal.crossings,
						zeroCells: portal.zeroCells,
						tableMilliseconds: portal.milliseconds,
						bytes: portal.bytes,
					}
				: { ...portalStats };
		}
		await lap('gather');

		const { display, product } = await displayPhase(
			pass,
			request.display,
			{ x: solution.x, fog, first },
			lights,
		);
		await lap('display');

		work.retainedBytes = retainedTotal(operator, W.bytes, rows, shadows, gathered, product);
		const retained = retainedDiagnostics(rows, shadows, gathered);
		work.retainedUncertain = retained.uncertain + (product?.stats.uncertain ?? 0);
		work.retainedLost = retained.lost + (product?.stats.lost ?? 0);
		if (work.retainedUncertain) labels.add('uncertain-rays');
		if (work.retainedLost) labels.add('unresolved-contact');
		if (work.contact.uncertainArea > 0) labels.add('approximate-contact');
		// Publication safety: a non-finite value anywhere downstream of the solve
		// invalidates the result (the solve itself checks its operator and solution).
		let status = solution.status;
		const finite =
			allFinite(h0) &&
			Object.values(receivers).every((v) => typeof v === 'number' || allFinite(v)) &&
			(product?.stats.nonFinite ?? 0) === 0;
		if (!finite) {
			status = 'invalid';
			labels.add('non-finite');
		}

		this.#state = {
			mediumKey,
			optionsKey,
			set,
			rows,
			shadows,
			receivers: receiverStates,
			operator,
			x: solution.x,
			display,
			hierarchy,
			hierarchyKey,
			portal,
			paired,
		};
		const multigridBytes = (hierarchy?.bytes ?? 0) + this.#factors.bytes;
		const d3Bytes = (portal?.bytes ?? 0) + (paired?.bytes ?? 0);
		work.memory = memoryLedger(
			{ ...this.#state, receivers: receiverStates.values() },
			W.bytes,
			prior ? this.#retained : 0,
			product,
			multigridBytes,
		);
		work.memory.retained += d3Bytes;
		work.memory.peak += d3Bytes;
		work.retainedBytes += multigridBytes + d3Bytes;
		this.#retained = work.memory.retained;
		// An invalid or unbounded solution, operator or record set never seeds a later
		// warm solve: the engine forgets everything and the next update starts cold.
		if (quality(status, labels) === 'invalid') {
			this.#state = null;
			this.#retained = 0;
			work.retention = 'discarded-invalid';
		}
		const { x, withheld, ...stats } = solution;
		this.#withheld = this.#state ? Uint8Array.from(withheld) : null;
		return {
			status,
			quality: quality(status, labels),
			generation: operator.generation,
			// Never alias retained state (operator.area, state.x): a host may transfer
			// every array of a result to another thread.
			patches: {
				keys: set.patches.map((p) => p.key),
				area: Float64Array.from(operator.area),
				rho,
				h0,
				b: Float64Array.from(x),
				withheld,
			},
			receivers,
			solve: stats,
			operator: {
				nonzeros: operator.col.length,
				projectionMass: operator.projectionMass,
				rawMass: operator.rawMass,
				bytes: operator.bytes,
				q: solution.q,
			},
			labels: [...labels].sort(),
			work,
			display: product,
		};
	}
}
