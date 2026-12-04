import type { Vec3 } from '@portfolio/camera-core/camera';
import {
	createPlanRetainer,
	eligiblePlanFragments,
	planDependsOnTarget,
	planTargetsLiveView,
	type PlanEvaluationResult,
	type PlanFragment,
	type PlanParameters,
} from '@portfolio/layout-core/world';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { StageReadSnapshot } from '../accepted-read';
import { planParameters, type PlanParameterOverrides } from '../plan-parameters';

type PlanSource = Pick<StageReadSnapshot, 'compileGeneration'> & {
	readonly domain: Pick<StageReadSnapshot['domain'], 'datumMeters' | 'geometry'>;
};

/** One Plan retainer and its live parameters for the facade lifetime. */
export function createPlanView(input: {
	readonly snapshot: () => PlanSource;
	readonly target: () => Vec3;
}) {
	/** The host's live Plan parameters: calibration defaults plus what the host set. */
	let planOverrides: PlanParameterOverrides = {};
	/** The horizon's datum the cut is measured from; the admitted Layout datum until set. */
	const datumOf = (snapshot: PlanSource) =>
		planOverrides.datumMeters ?? snapshot.domain.datumMeters;
	/**
	 * The retained Plan evaluation, with the exact inputs it was produced from.
	 *
	 * **Why retention is exact.** An evaluation's only target-dependent output is
	 * its echoed `target` unless the lateral span is bounded
	 * (`planDependsOnTarget`), and the shipped provider default is explicit
	 * unbounded coverage. So a moving inspection target — every pan frame — names
	 * the same fragments, the same membership, the same streams and the same
	 * bounds. Re-deriving them is work proportional to the project for a change
	 * that is provably worth none of it.
	 *
	 * The retained evaluation reports the **live** target through
	 * `planTargetsLiveView`, so the field is never stale while the object identity
	 * stays fixed: nothing downstream re-derives on a pan either.
	 *
	 * A non-finite target is never served from here. The parameter boundary refuses
	 * it, and a cache that answered "evaluated" for a target no evaluation could
	 * accept would be a correctness bug dressed as an optimisation.
	 */
	let retainedPlan: { readonly key: string; readonly result: PlanEvaluationResult } | null = null;

	/**
	 * The Plan evaluator, kept across accepted edits.
	 *
	 * The key above answers "is this the same evaluation?". This answers the harder
	 * question a new generation asks: "which sources did the edit actually change?".
	 * An accepted Wall move changes the compile generation, and therefore every
	 * fragment's `ref`, so the fragment array is necessarily rebuilt — but the
	 * *derivation* behind each source (its placement, stream and membership row) is
	 * unchanged for every source the edit did not touch. The retainer keeps those and
	 * is handed only the work that is new, so a commit no longer re-sorts, re-measures
	 * and re-groups the whole project to place one Wall.
	 *
	 * It is one retainer for the facade's lifetime, not one per evaluation: its value
	 * is exactly what it remembers between them.
	 */
	const planRetainer = createPlanRetainer();
	/**
	 * The whole-building reading the 3D pick asks for keeps its own retainer and
	 * retained result, so alternating it with the storey Plan the Index and Paper
	 * read never discards either.
	 */
	const wholeRetainer = createPlanRetainer();
	let retainedWhole: { readonly key: string; readonly result: PlanEvaluationResult } | null = null;

	function liveTarget(): LayoutVec2 {
		const target = input.target();
		return [target[0], target[2]];
	}

	/**
	 * Everything an evaluation reads, in one string. `target` appears only when the
	 * parameters or the target itself make it an input.
	 *
	 * Lists are JSON-encoded only when non-empty, so the ordinary frame (no filter,
	 * no reveal) does no serialization at all — and a non-empty list cannot be made
	 * ambiguous by a source id containing the separator.
	 */
	function planRetentionKey(
		snapshot: PlanSource,
		parameters: PlanParameters,
		target: LayoutVec2,
		targetMatters: boolean,
	): string {
		const span =
			parameters.lateralSpanHalfWidthMeters === null
				? 'u'
				: `b${parameters.lateralSpanHalfWidthMeters}`;
		const filter =
			parameters.sourceKindFilter === null ? '' : `f${JSON.stringify(parameters.sourceKindFilter)}`;
		const reveal = parameters.reveal.length === 0 ? '' : `r${JSON.stringify(parameters.reveal)}`;
		return [
			snapshot.compileGeneration,
			datumOf(snapshot),
			parameters.cutHeightMeters,
			parameters.depthMeters,
			span,
			filter,
			reveal,
			targetMatters ? `t${target[0]}:${target[1]}` : '',
		].join('|');
	}

	/** The effective Plan parameters, as the retention key sees them. */
	function effectivePlanContext(): {
		parameters: PlanParameters;
		target: LayoutVec2;
		finiteTarget: boolean;
	} {
		const parameters = planParameters(planOverrides);
		const target = liveTarget();
		return {
			parameters,
			target,
			finiteTarget: Number.isFinite(target[0]) && Number.isFinite(target[1]),
		};
	}

	function planFor(overrides?: PlanParameterOverrides): PlanEvaluationResult {
		const effective = overrides === undefined ? planOverrides : { ...planOverrides, ...overrides };
		const parameters = planParameters(effective);
		const whole = effective.vertical === 'whole';
		const retainer = whole ? wholeRetainer : planRetainer;
		const context = (snapshot: PlanSource, target: LayoutVec2) => ({
			generationId: snapshot.compileGeneration,
			target,
			datumMeters: effective.datumMeters ?? snapshot.domain.datumMeters,
			...(whole ? { vertical: 'whole' as const } : {}),
		});
		const target = liveTarget();
		const finiteTarget = Number.isFinite(target[0]) && Number.isFinite(target[1]);
		const targetMatters = planDependsOnTarget(parameters) || !finiteTarget;
		const currentSnapshot = input.snapshot();
		if (finiteTarget) {
			const key = planRetentionKey(currentSnapshot, parameters, target, targetMatters);
			const held = whole ? retainedWhole : retainedPlan;
			if (held !== null && held.key === key) return held.result;
			const result = retainer.evaluate(
				currentSnapshot.domain.geometry,
				parameters,
				context(currentSnapshot, target),
			);
			const retained: PlanEvaluationResult =
				result.kind === 'evaluated' && !targetMatters
					? { kind: 'evaluated', plan: planTargetsLiveView(result.plan, liveTarget) }
					: result;
			if (whole) retainedWhole = { key, result: retained };
			else retainedPlan = { key, result: retained };
			return retained;
		}
		// A non-finite target is the parameter boundary's refusal to make, not a
		// cache hit's; it is never retained.
		return retainer.evaluate(
			currentSnapshot.domain.geometry,
			parameters,
			context(currentSnapshot, target),
		);
	}

	function planDependencyKey(): string {
		const snapshot = input.snapshot();
		const { parameters, target, finiteTarget } = effectivePlanContext();
		// A non-finite target is never retained, so its key must differ from every
		// retained one; the boundary refuses it on the next `plan` call either way.
		if (!finiteTarget) return `${planRetentionKey(snapshot, parameters, target, false)}|non-finite`;
		return planRetentionKey(snapshot, parameters, target, planDependsOnTarget(parameters));
	}

	function setPlanParameters(overrides: PlanParameterOverrides): void {
		planOverrides = { ...planOverrides, ...overrides };
	}

	function eligibleFragments(): readonly PlanFragment[] {
		const result = planFor();
		return result.kind === 'evaluated' ? eligiblePlanFragments(result.plan) : [];
	}

	return {
		plan: planFor,
		planDependencyKey,
		setPlanParameters,
		eligibleFragments,
	};
}
