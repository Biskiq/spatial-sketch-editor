/**
 * Assignment-local Align: move one surface's sampling of the shared Finish.
 *
 * The operation changes only `SceneSurfaceFinish.alignment` on the one named
 * surface. The Finish instance, its recipe and every other user are untouched.
 * Identity is the field's absence, so a reset is the same operation with an
 * identity alignment and it restores the accepted sampling exactly.
 */
import { surfaceKey } from '@portfolio/layout-core/plan';
import type { SceneSurfaceFinish } from '../../../scene';
import {
	SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS,
	SURFACE_ALIGNMENT_SCALE_MAX,
	SURFACE_ALIGNMENT_SCALE_MIN,
	surfaceAdmitsAlignment,
	surfaceAlignmentIsIdentity,
	normalizeSceneSurfaceAlignment,
} from '../../../scene/surface-alignment';
import { type Result, type FinishPlanContext } from '../context';
import { isPristineInstance } from '../model';
import { readFinishRef } from '../payload';
import { refuse } from '../shared';
import { readSurfaceRef, sortedSurfaceFinishes, surfaceTargetProblem } from '../targets';
import { sameSceneValues } from '../../record-scope';
import { type CameraFreeSceneDocument as SceneDocument } from '../../../units/types';

type ReadAlignment =
	| { readonly kind: 'identity' }
	| {
			readonly kind: 'value';
			readonly scale: number;
			readonly angle: number;
			readonly offsetMeters: [number, number];
	  };

/** Read the authored alignment; identity is expressed by its absence. */
function readAlignment(context: FinishPlanContext, raw: unknown): ReadAlignment | null {
	const { reader } = context;
	if (raw === null) return { kind: 'identity' };
	const record = reader.object(raw, '$.payload.alignment', ['scale', 'angle', 'offsetMeters']);
	if (record === null) return null;
	const scale = reader.number(record.scale, '$.payload.alignment.scale');
	const angle = reader.number(record.angle, '$.payload.alignment.angle');
	const offset = record.offsetMeters;
	if (
		scale === null ||
		angle === null ||
		!Array.isArray(offset) ||
		offset.length !== 2 ||
		offset.some((value) => typeof value !== 'number' || !Number.isFinite(value))
	) {
		if (!Array.isArray(offset) || offset.length !== 2) {
			reader.problem(
				'$.payload.alignment.offsetMeters',
				'surface_alignment_invalid',
				'offsetMeters must be two finite metre values',
			);
		}
		return null;
	}
	if (scale < SURFACE_ALIGNMENT_SCALE_MIN || scale > SURFACE_ALIGNMENT_SCALE_MAX) {
		reader.problem(
			'$.payload.alignment.scale',
			'surface_alignment_out_of_range',
			`scale must be within [${SURFACE_ALIGNMENT_SCALE_MIN}, ${SURFACE_ALIGNMENT_SCALE_MAX}]`,
		);
		return null;
	}
	if (angle < 0 || angle >= Math.PI * 2) {
		reader.problem(
			'$.payload.alignment.angle',
			'surface_alignment_out_of_range',
			'angle must be normalized into [0, 2π)',
		);
		return null;
	}
	const offsetMeters = offset as [number, number];
	if (
		Math.abs(offsetMeters[0]) > SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS ||
		Math.abs(offsetMeters[1]) > SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS
	) {
		reader.problem(
			'$.payload.alignment.offsetMeters',
			'surface_alignment_out_of_range',
			`offsetMeters must stay within ±${SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS} m`,
		);
		return null;
	}
	return { kind: 'value', scale, angle, offsetMeters };
}

export function planSceneSurfaceAlign(context: FinishPlanContext): Result {
	const { request, envelope, before, reader, complete } = context;
	const payload = reader.object(request.intent.payload, '$.payload', [
		'surface',
		'finish',
		'alignment',
	]);
	if (payload === null) return refuse(reader.issues[0]?.message ?? 'Align needs one surface.');
	const surface = readSurfaceRef(reader, payload.surface, '$.payload.surface');
	const finish = readFinishRef(reader, payload.finish, '$.payload.finish');
	if (surface === null || finish === null) {
		return refuse(reader.issues[0]?.message ?? 'Align needs one surface and its Finish.');
	}
	if (finish === 'model-own') return refuse("Model's own cannot be aligned.", 'not-paintable');
	if (!surfaceAdmitsAlignment(surface)) {
		return refuse(
			surface.kind === 'room-lid'
				? 'Align is not admitted on a Space lid.'
				: 'Align is admitted on a Wall side, Room floor or Region top.',
			'not-alignable',
		);
	}
	const alignment = readAlignment(context, payload.alignment);
	if (alignment === null)
		return refuse(reader.issues[0]?.message ?? 'That Align value is invalid.');
	const layoutUnit = envelope.units.layout;
	const target = request.intent.targets[0];
	if (target === undefined) return refuse('Align must address exactly the surface it names.');
	const problem = surfaceTargetProblem(target, surface, layoutUnit);
	if (problem !== null) return problem;
	if (request.intent.targets.length !== 1) {
		return refuse('Align must address exactly the surface it names.');
	}
	const key = surfaceKey(surface);
	const existing = new Map(
		(before.surfaceFinishes ?? []).map((entry) => [surfaceKey(entry.surface), entry]),
	);
	const current = existing.get(key);
	if (current === undefined) {
		return refuse(
			'That surface has no Finish to align. Paint a Finish first.',
			'surface_has_no_finish',
		);
	}
	const currentFinish =
		'materialInstanceId' in current.finish
			? { project: current.finish.materialInstanceId }
			: { curated: current.finish.materialId };
	if (
		('project' in finish && !('project' in currentFinish)) ||
		('curated' in finish && !('curated' in currentFinish)) ||
		('project' in finish &&
			'project' in currentFinish &&
			finish.project !== currentFinish.project) ||
		('curated' in finish && 'curated' in currentFinish && finish.curated !== currentFinish.curated)
	) {
		return refuse('That surface now has another Finish. Reopen it and try again.', 'stale-finish');
	}
	if ('project' in finish) {
		const instance = before.materials.find((material) => material.id === finish.project);
		if (instance === undefined || isPristineInstance(instance)) {
			return refuse('That project Finish no longer exists.', 'unknown-finish');
		}
	}
	const nextAlignment =
		alignment.kind === 'identity'
			? undefined
			: normalizeSceneSurfaceAlignment({
					scale: alignment.scale,
					angle: alignment.angle,
					offsetMeters: alignment.offsetMeters,
				});
	const next: SceneSurfaceFinish =
		nextAlignment === undefined || surfaceAlignmentIsIdentity(nextAlignment)
			? { surface, finish: current.finish }
			: { surface, finish: current.finish, alignment: nextAlignment };
	if (JSON.stringify(next) === JSON.stringify(current)) {
		return refuse('That surface already has those Align values.', 'no-change');
	}
	existing.set(key, next);
	const after: SceneDocument = {
		...before,
		surfaceFinishes: sortedSurfaceFinishes(existing),
	};
	if (sameSceneValues(before, after)) {
		return refuse('That surface already has those Align values.', 'no-change');
	}
	return complete(
		after,
		{
			surfaceFinishes: { changedKeys: [key], addedKeys: [] },
			createdEntityIds: [],
			changedEntityIds: [],
			changedEntityFields: [],
		},
		[key],
		['surfaceFinishes', 'alignment'],
	);
}
