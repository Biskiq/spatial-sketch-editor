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
import { buildPatchSet, globalPatch } from './exchange';
import { patchOfHit } from './patches';
import type { Vec3 } from '../atmosphere/types';
import { applyGather, compressGather } from './gather';
import { buildOperator } from './operator';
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
import { vec3 } from './random';
import { changedBoxes, retentionDomain } from './retention';
import { allFinite, type Solution, solve } from './solve';
import { addDirect, shadowKey, skyIrradiance, skyRadiance } from './sources';
import { memoryLedger } from './memory';
import { newPortalStats } from './portal';
import { committedPortalEpoch, measurePortalTable, preparePortalGuides } from './portal-phase';
import { exchangePhase } from './exchange-phase';
import { prepareReflectance } from './reflectance-phase';
import type { PortalTable } from './portal';
import { stageBaselines } from './paired';
import { createSkySampler, type SkySampler } from '../transport/sky-sampler';
import { bindAssemblyPlan, planAssemblies, type AssemblyBox } from './assemblies';
import { ExactFactorCache, emptyExactWork, solveExactAssemblies } from './assembly-elimination';
import { BoundaryCache, solveBoundaryAssemblies } from './assembly-boundary';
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

function insideBox(box: AssemblyBox, p: Vec3): boolean {
	const pad = 1e-9;
	return (
		p[0] >= box.min[0] - pad &&
		p[0] <= box.max[0] + pad &&
		p[1] >= box.min[1] - pad &&
		p[1] <= box.max[1] + pad &&
		p[2] >= box.min[2] - pad &&
		p[2] <= box.max[2] + pad
	);
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalized(a: Vec3): Vec3 | null {
	const length = Math.hypot(a[0], a[1], a[2]);
	return length > 1e-12 ? [a[0] / length, a[1] / length, a[2] / length] : null;
}
/** Separating-axis test between an AABB cage and a one-sided rectangle emitter OBB. */
function rectIntersectsBox(box: AssemblyBox, center: Vec3, u: Vec3, v: Vec3): boolean {
	if (insideBox(box, center)) return true;
	const uLength = Math.hypot(u[0], u[1], u[2]);
	const vLength = Math.hypot(v[0], v[1], v[2]);
	if (uLength <= 1e-12 || vLength <= 1e-12) return false;
	const uDir = normalized(u);
	const vDir = normalized(v);
	if (!uDir || !vDir) return false;
	const normal = normalized(cross(uDir, vDir));
	const rectAxes: { axis: Vec3; extent: number }[] = [
		{ axis: uDir, extent: uLength },
		{ axis: vDir, extent: vLength },
	];
	if (normal) rectAxes.push({ axis: normal, extent: 0 });
	else {
		// Degenerate (collinear) axes: test the sampled segment endpoints conservatively.
		const corners: Vec3[] = [
			[center[0] + u[0] + v[0], center[1] + u[1] + v[1], center[2] + u[2] + v[2]],
			[center[0] + u[0] - v[0], center[1] + u[1] - v[1], center[2] + u[2] - v[2]],
			[center[0] - u[0] + v[0], center[1] - u[1] + v[1], center[2] - u[2] + v[2]],
			[center[0] - u[0] - v[0], center[1] - u[1] - v[1], center[2] - u[2] - v[2]],
		];
		return corners.some((corner) => insideBox(box, corner));
	}
	const boxCenter: Vec3 = [
		(box.min[0] + box.max[0]) / 2,
		(box.min[1] + box.max[1]) / 2,
		(box.min[2] + box.max[2]) / 2,
	];
	const half: Vec3 = [
		(box.max[0] - box.min[0]) / 2,
		(box.max[1] - box.min[1]) / 2,
		(box.max[2] - box.min[2]) / 2,
	];
	const delta: Vec3 = [center[0] - boxCenter[0], center[1] - boxCenter[1], center[2] - boxCenter[2]];
	const boxAxes: Vec3[] = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	const axes: Vec3[] = [...boxAxes, ...rectAxes.map((entry) => entry.axis)];
	for (const rectAxis of rectAxes.map((entry) => entry.axis))
		for (const boxAxis of boxAxes) {
			const candidate = normalized(cross(rectAxis, boxAxis));
			if (candidate) axes.push(candidate);
		}
	for (const rawAxis of axes) {
		const axis = normalized(rawAxis);
		if (!axis) continue;
		const distance = Math.abs(dot(delta, axis));
		const boxRadius = half[0] * Math.abs(axis[0]) + half[1] * Math.abs(axis[1]) + half[2] * Math.abs(axis[2]);
		let rectRadius = 0;
		for (const entry of rectAxes) rectRadius += entry.extent * Math.abs(dot(entry.axis, axis));
		if (distance > boxRadius + rectRadius + 1e-9) return false;
	}
	return true;
}

/** An emitter inside or touching a cage makes the boundary response ineligible. */
function hasInternalSource(box: AssemblyBox, sources: DiffuseSources): boolean {
	for (const light of sources.lights) {
		if (light.kind === 'point') {
			if (insideBox(box, light.position)) return true;
		} else if (light.kind === 'rect') {
			const { center, u, v } = light.emitter;
			if (rectIntersectsBox(box, center, u, v)) return true;
		}
	}
	return false;
}

export class DiffuseEngine {
	#state: State | null = null;
	/** Per patch: 1 where the last published solve withheld B. */
	#withheld: Uint8Array | null = null;
	/** The retained ledger total of `#state` (the next update's coexisting epoch). */
	#retained = 0;
	#generation = 0;
	/** Exact-identity factorization reuse across updates of this engine. */
	#factors = new FactorCache(4);
	/** D4 exact local-block factors and boundary response/factor caches. */
	#exactFactors = new ExactFactorCache(32);
	#boundaryCache = new BoundaryCache(8, 32);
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
		this.#exactFactors.clear();
		this.#boundaryCache.clear();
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
			o.paired,
			o.pairedBudgetBytes,
			o.assemblies,
			o.assemblyMinInstances,
			o.assemblyCageMargin,
			o.assemblyRays,
			o.assemblyResidualTolerance,
			o.assemblyFp16,
			o.assemblyFp16Tolerance,
			o.assemblyCutBudget,
			o.assemblySelfOnly,
		]);
		let previous = prior && prior.optionsKey === optionsKey ? prior : null;
		const fog = request.sources.fog;
		const radiance = skyRadiance(request.sources.sky, fog);
		if (request.sources.sky && o.skyShare > 0 && this.#samplerKey !== request.sources.key) {
			this.#samplerKey = request.sources.key;
			this.#sampler = createSkySampler((d) => radiance(d));
		}
		const portalStats = newPortalStats();
		const portalEpoch = previous?.portalEpoch ?? 0;
		const { guide, exchangeGuide, gatherGuide } = preparePortalGuides({
			scene,
			options: o,
			previousPortal: previous?.portal ?? null,
			sampler: this.#sampler,
			sourceKey: request.sources.key,
			stats: portalStats,
			epoch: portalEpoch,
		});

		// D4: plan eligible repeated assemblies before patch discretization so
		// promoted occurrences use a shared local-frame grid. The plan is only a
		// geometry/eligibility predicate; response and material factors are built
		// after patch and operator work and cached separately.
		const assemblyPlan = planAssemblies(scene, {
			mode: o.assemblies,
			minInstances: o.assemblyMinInstances,
			cageMargin: o.assemblyCageMargin,
			hasInternalSource: (box) => hasInternalSource(box, request.sources),
		});
		// Patches.
		const { set, rebuilt, contact } = buildPatchSet(
			scene,
			o.patch,
			previous?.set ?? null,
			request.changes,
			assemblyPlan.localFrames,
		);
		const boundAssemblyPlan =
			o.assemblies === 'off' ? assemblyPlan : bindAssemblyPlan(assemblyPlan, set, scene);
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

		// Exchange records: carry, invalidate, recast, birth, then deterministic
		// refinement replayed on retained prefixes.
		const { rows, exchangeChanged } = await exchangePhase({
			scene,
			set,
			previous,
			reused,
			boxes,
			options: o,
			work,
			guide: exchangeGuide,
			checkpoint,
		});
		await lap('exchange');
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
		const { rho, x0 } = prepareReflectance(scene, set, request, previous, labels);
		// The cycle appends the final refined basis and the albedo to this key, so a
		// residual dipole split or a repaint can never reuse another system's factors.
		if (accelerator) accelerator.cacheKey = hierarchyKey;
		let solution: Solution | null = null;
		let assemblyFallback: string | null = null;
		const assemblyActive =
			o.assemblies !== 'off' && boundAssemblyPlan.groups.some((group) => group.eligible.length > 0);
		if (assemblyActive && o.assemblies === 'exact') {
			const exact = solveExactAssemblies({
				original: operator,
				set,
				plan: boundAssemblyPlan,
				rho,
				h0,
				options: o,
				cache: this.#exactFactors,
			});
			if (exact.ok) {
				solution = exact.solution;
				work.assembly = exact.stats;
			} else {
				assemblyFallback = exact.reason;
				work.assembly = {
					...emptyExactWork(),
					arm: 'exact',
					groups: boundAssemblyPlan.groups.length,
					promoted: boundAssemblyPlan.groups.reduce((n, g) => n + g.eligible.length, 0),
					factorHits: exact.factorHits ?? 0,
					factorMisses: exact.factorMisses ?? 0,
					factorsFactored: exact.factorsFactored ?? 0,
					heldOutResidual: exact.heldOutResidual ?? 0,
					fallbackReason: exact.reason,
					bytes: exact.bytes,
				};
			}
		} else if (assemblyActive) {
			const boundary = solveBoundaryAssemblies({
				scene,
				set,
				plan: boundAssemblyPlan,
				rows,
				operator,
				rho,
				h0,
				options: o,
				cache: this.#boundaryCache,
				fog,
			});
			work.assembly = boundary.stats;
			if (boundary.ok) {
				solution = boundary.solution;
				if ('selfOnly' in boundary.stats && boundary.stats.selfOnly) labels.add('assembly-self-only');
				else if ('accepted' in boundary.stats && boundary.stats.accepted) labels.add('assembly-boundary');
			} else {
				assemblyFallback = boundary.reason;
			}
		}
		if (solution === null) {
			solution = solve(operator, rho, h0, x0, o, accelerator ?? undefined);
			if (assemblyFallback !== null) labels.add('assembly-fallback');
		}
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
		const gatherMilliseconds = now() - gatherStart;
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

		// D3: the table this batch measured guides the next one. It is built from
		// verified first crossings only, after the solve that gives every hit its
		// retained exitance; this batch itself sampled the pinned table.
		const measuredPortal = measurePortalTable({
			guide,
			options: o,
			apertures: scene.apertures,
			rows,
			gathered,
			set,
			x: solution.x,
			radiance,
			fog,
			stats: portalStats,
		});
		const portal = measuredPortal?.portal ?? null;
		if (measuredPortal) work.portal = measuredPortal.stats;
		else if (guide) work.portal = { ...portalStats };
		await lap('gather');

		const { display, product } = await displayPhase(
			pass,
			request.display,
			{ x: solution.x, fog, first },
			lights,
		);
		await lap('display');

		// Stage one fresh research baseline snapshot from this update's receiver
		// rows. The preceding snapshot is untouched until the final state commit;
		// the checkpoint below qualifies cancellation after preparation.
		let stagedPaired: import('./paired').PairedStore | null = null;
		if (o.paired === 'research') {
			const baselineStart = now();
			stagedPaired = stageBaselines(
				receiverStates.values(),
				first,
				rest,
				radiance,
				fog,
				operator.generation,
				mediumKey,
				gatherGuide?.key ?? '',
				gatherMilliseconds,
				o.pairedBudgetBytes,
			);
			work.paired.mode = o.paired;
			work.paired.baselines = stagedPaired.baselines.size;
			work.paired.baselineRays = [...stagedPaired.baselines.values()].reduce(
				(sum, baseline) => sum + baseline.count,
				0,
			);
			work.paired.baselineBytes = stagedPaired.bytes;
			work.paired.evicted = stagedPaired.evicted;
			work.paired.milliseconds = now() - baselineStart;
		}
		await checkpoint();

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
			portalEpoch: committedPortalEpoch(previous?.portal ?? null, portalEpoch, portal),
			paired: stagedPaired,
		};
		const multigridBytes = (hierarchy?.bytes ?? 0) + this.#factors.bytes;
		const d3Bytes = (portal?.bytes ?? 0) + (stagedPaired?.bytes ?? 0);
		work.memory = memoryLedger(
			{ ...this.#state, receivers: receiverStates.values() },
			W.bytes,
			prior ? this.#retained : 0,
			product,
			multigridBytes,
		);
		const assemblyBytes = this.#exactFactors.bytes + this.#boundaryCache.bytes().bytes;
		work.memory.assembly = assemblyBytes;
		work.memory.retained += d3Bytes + assemblyBytes;
		work.memory.peak += d3Bytes + assemblyBytes;
		work.retainedBytes += multigridBytes + d3Bytes + assemblyBytes;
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
