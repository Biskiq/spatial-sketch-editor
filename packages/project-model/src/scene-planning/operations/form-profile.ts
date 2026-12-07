/**
 * `set-form-profile` — revise the outer outline, explicit hole loops and
 * extrusion extent of one native form.
 *
 * The outer keys and each surviving hole's identity and anchor order are
 * preserved. New holes append after existing ones with fresh keys from the
 * form's monotonic allocator; deletion retires an identity forever. The whole
 * candidate is re-evaluated before acceptance, so loop placement, cap
 * conformity and feature separation are checked at the form's accepted scale.
 */
import {
	GeometryCoreError,
	PROFILE_LIMITS,
	validateProfile,
	type ProfileAnchor,
} from '@portfolio/geometry-core';
import { evaluateSceneForm, sceneFormContactMinY } from '../../form';
import type { SceneEntity, SceneFormEntity, SceneFormHole } from '../../scene';
import { finalize } from './finalization';
import { invalid, refusal } from './refusals';
import { restSupport, readObject } from './support';
import type { SceneSupportChoice } from '../support';
import {
	type SceneOperationResult,
	type SceneOperationContext,
	FORM_GENERATOR_SCOPE_FIELD,
	FORM_NEXT_KEY_SCOPE_FIELD,
} from './types';

/** The normalised hole list and advanced allocator for one profile revision. */
export type FormHoleRevision =
	| { readonly holes: SceneFormHole[]; readonly nextKey: number }
	| { readonly message: string };

/**
 * Apply the one identity rule for a profile revision to its hole list.
 *
 * Both the root `set-form-profile` planner and the Studio's component part
 * candidate call this function: existing loops keep their keys, anchor order
 * and relative order; new loops and anchors take fresh keys at or above
 * `nextKey`; every key is unique across the outer outline and all loops; and
 * the returned `nextKey` is above every admitted key. Deletion retires an
 * identity because it is absent from the returned list.
 */
export function planFormHoleRevision(input: {
	readonly existing: readonly SceneFormHole[];
	readonly incoming: readonly SceneFormHole[];
	readonly outlineKeys: ReadonlySet<number>;
	readonly nextKey: number;
}): FormHoleRevision {
	const existingByKey = new Map(input.existing.map((hole) => [hole.key, hole]));
	const used = new Set<number>(input.outlineKeys);
	const holes: SceneFormHole[] = [];
	let nextKey = input.nextKey;
	let lastExistingIndex = -1;
	let sawNew = false;
	for (const hole of input.incoming) {
		if (
			hole === null ||
			typeof hole !== 'object' ||
			!Number.isSafeInteger(hole.key) ||
			hole.key <= 0
		) {
			return { message: 'Every hole loop needs a positive safe integer identity.' };
		}
		if (!Array.isArray(hole.outline) || hole.outline.length < PROFILE_LIMITS.minAnchors) {
			return { message: 'Every hole loop keeps at least three straight anchors.' };
		}
		if (used.has(hole.key)) {
			return { message: 'Hole loop identities and anchor keys must be unique.' };
		}
		used.add(hole.key);
		const existing = existingByKey.get(hole.key);
		if (existing !== undefined) {
			if (sawNew) {
				return { message: 'Existing holes keep their source order before any new loop.' };
			}
			const index = input.existing.findIndex((entry) => entry.key === hole.key);
			if (index <= lastExistingIndex) {
				return { message: 'Existing holes keep their source order.' };
			}
			lastExistingIndex = index;
			if (hole.outline.length !== existing.outline.length) {
				return {
					message:
						'Moved vertices keep their keyed order and count; replacing the contour creates a new loop.',
				};
			}
			for (let anchorIndex = 0; anchorIndex < hole.outline.length; anchorIndex += 1) {
				const anchor = hole.outline[anchorIndex]!;
				const previous = existing.outline[anchorIndex]!;
				if (anchor.key !== previous.key) {
					return { message: 'Moved vertices keep every existing anchor key in ring order.' };
				}
				if (used.has(anchor.key)) {
					return { message: 'Hole loop identities and anchor keys must be unique.' };
				}
				used.add(anchor.key);
			}
			holes.push({
				key: hole.key,
				outline: hole.outline.map((anchor) => ({
					key: anchor.key,
					u: anchor.u,
					v: anchor.v,
					smooth: anchor.smooth,
				})),
			});
		} else {
			sawNew = true;
			if (hole.key < input.nextKey) {
				return { message: 'A new hole loop needs a fresh identity at or above nextKey.' };
			}
			if (hole.outline.some((anchor) => anchor.key < input.nextKey)) {
				return { message: 'New hole anchors need fresh keys at or above nextKey.' };
			}
			for (const anchor of hole.outline) {
				if (used.has(anchor.key)) {
					return { message: 'Hole loop identities and anchor keys must be unique.' };
				}
				used.add(anchor.key);
			}
			holes.push({
				key: hole.key,
				outline: hole.outline.map((anchor) => ({
					key: anchor.key,
					u: anchor.u,
					v: anchor.v,
					smooth: anchor.smooth,
				})),
			});
		}
		nextKey = Math.max(nextKey, hole.key + 1, ...hole.outline.map((anchor) => anchor.key + 1));
	}
	return { holes, nextKey };
}

/**
 * `set-form-profile` — revise the existing outline, holes and extrusion extent.
 *
 * The generator is edited in place: every captured outer anchor keeps the key
 * and ring position the accepted source already gave it, and each hole loop
 * keeps its identity while its vertices move. Explicit additions receive fresh
 * keys from `nextKey`; removals retire their identity and are never reused.
 * The planner validates the whole candidate with the one pierced-profile
 * evaluator at the current per-axis scale, then preserves the resting elevation
 * exactly as `set-form-size` does. Plane, rotation, whole-form scale and the
 * entity identity are untouched.
 */
export function planSetFormProfile(input: {
	readonly context: SceneOperationContext;
	readonly entityId: string;
	readonly outline: readonly {
		readonly key: number;
		readonly u: number;
		readonly v: number;
		readonly smooth: boolean;
	}[];
	readonly holes: readonly {
		readonly key: number;
		readonly outline: readonly {
			readonly key: number;
			readonly u: number;
			readonly v: number;
			readonly smooth: boolean;
		}[];
	}[];
	readonly extent: number;
	readonly choice?: SceneSupportChoice | undefined;
}): SceneOperationResult {
	const target = readObject(input.context.scene, input.entityId);
	if (target.kind !== 'object') return target;
	if (target.entity.kind !== 'form' || target.entity.form.generator.kind !== 'extrude') {
		return refusal(
			'unsupported-transform',
			`Entity "${target.entity.id}" is not an extruded native form.`,
			[target.entity.id],
		);
	}
	const entity = target.entity as SceneFormEntity & {
		form: { generator: Extract<SceneFormEntity['form']['generator'], { kind: 'extrude' }> };
	};
	const existingGenerator = entity.form.generator;
	const existingOutline = existingGenerator.outline;
	if (!Array.isArray(input.outline) || input.outline.length !== existingOutline.length) {
		return invalid(
			`A profile revision keeps the form's ${existingOutline.length} existing anchors; adding or removing anchors is later work.`,
			['outline', 'anchor-count'],
		);
	}
	for (let index = 0; index < input.outline.length; index += 1) {
		const anchor = input.outline[index];
		const existing = existingOutline[index]!;
		if (anchor === null || typeof anchor !== 'object' || anchor.key !== existing.key) {
			return invalid(
				'A profile revision keeps every existing outline key in its existing ring order; keys are never added, removed or reordered.',
				['outline', 'keys'],
			);
		}
	}
	if (!Array.isArray(input.holes)) {
		return invalid('A profile revision carries its complete hole list.', ['holes']);
	}
	if (
		!Number.isFinite(input.extent) ||
		input.extent < PROFILE_LIMITS.minExtentMeters ||
		input.extent > PROFILE_LIMITS.maxExtentMeters
	) {
		return invalid(
			`A form extent must be finite and within [${PROFILE_LIMITS.minExtentMeters}, ${PROFILE_LIMITS.maxExtentMeters}] m.`,
			['extent'],
		);
	}

	const outline: ProfileAnchor[] = input.outline.map((anchor) => ({
		key: anchor.key,
		u: anchor.u,
		v: anchor.v,
		smooth: anchor.smooth,
	}));
	const revision = planFormHoleRevision({
		existing: existingGenerator.holes,
		incoming: input.holes,
		outlineKeys: new Set(outline.map((anchor) => anchor.key)),
		nextKey: entity.form.nextKey,
	});
	if ('message' in revision) return invalid(revision.message, ['holes', 'keys']);
	const holes: SceneFormHole[] = revision.holes.map((hole) => ({
		key: hole.key,
		outline: hole.outline.map((anchor) => ({ ...anchor })),
	}));
	const unchanged = (left: readonly SceneFormHole[], right: readonly SceneFormHole[]): boolean =>
		left.length === right.length &&
		left.every(
			(hole, index) =>
				hole.key === right[index]!.key &&
				hole.outline.length === right[index]!.outline.length &&
				hole.outline.every((anchor, anchorIndex) => {
					const other = right[index]!.outline[anchorIndex]!;
					return (
						anchor.key === other.key &&
						anchor.u === other.u &&
						anchor.v === other.v &&
						anchor.smooth === other.smooth
					);
				}),
		);
	if (
		input.extent === existingGenerator.extent &&
		outline.every((anchor, index) => {
			const existing = existingOutline[index]!;
			return (
				anchor.u === existing.u && anchor.v === existing.v && anchor.smooth === existing.smooth
			);
		}) &&
		unchanged(holes, existingGenerator.holes)
	) {
		return refusal('no_op', `Entity "${entity.id}" already has this outline, holes and extent.`, [
			'outline',
			'holes',
			'extent',
		]);
	}

	const issues = validateProfile(outline);
	if (issues.length > 0) {
		const first = issues[0]!;
		return invalid(`The form outline refuses: ${first.code}.`, [
			first.code,
			...first.anchorKeys.map((key) => String(key)),
		]);
	}
	const form: SceneFormEntity['form'] = {
		generator: {
			kind: 'extrude',
			plane: existingGenerator.plane,
			outline: outline.map((anchor) => ({ ...anchor })),
			holes,
			extent: input.extent,
		},
		scale: entity.form.scale,
		nextKey: revision.nextKey,
	};
	let mesh;
	try {
		// One evaluation owns every promise: loop validation, cap conformity,
		// feature separation at the accepted scale, closedness and volume.
		mesh = evaluateSceneForm(form);
	} catch (error) {
		return invalid(
			error instanceof GeometryCoreError
				? error.message
				: 'The revised form body is outside the admitted limits.',
			['outline', 'holes', 'extent'],
		);
	}

	const plane = existingGenerator.plane;
	const currentContact = sceneFormContactMinY(entity.form);
	if (currentContact === null) {
		return refusal(
			'unsupported-transform',
			`Entity "${entity.id}" has no honest floor contact, so a profile revision cannot own its placement.`,
			[entity.id],
		);
	}
	const nextContact = plane === 'plan' ? 0 : mesh.contactMinY;
	const rest = restSupport(input.context, entity, currentContact, input.choice);
	if (rest.kind !== 'resolved') return rest;

	const next: SceneEntity = {
		...entity,
		position: [
			entity.position[0],
			rest.support.elevation + rest.lift - nextContact,
			entity.position[2],
		],
		form,
	};
	return finalize({
		context: input.context,
		operationKind: 'set-form-profile',
		next,
		fields: ['form', 'position'],
		scope: {
			changedEntityIds: [entity.id],
			changedEntityFields: [FORM_GENERATOR_SCOPE_FIELD, FORM_NEXT_KEY_SCOPE_FIELD, 'position[1]'],
			createdEntityIds: [],
			removedEntityIds: [],
		},
		correspondence: [{ relation: 'preserved', entityId: entity.id }],
		support: rest.support,
	});
}
