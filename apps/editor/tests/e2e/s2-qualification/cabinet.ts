/**
 * S2 qualification fixture: a native Collector's Cabinet definition.
 *
 * It exercises every S2 capability through the ordinary T5 source:
 *
 * - a literal carcase and plinth (extruded outlines);
 * - a **repeated pierced bay**: an extruded outline with an authored hole, so
 *   the hole gains its own inner loop, its own winding and its own side roles;
 * - a **turned finial**: a closed meridian revolved a full turn about Y, with a
 *   pole at each end of the on-axis run;
 * - one independent copy, remapped exactly as `duplicate-object` does.
 *
 * Each revision is the whole definition, never a patch: an edit is a new
 * immutable content revision, and the only identity that crosses it is the
 * member id and the outline/meridian key.
 */
import type { MaterialId, SceneFormSource } from '@portfolio/project-model/scene';
import {
	remapObjectDefinition,
	type ObjectComponent,
	type ObjectDefinition,
	type ObjectLinearRepeat,
	type ObjectRepeatMember,
	type SceneAssemblyEntity,
} from '@portfolio/project-model/scene-planning';

export const CABINET_DEFINITION_ID = 'def-collectors-cabinet';
export const CABINET_COPY_DEFINITION_ID = 'def-collectors-cabinet-copy';
export const CABINET_ROOT_ID = 'cabinet-a';
export const CABINET_TWIN_ID = 'cabinet-b';
export const CABINET_COPY_ROOT_ID = 'cabinet-copy';

export const CARCASE_ID = 'part-carcase';
export const PLINTH_ID = 'part-plinth';
export const FINIAL_ID = 'part-finial';
export const BAY_REPEAT_ID = 'repeat-bays';
export const BAY_MEMBERS = ['bay-1', 'bay-2', 'bay-3'] as const;

/** The fresh id T5 allocates when a removed member is inserted again. */
export const REINSERTED_BAY_ID = 'bay-4';

const CARCASE_KEYS = [11, 12, 13, 14] as const;
const PLINTH_KEYS = [21, 22, 23, 24] as const;
const BAY_KEYS = [31, 32, 33, 34] as const;
const BAY_HOLE_KEY = 41;
const BAY_HOLE_KEYS = [42, 43, 44, 45] as const;
/** A stable meridian point key per finial anchor; a radius change keeps them. */
const FINIAL_KEYS = [51, 52, 53, 54, 55, 56, 57] as const;

export function boxForm(width: number, height: number, depth: number, keys: readonly number[]): SceneFormSource {
	const hw = width / 2;
	const hd = depth / 2;
	return {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: height,
			holes: [],
			outline: [
				{ key: keys[0]!, u: -hw, v: -hd, smooth: false },
				{ key: keys[1]!, u: hw, v: -hd, smooth: false },
				{ key: keys[2]!, u: hw, v: hd, smooth: false },
				{ key: keys[3]!, u: -hw, v: hd, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: Math.max(...keys) + 1,
	};
}

/**
 * The pierced bay. `pierced` adds an authored hole through the bay's front face,
 * so the side run and the caps gain a hole loop with the hole's own winding.
 */
export function bayForm(
	width: number,
	height: number,
	depth: number,
	pierced: boolean,
	scale: readonly [number, number, number] = [1, 1, 1],
): SceneFormSource {
	// An elevation extrusion: the face is `width × height` and the depth runs
	// along Z, so a hole in the outline is a real opening through the face.
	const hw = width / 2;
	const hh = height / 2;
	const outline = [
		{ key: BAY_KEYS[0]!, u: -hw, v: -hh, smooth: false },
		{ key: BAY_KEYS[1]!, u: hw, v: -hh, smooth: false },
		{ key: BAY_KEYS[2]!, u: hw, v: hh, smooth: false },
		{ key: BAY_KEYS[3]!, u: -hw, v: hh, smooth: false },
	];
	const opening = { halfWidth: width * 0.2, halfHeight: height * 0.18 };
	return {
		generator: {
			kind: 'extrude',
			plane: 'elevation',
			extent: depth,
			holes: pierced
				? [
						{
							key: BAY_HOLE_KEY,
							outline: [
								{ key: BAY_HOLE_KEYS[0]!, u: -opening.halfWidth, v: -opening.halfHeight, smooth: false },
								{ key: BAY_HOLE_KEYS[1]!, u: opening.halfWidth, v: -opening.halfHeight, smooth: false },
								{ key: BAY_HOLE_KEYS[2]!, u: opening.halfWidth, v: opening.halfHeight, smooth: false },
								{ key: BAY_HOLE_KEYS[3]!, u: -opening.halfWidth, v: opening.halfHeight, smooth: false },
							],
						},
					]
				: [],
			outline,
		},
		scale: [scale[0], scale[1], scale[2]],
		nextKey: BAY_HOLE_KEYS[BAY_HOLE_KEYS.length - 1]! + 1,
	};
}

/**
 * The turned finial: a closed meridian in `(r, h)` that stays on one side of the
 * turning axis and touches it on one contiguous run (the closing edge), so a
 * pole sits at each end of that run. `radiusScale` edits only the radii.
 */
export function finialForm(radiusScale: number, seam = 0): SceneFormSource {
	const meridian: readonly (readonly [number, number])[] = [
		[0, 0],
		[0.06, 0],
		[0.086, 0.05],
		[0.1, 0.14],
		[0.072, 0.23],
		[0.034, 0.29],
		[0, 0.33],
	];
	return {
		generator: {
			kind: 'revolve',
			axis: 'y',
			seam,
			// A faceted meridian: a smooth join at an on-axis point would bow the
			// closing edge off the axis and split the pole run.
			outline: meridian.map(([r, h], index) => ({
				key: FINIAL_KEYS[index]!,
				u: r * radiusScale,
				v: h,
				smooth: false,
			})),
		},
		scale: [1, 1, 1],
		nextKey: 60,
	};
}

function leaf(form: SceneFormSource, materialId: MaterialId): ObjectComponent['leaf'] {
	return { kind: 'form', form, materialId, castShadow: true, receiveShadow: true };
}

function literal(
	id: string,
	name: string,
	position: readonly [number, number, number],
	form: SceneFormSource,
	materialId: MaterialId,
): ObjectComponent {
	return { id, name, position: [position[0], position[1], position[2]], rotation: [0, 0, 0], leaf: leaf(form, materialId) };
}

function bayRepeat(
	members: readonly ObjectRepeatMember[],
	form: SceneFormSource,
): ObjectLinearRepeat {
	return {
		id: BAY_REPEAT_ID,
		name: 'Glazed bay',
		template: { rotation: [0, 0, 0], leaf: leaf(form, 'wood-walnut-veneer') },
		origin: [-0.45, 0.08, 0],
		axis: 'x',
		spacing: 0.45,
		members,
	};
}

export type CabinetState = {
	readonly definition: ObjectDefinition;
	readonly finialRadiusScale: number;
	readonly bayPierced: boolean;
	readonly bayScale: readonly [number, number, number];
	readonly bayCount: number;
	/** The third member's id: T5 reuses a survivor's record, a reinsertion is fresh. */
	readonly thirdBayId: string;
	readonly reorder: boolean;
};

export function cabinetDefinition(state: CabinetState): ObjectDefinition {
	const components: ObjectComponent[] = [
		literal(CARCASE_ID, 'Carcase', [0, 0, 0], boxForm(1.4, 0.8, 0.42, CARCASE_KEYS), 'wood-walnut-veneer'),
		literal(PLINTH_ID, 'Plinth', [0, 0.8, 0], boxForm(1.46, 0.05, 0.46, PLINTH_KEYS), 'plaster-painted'),
		literal(FINIAL_ID, 'Turned finial', [0, 0.85, 0], finialForm(state.finialRadiusScale), 'metal-brass-satin'),
	];
	const members: ObjectRepeatMember[] = [
		{ id: BAY_MEMBERS[0], suppressed: false },
		{ id: BAY_MEMBERS[1], suppressed: false },
		...(state.bayCount >= 3 ? [{ id: state.thirdBayId, suppressed: false }] : []),
	].slice(0, state.bayCount);
	return {
		components: state.reorder ? [...components].reverse() : components,
		repeats: [bayRepeat(members, bayForm(0.38, 0.5, 0.06, state.bayPierced, state.bayScale))],
	};
}

/** Every revision of the journey, each one a full immutable definition. */
export function cabinetJourney(): {
	readonly base: ObjectDefinition;
	readonly finialEdited: ObjectDefinition;
	readonly sidePierced: ObjectDefinition;
	readonly bayResized: ObjectDefinition;
	readonly reordered: ObjectDefinition;
	readonly memberRemoved: ObjectDefinition;
	readonly memberReinserted: ObjectDefinition;
} {
	const state: CabinetState = {
		definition: undefined as unknown as ObjectDefinition,
		finialRadiusScale: 1,
		bayPierced: false,
		bayScale: [1, 1, 1],
		bayCount: 3,
		thirdBayId: BAY_MEMBERS[2],
		reorder: false,
	};
	const build = (patch: Partial<CabinetState>): ObjectDefinition =>
		cabinetDefinition({ ...state, ...patch });
	return {
		base: build({}),
		finialEdited: build({ finialRadiusScale: 1.25 }),
		sidePierced: build({ bayPierced: true }),
		bayResized: build({ bayPierced: true, bayScale: [1.2, 1, 1] }),
		reordered: build({ bayPierced: true, bayScale: [1.2, 1, 1], reorder: true }),
		memberRemoved: build({ bayPierced: true, bayScale: [1.2, 1, 1], reorder: true, bayCount: 2 }),
		memberReinserted: build({
			bayPierced: true,
			bayScale: [1.2, 1, 1],
			reorder: true,
			bayCount: 3,
			thirdBayId: REINSERTED_BAY_ID,
		}),
	};
}

export function cabinetRoot(
	id: string,
	definitionId: string,
	revision: string,
	position: readonly [number, number, number],
): SceneAssemblyEntity {
	return {
		kind: 'assembly',
		id,
		name: id,
		position: [position[0], position[1], position[2]],
		rotation: [0, 0, 0],
		definitionId,
		definitionRevision: revision,
	};
}

/**
 * A copy made exactly as `duplicate-object` makes one: every member identity is
 * remapped, so no member id survives and no correspondence is carried over.
 */
export function independentCabinetCopy(
	definition: ObjectDefinition,
	suffix: string,
): ObjectDefinition {
	const ids: string[] = [];
	for (const component of definition.components) ids.push(component.id);
	for (const repeat of definition.repeats ?? []) {
		for (const member of repeat.members) ids.push(member.id);
	}
	const remapped = remapObjectDefinition(definition, {
		components: ids.map((from) => ({ from, to: `${from}-${suffix}` })),
		repeats: (definition.repeats ?? []).map((repeat) => ({
			from: repeat.id,
			to: `${repeat.id}-${suffix}`,
		})),
	});
	if (remapped.kind === 'refused') throw new Error(remapped.message);
	return remapped.definition;
}
