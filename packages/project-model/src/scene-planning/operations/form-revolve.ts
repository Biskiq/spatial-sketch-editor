/**
 * `set-form-revolve` — revise the keyed meridian, turning axis, seam and
 * optional scale of one revolved native form.
 *
 * Surviving meridian anchors keep their authored keys; new anchors take keys at
 * or above `nextKey`, and deletion retires a key forever. The whole candidate is
 * evaluated through `revolveProfile` before acceptance so negative radius,
 * multiple axis runs, self-intersection and triangle limits refuse before Apply.
 */
import { GeometryCoreError, PROFILE_LIMITS, type ProfileAnchor } from '@portfolio/geometry-core';
import { evaluateSceneForm, sceneFormContactMinY } from '../../form';
import type { SceneEntity, SceneFormAnchor, SceneRevolveAxis } from '../../scene';
import { finalize } from './finalization';
import { invalid, refusal } from './refusals';
import { readObject, restSupport } from './support';
import type { SceneSupportChoice } from '../support';
import {
	FORM_GENERATOR_SCOPE_FIELD,
	FORM_NEXT_KEY_SCOPE_FIELD,
	FORM_SCALE_SCOPE_FIELD,
	type SceneOperationContext,
	type SceneOperationResult,
} from './types';

function sameMeridian(a: readonly SceneFormAnchor[], b: readonly SceneFormAnchor[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const left = a[i]!;
		const right = b[i]!;
		if (
			left.key !== right.key ||
			left.u !== right.u ||
			left.v !== right.v ||
			left.smooth !== right.smooth
		) {
			return false;
		}
	}
	return true;
}

/** Normalised meridian outline and monotonic allocator for one revolve revision. */
export type RevolveMeridianRevision =
	| { readonly outline: SceneFormAnchor[]; readonly nextKey: number }
	| { readonly message: string };

/**
 * Enforce meridian anchor identity preservation and key retirement:
 * - surviving anchors keep their authored keys and relative ring order
 * - new anchors take keys at or above `existingNextKey` (retired keys are never reused)
 * - `nextKey` advances above every admitted key
 */
export function planRevolveMeridianRevision(input: {
	readonly existing: readonly SceneFormAnchor[];
	readonly incoming: readonly ProfileAnchor[];
	readonly nextKey: number;
}): RevolveMeridianRevision {
	if (
		input.incoming.length < PROFILE_LIMITS.minAnchors ||
		input.incoming.length > PROFILE_LIMITS.maxAnchors
	) {
		return {
			message: `A revolve meridian needs ${PROFILE_LIMITS.minAnchors}–${PROFILE_LIMITS.maxAnchors} anchors.`,
		};
	}
	const existingIndexByKey = new Map(input.existing.map((anchor, index) => [anchor.key, index]));
	const usedKeys = new Set<number>();
	let lastExistingIndex = -1;
	let maxKey = 0;
	const outline: SceneFormAnchor[] = [];
	for (const anchor of input.incoming) {
		if (!Number.isSafeInteger(anchor.key) || anchor.key <= 0) {
			return { message: 'Every meridian anchor needs a positive safe integer key.' };
		}
		if (!Number.isFinite(anchor.u) || !Number.isFinite(anchor.v)) {
			return { message: 'Every meridian anchor needs finite u and v coordinates.' };
		}
		if (usedKeys.has(anchor.key)) {
			return { message: `Duplicate meridian anchor key ${anchor.key}.` };
		}
		usedKeys.add(anchor.key);
		const existingIndex = existingIndexByKey.get(anchor.key);
		if (existingIndex !== undefined) {
			if (existingIndex <= lastExistingIndex) {
				return { message: 'Surviving meridian anchors must keep their source ring order.' };
			}
			lastExistingIndex = existingIndex;
		} else if (anchor.key < input.nextKey) {
			return {
				message: `New meridian anchor key ${anchor.key} must be at least nextKey (${input.nextKey}); retired keys cannot be reused.`,
			};
		}
		if (anchor.key > maxKey) maxKey = anchor.key;
		outline.push({
			key: anchor.key,
			u: anchor.u,
			v: anchor.v,
			smooth: anchor.smooth,
		});
	}
	return { outline, nextKey: Math.max(input.nextKey, maxKey + 1) };
}

/** `set-form-revolve` — revise the meridian, axis, seam and optional scale. */
export function planSetFormRevolve(input: {
	readonly context: SceneOperationContext;
	readonly entityId: string;
	readonly axis: SceneRevolveAxis;
	readonly seam: number;
	readonly outline: readonly ProfileAnchor[];
	readonly scale?: readonly [number, number, number];
	readonly choice?: SceneSupportChoice | undefined;
}): SceneOperationResult {
	const target = readObject(input.context.scene, input.entityId);
	if (target.kind !== 'object') return target;
	const entity = target.entity;
	if (entity.kind !== 'form' || entity.form.generator.kind !== 'revolve') {
		return refusal(
			'unsupported-transform',
			`Entity "${entity.id}" is not a revolved native form.`,
			[entity.id],
		);
	}
	if (input.axis !== 'x' && input.axis !== 'y' && input.axis !== 'z') {
		return invalid(`Unsupported revolve axis "${String(input.axis)}".`, ['axis']);
	}
	if (!Number.isFinite(input.seam) || input.seam < -Math.PI * 2 || input.seam > Math.PI * 2) {
		return invalid('Revolve seam must be a finite angle within [-2π, 2π].', ['seam']);
	}

	const meridianRevision = planRevolveMeridianRevision({
		existing: entity.form.generator.outline,
		incoming: input.outline,
		nextKey: entity.form.nextKey,
	});
	if ('message' in meridianRevision) {
		return invalid(meridianRevision.message, ['outline']);
	}
	const { outline, nextKey } = meridianRevision;

	const nextScale: [number, number, number] = input.scale
		? [input.scale[0], input.scale[1], input.scale[2]]
		: [...entity.form.scale];
	for (const factor of nextScale) {
		if (
			!Number.isFinite(factor) ||
			factor < PROFILE_LIMITS.minScale ||
			factor > PROFILE_LIMITS.maxScale
		) {
			return invalid(
				`A form scale factor must be within [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}].`,
				['scale'],
			);
		}
	}

	const unchangedScale =
		nextScale[0] === entity.form.scale[0] &&
		nextScale[1] === entity.form.scale[1] &&
		nextScale[2] === entity.form.scale[2];
	if (
		input.axis === entity.form.generator.axis &&
		input.seam === entity.form.generator.seam &&
		unchangedScale &&
		sameMeridian(outline, entity.form.generator.outline)
	) {
		return refusal('no_op', 'Revolve meridian and axis already match.', [entity.id]);
	}

	const candidateForm = {
		generator: {
			kind: 'revolve' as const,
			axis: input.axis,
			seam: input.seam,
			outline,
		},
		scale: nextScale,
		nextKey,
	};

	let mesh;
	try {
		mesh = evaluateSceneForm(candidateForm);
	} catch (error) {
		if (error instanceof GeometryCoreError && error.issues.length > 0) {
			const first = error.issues[0]!;
			return invalid(`The revolved meridian refuses: ${first.code}.`, [
				first.code,
				...first.anchorKeys.map((key) => String(key)),
			]);
		}
		return invalid(
			error instanceof GeometryCoreError
				? error.message
				: 'The revolved body is outside the admitted limits.',
			['outline'],
		);
	}

	const currentContact = sceneFormContactMinY(entity.form);
	if (currentContact === null) {
		return refusal(
			'unsupported-transform',
			`Entity "${entity.id}" has no verified floor contact for this operation.`,
			[entity.id],
		);
	}
	const rest = restSupport(input.context, entity, currentContact, input.choice);
	if (rest.kind !== 'resolved') return rest;

	const next: SceneEntity = {
		...entity,
		position: [
			entity.position[0],
			rest.support.elevation + rest.lift - mesh.contactMinY,
			entity.position[2],
		],
		form: candidateForm,
	};
	return finalize({
		context: input.context,
		operationKind: 'set-form-revolve',
		next,
		fields: ['form', 'position'],
		scope: {
			changedEntityIds: [entity.id],
			changedEntityFields: [
				FORM_GENERATOR_SCOPE_FIELD,
				...(nextKey !== entity.form.nextKey ? [FORM_NEXT_KEY_SCOPE_FIELD] : []),
				...(!unchangedScale ? [FORM_SCALE_SCOPE_FIELD] : []),
				'position[1]',
			],
			createdEntityIds: [],
			removedEntityIds: [],
		},
		correspondence: [{ relation: 'preserved', entityId: entity.id }],
		support: rest.support,
	});
}
