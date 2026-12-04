/**
 * Snapshot-qualified floor support for Scene operations.
 *
 * Every Scene operation that needs support re-derives it from the **snapshot's**
 * canonical Layout compile through the landed `layout-core` floor-support query.
 * Two things follow from that, and both are structural here:
 *
 * - **No captured geometry, no mesh height.** A support query runs against
 *  compiled `room-floor` records, so a renderer hit's face Y cannot enter a
 *  committed pose (the planner has nowhere to put it).
 * - **The datum is the support of last resort.** Where no Room floor
 *  covers a point, the Layout's explicit horizontal datum supports it, so object
 *  creation never needs an enclosure. A Room floor always wins where it exists,
 *  and the datum goes through the same selection: an operation that must keep
 *  another resting elevation refuses rather than dropping to the datum.
 * - **The snapshot is the qualification.** The compile is a pure function of the
 *  accepted Layout, so the support generation identity is derived from the
 *  snapshot's own content identity (`sceneSupportGenerationId`). There is no
 *  viewport generation to map here — the host↔F4 wiring owns that mapping. A captured choice from another generation refuses instead of
 *  being re-resolved against a source the creator never saw.
 *
 * Selection never picks an elevation: a required elevation must be yielded by
 * the snapshot, and more than one eligible floor context is `choice-required`.
 * Candidate order is not an input to the decision — `selectSceneSupport`
 * filters and resolves by identity/elevation, so reordering the query's polygon
 * records cannot change the answer.
 */
import {
	DATUM_SUPPORT_ORDER_KEY,
	FLOOR_SUPPORT_TOLERANCES,
	chooseFloorSupport,
	datumFloorId,
	datumSupportCandidate,
	floorSupportSnapshotOf,
	layoutDatumElevation,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
	type FloorSupportCandidate,
	type FloorSupportQueryResult,
	type OverheadSupportCandidate,
	type OverheadSupportQueryResult,
} from '@portfolio/layout-core/room';
import {
	compileWallFirstLayoutGeometry,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';

/** The compile/support generation of one accepted snapshot. */
export function sceneSupportGenerationId(sourceContentId: string): string {
	return `scene-support@${sourceContentId}`;
}

/**
 * A creator's captured support choice, qualified by the generation it was made
 * against. The generation travels with the choice so a stale one is refused
 * rather than silently re-resolved.
 */
export type SceneSupportChoice =
	| { readonly kind: 'order-key'; readonly orderKey: string; readonly generationId: string }
	| { readonly kind: 'elevation'; readonly elevation: number; readonly generationId: string }
	/**
	 * Alt free placement: a new Scene object rests on the working horizon even
	 * though no compiled floor supports that point. This is never a floor choice;
	 * a move or resize that captures it refuses rather than floating an object.
	 */
	| { readonly kind: 'free'; readonly elevation: number; readonly generationId: string };

/** Stable choice identity of Alt free placement; it can never equal a witness key. */
export const FREE_PLACEMENT_ORDER_KEY = 'stage-free-placement';

/** The datum and Alt free placement are the only choices that carry no witness. */
export function witnesslessSupportAllowed(orderKey: string): boolean {
	return orderKey === DATUM_SUPPORT_ORDER_KEY || orderKey === FREE_PLACEMENT_ORDER_KEY;
}

export type SceneSupportSelection =
	| { readonly kind: 'resolved'; readonly support: FloorSupportCandidate }
	| {
			readonly kind: 'choice-required';
			readonly candidates: readonly FloorSupportCandidate[];
			readonly message: string;
	  }
	| {
			readonly kind: 'no-support';
			readonly message: string;
			/** Every elevation the snapshot does yield here, for creator disclosure. */
			readonly availableElevations: readonly number[];
	  }
	| { readonly kind: 'stale-generation'; readonly message: string }
	| { readonly kind: 'unsupported'; readonly code: string; readonly message: string };

/**
 * Select one support from an already-queried candidate list.
 *
 * `requiredElevation` is the resting elevation the operation must preserve
 * (`null` for an explicit re-seat, which owns the resulting Y). A captured
 * choice is honoured only at the same generation; a choice the snapshot no
 * longer yields is `choice-required`, never a silent fallback to the first
 * candidate. When no choice was captured exactly one eligible candidate
 * resolves; zero is `no-support`; more than one asks the creator.
 */
export function selectSceneSupport(input: {
	readonly candidates: readonly FloorSupportCandidate[];
	readonly generationId: string;
	readonly requiredElevation: number | null;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneSupportSelection {
	const { candidates, generationId, requiredElevation, choice } = input;
	if (
		requiredElevation !== null &&
		(typeof requiredElevation !== 'number' || !Number.isFinite(requiredElevation))
	) {
		return {
			kind: 'unsupported',
			code: 'invalid-value',
			message: 'A required resting elevation must be a finite number.',
		};
	}
	if (choice !== undefined && choice.generationId !== generationId) {
		return {
			kind: 'stale-generation',
			message: `The captured support choice was made against generation "${choice.generationId}" and this snapshot is "${generationId}".`,
		};
	}
	if (choice?.kind === 'free') {
		return {
			kind: 'unsupported',
			code: 'free-placement-only',
			message:
				'Free placement is only valid for a new Scene object; an existing object must stay on a floor.',
		};
	}

	const eligible =
		requiredElevation === null
			? [...candidates]
			: candidates.filter(
					(candidate) =>
						Math.abs(candidate.elevation - requiredElevation) <=
						FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters,
				);

	if (choice !== undefined) {
		const chosen = chooseFloorSupport(candidates, choice);
		if (chosen.kind === 'choice-required' || chosen.kind === 'invalid-choice') {
			// Only the contexts this operation could actually use are disclosed: a
			// candidate at another elevation would refuse on selection.
			if (eligible.length === 0) {
				return {
					kind: 'no-support',
					message: `The captured support choice is no longer usable (${chosen.kind === 'choice-required' ? 'it is ambiguous' : chosen.message}) and no floor supports the required elevation ${requiredElevation} m.`,
					availableElevations: elevationsOf(candidates),
				};
			}
			return {
				kind: 'choice-required',
				candidates: eligible,
				message:
					chosen.kind === 'choice-required'
						? 'The captured support choice is ambiguous.'
						: `The captured support choice is no longer yielded by this snapshot (${chosen.message})`,
			};
		}
		if (
			requiredElevation !== null &&
			Math.abs(chosen.support.elevation - requiredElevation) >
				FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters
		) {
			return {
				kind: 'no-support',
				message: `This operation must keep its contact at elevation ${requiredElevation} m, and the chosen support is at ${chosen.support.elevation} m. Reseating on another floor is an explicit Place on floor.`,
				availableElevations: elevationsOf(candidates),
			};
		}
		return { kind: 'resolved', support: chosen.support };
	}

	if (eligible.length === 0) {
		return {
			kind: 'no-support',
			message: `Nothing supports this point at ${requiredElevation === null ? 'any elevation' : `${requiredElevation} m`}; an object keeps its height when it moves.`,
			availableElevations: elevationsOf(candidates),
		};
	}
	if (eligible.length === 1) return { kind: 'resolved', support: eligible[0]! };
	return {
		kind: 'choice-required',
		candidates: eligible,
		message: `${eligible.length} floor contexts or elevations support this point; the creator must choose one.`,
	};
}

export type SceneSupportResolution =
	| {
			readonly kind: 'resolved';
			readonly support: FloorSupportCandidate;
			readonly generationId: string;
	  }
	| {
			readonly kind: 'refused';
			readonly code:
				| 'no-support'
				| 'support-choice-required'
				| 'stale-generation'
				| 'unsupported-surface';
			readonly message: string;
			readonly candidates: readonly FloorSupportCandidate[];
	  };

/**
 * Re-derive floor support for one world X/Z from the snapshot's canonical
 * compile.
 *
 * The compile is the same one the runtime uses, and the query is the landed
 * Layout-owned query; this function contributes only the generation
 * qualification and the selection rule.
 */
export function resolveSceneSupport(input: {
	readonly layout: LayoutDocumentWallFirst;
	readonly sourceContentId: string;
	readonly point: LayoutVec2;
	readonly requiredElevation: number | null;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneSupportResolution {
	const generationId = sceneSupportGenerationId(input.sourceContentId);
	// The canonical read: an accepted (frozen) Layout compiles once per document.
	const geometry = compileWallFirstLayoutGeometry(input.layout).geometry;
	return resolveSceneSupportOnGeometry({ ...input, geometry, generationId });
}

/**
 * The same resolution over an already compiled Layout. The Stage previews through
 * this, so a shown pose and the planner's commit cannot disagree about support.
 */
export function resolveSceneSupportOnGeometry(input: {
	readonly geometry: CompiledLayoutGeometry;
	readonly generationId: string;
	readonly point: LayoutVec2;
	readonly requiredElevation: number | null;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneSupportResolution {
	const { geometry, generationId, point } = input;
	const choice = input.choice;
	if (choice?.kind === 'free') {
		if (choice.generationId !== generationId) {
			return {
				kind: 'refused',
				code: 'stale-generation',
				message: `The captured free placement was made against generation "${choice.generationId}" and this snapshot is "${generationId}".`,
				candidates: [],
			};
		}
		if (!Number.isFinite(choice.elevation)) {
			return {
				kind: 'refused',
				code: 'unsupported-surface',
				message: 'Free placement needs a finite horizon elevation.',
				candidates: [],
			};
		}
		return {
			kind: 'resolved',
			generationId,
			support: {
				queryPoint: [point[0], point[1]],
				elevation: choice.elevation,
				upNormal: [0, 1, 0],
				generationId,
				witnesses: [],
				orderKey: FREE_PLACEMENT_ORDER_KEY,
				label: 'Free placement',
			},
		};
	}
	const withDatum = queryWithDatum(geometry, generationId, point, choice);
	return fromQuery(withDatum, generationId, input.requiredElevation, choice);
}

/**
 * The corrected lifted-support rule (G-6).
 *
 * A lifted floor member keeps its Y, so its destination support is the highest
 * candidate at or below its unchanged base — never a candidate above it, such
 * as a mezzanine top. Zero eligible candidates is `no-support`; two distinct
 * floor contexts at the winning elevation still ask for a choice. This is the
 * one destination rule for single and group Move/Duplicate.
 */
export function resolveSceneSupportAtOrBelow(input: {
	readonly layout: LayoutDocumentWallFirst;
	readonly sourceContentId: string;
	readonly point: LayoutVec2;
	readonly ceiling: number;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneSupportResolution {
	const generationId = sceneSupportGenerationId(input.sourceContentId);
	const geometry = compileWallFirstLayoutGeometry(input.layout).geometry;
	return resolveSceneSupportAtOrBelowOnGeometry({ ...input, geometry, generationId });
}

export function resolveSceneSupportAtOrBelowOnGeometry(input: {
	readonly geometry: CompiledLayoutGeometry;
	readonly generationId: string;
	readonly point: LayoutVec2;
	readonly ceiling: number;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneSupportResolution {
	const { geometry, generationId, point, ceiling, choice } = input;
	if (choice?.kind === 'free') {
		return {
			kind: 'refused',
			code: 'unsupported-surface',
			message:
				'Free placement is only valid for a new Scene object; a lifted object keeps its floor support.',
			candidates: [],
		};
	}
	if (!Number.isFinite(ceiling)) {
		return {
			kind: 'refused',
			code: 'unsupported-surface',
			message: 'A lifted support ceiling must be a finite elevation.',
			candidates: [],
		};
	}
	const queried = queryWithDatum(geometry, generationId, point, choice);
	if (queried.kind !== 'candidates') return fromQuery(queried, generationId, null, choice);
	const all = queried.candidates;
	const eligible = all.filter(
		(candidate) =>
			candidate.elevation <= ceiling + FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters,
	);
	if (eligible.length === 0) {
		return {
			kind: 'refused',
			code: 'no-support',
			message: `Nothing at or below ${ceiling} m supports this point; a lifted object keeps its height and cannot rise onto a higher surface.`,
			candidates: all,
		};
	}
	const highest = Math.max(...eligible.map((candidate) => candidate.elevation));
	const atHighest = eligible.filter(
		(candidate) =>
			Math.abs(candidate.elevation - highest) <= FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters,
	);
	if (choice !== undefined) {
		const chosen = chooseFloorSupport(atHighest, choice);
		if (chosen.kind === 'choice-required' || chosen.kind === 'invalid-choice') {
			return {
				kind: 'refused',
				code: 'support-choice-required',
				message:
					chosen.kind === 'choice-required'
						? 'The captured support choice is ambiguous at the lifted destination.'
						: `The captured support choice is not the highest support at or below the lifted base (${chosen.message})`,
				candidates: atHighest,
			};
		}
		if (
			Math.abs(chosen.support.elevation - highest) >
			FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters
		) {
			return {
				kind: 'refused',
				code: 'support-choice-required',
				message: `The captured support choice is below the highest support at or below the lifted base (${highest} m).`,
				candidates: atHighest,
			};
		}
		return { kind: 'resolved', support: chosen.support, generationId };
	}
	if (atHighest.length === 1) {
		return { kind: 'resolved', support: atHighest[0]!, generationId };
	}
	return {
		kind: 'refused',
		code: 'support-choice-required',
		message: `${atHighest.length} floor contexts support the lifted destination at ${highest} m; the creator must choose one.`,
		candidates: atHighest,
	};
}

/**
 * The downward support a mount hangs from, or the typed refusal.
 *
 * This is T1's own overhead query, consumed unchanged: closed-Space lids and
 * overhead-region undersides at one X/Z, above the floor the caller already
 * resolved, ordered by increasing elevation. The lowest candidate is the mount
 * datum; no hit height, `ceilingElevation` read or mesh face enters it, so Scene
 * adds no second ceiling authority.
 */
export type SceneOverheadSupportResolution =
	| {
			readonly kind: 'resolved';
			readonly support: OverheadSupportCandidate;
			readonly generationId: string;
	  }
	| {
			readonly kind: 'refused';
			readonly code:
				| 'no-overhead-support'
				| 'stale-generation'
				| 'non-finite-point'
				| 'missing-generation-id'
				| 'non-finite-height'
				| 'missing-support-facts'
				| 'contradictory-support-facts';
			readonly message: string;
			readonly candidates: readonly OverheadSupportCandidate[];
	  };

export function resolveSceneOverheadSupport(input: {
	readonly layout: LayoutDocumentWallFirst;
	readonly sourceContentId: string;
	readonly point: LayoutVec2;
	readonly aboveElevation: number;
	readonly evidenceGenerationId?: string;
}): SceneOverheadSupportResolution {
	const geometry = compileWallFirstLayoutGeometry(input.layout).geometry;
	return resolveSceneOverheadSupportOnGeometry({
		...input,
		geometry,
		generationId: sceneSupportGenerationId(input.sourceContentId),
	});
}

export function resolveSceneOverheadSupportOnGeometry(input: {
	readonly geometry: CompiledLayoutGeometry;
	readonly generationId: string;
	readonly point: LayoutVec2;
	readonly aboveElevation: number;
	readonly evidenceGenerationId?: string;
}): SceneOverheadSupportResolution {
	const queried: OverheadSupportQueryResult = queryOverheadSupports(
		overheadSupportSnapshotOf(input.geometry),
		{
			generationId: input.generationId,
			...(input.evidenceGenerationId === undefined
				? {}
				: { evidenceGenerationId: input.evidenceGenerationId }),
			x: input.point[0],
			z: input.point[1],
			aboveElevation: input.aboveElevation,
		},
	);
	switch (queried.kind) {
		case 'candidates':
			// The query orders by increasing elevation, so the first candidate is the
			// face a pendant hangs from.
			return {
				kind: 'resolved',
				support: queried.candidates[0]!,
				generationId: input.generationId,
			};
		case 'none':
			return {
				kind: 'refused',
				code: 'no-overhead-support',
				message: 'Nothing overhead supports this point.',
				candidates: [],
			};
		case 'stale-generation':
			return {
				kind: 'refused',
				code: 'stale-generation',
				message: queried.message,
				candidates: [],
			};
		case 'invalid-input':
		case 'unsupported':
			return {
				kind: 'refused',
				code: queried.code,
				message: queried.message,
				candidates: [],
			};
	}
}

function queryWithDatum(
	geometry: CompiledLayoutGeometry,
	generationId: string,
	point: LayoutVec2,
	choice: SceneSupportChoice | undefined,
): FloorSupportQueryResult {
	// Layout publishes both `room-floor` and `region-top` upward supports; Scene
	// placement consumes the same query the runtime uses, so an authored floor
	// region is a genuine support and never a second elevation authority here.
	const queried = queryFloorSupports(floorSupportSnapshotOf(geometry), {
		generationId,
		...(choice === undefined ? {} : { evidenceGenerationId: choice.generationId }),
		x: point[0],
		z: point[1],
	});
	const datum = () =>
		datumSupportCandidate({
			elevation: layoutDatumElevation(geometry),
			generationId,
			x: point[0],
			z: point[1],
		});
	if (queried.kind === 'none') return { kind: 'candidates', candidates: [datum()] };
	if (queried.kind !== 'candidates') return queried;
	// A floor on a higher storey covers the point without standing on the
	// ground: under an overhang the datum is still the floor beneath, offered
	// beside the storey above exactly as a stacked Ground floor is (ML9). Only
	// a support of the base storey decides the datum's elevation away.
	const base = datumFloorId(geometry);
	const grounded = queried.candidates.some((candidate) =>
		candidate.witnesses.some((witness) => witness.floorId === base),
	);
	return grounded ? queried : { kind: 'candidates', candidates: [datum(), ...queried.candidates] };
}

function fromQuery(
	queried: FloorSupportQueryResult,
	generationId: string,
	requiredElevation: number | null,
	choice: SceneSupportChoice | undefined,
): SceneSupportResolution {
	if (queried.kind === 'none') {
		return {
			kind: 'refused',
			code: 'no-support',
			message: 'Nothing supports this point.',
			candidates: [],
		};
	}
	if (queried.kind === 'invalid-input') {
		return {
			kind: 'refused',
			code: 'unsupported-surface',
			message: queried.message,
			candidates: [],
		};
	}
	if (queried.kind === 'stale-generation') {
		return {
			kind: 'refused',
			code: 'stale-generation',
			message: queried.message,
			candidates: [],
		};
	}
	if (queried.kind === 'unsupported') {
		return {
			kind: 'refused',
			code: 'unsupported-surface',
			message: queried.message,
			candidates: [],
		};
	}

	const selection = selectSceneSupport({
		candidates: queried.candidates,
		generationId,
		requiredElevation,
		...(choice === undefined ? {} : { choice }),
	});
	switch (selection.kind) {
		case 'resolved':
			return { kind: 'resolved', support: selection.support, generationId };
		case 'choice-required':
			return {
				kind: 'refused',
				code: 'support-choice-required',
				message: selection.message,
				candidates: selection.candidates,
			};
		case 'no-support':
			return {
				kind: 'refused',
				code: 'no-support',
				message: selection.message,
				candidates: queried.candidates,
			};
		case 'stale-generation':
			return {
				kind: 'refused',
				code: 'stale-generation',
				message: selection.message,
				candidates: queried.candidates,
			};
		case 'unsupported':
			return {
				kind: 'refused',
				code: 'unsupported-surface',
				message: selection.message,
				candidates: queried.candidates,
			};
	}
}

function elevationsOf(candidates: readonly FloorSupportCandidate[]): readonly number[] {
	return [...new Set(candidates.map((candidate) => candidate.elevation))].sort(
		(left, right) => left - right,
	);
}
