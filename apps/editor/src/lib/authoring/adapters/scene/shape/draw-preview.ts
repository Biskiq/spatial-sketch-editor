/**
 * Presentation for one live drawn-object proposal.
 *
 * The draw session owns the captured pointer and draft; this module turns that
 * state into the segments, label, snap marker and planner entity the Stage
 * draws. Keeping it beside the session leaves the gesture state and the planner
 * call in one place.
 */
import type { Vec3 } from '@portfolio/camera-core/camera';
import type { SceneFormEntity } from '@portfolio/project-model/scene';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import {
	MIN_SHAPE_EDGE_METERS,
	type ShapeKind,
	type ShapeOutlineAnchor,
	type ShapePoint,
} from './outline';

export type DrawPreview = {
	readonly entity: SceneFormEntity | null;
	readonly refused: boolean;
	readonly segments: readonly (readonly [Vec3, Vec3])[];
	readonly label: { readonly world: Vec3; readonly text: string } | null;
	readonly snap: Vec3 | null;
};

type PressPreview = {
	readonly start: ShapePoint;
	readonly dragging: boolean;
};

export function presentDrawPreview(input: {
	readonly context: StageAdapterContext;
	readonly tile: ShapeKind;
	readonly runs: readonly (readonly ShapeOutlineAnchor[])[];
	readonly press: PressPreview | null;
	readonly pointer: ShapePoint | null;
	readonly elevation: number;
	readonly entity: SceneFormEntity | null;
	readonly invalid: boolean;
	readonly refusal: string | null;
}): DrawPreview | null {
	const { context, tile, runs, press, pointer, elevation, entity } = input;
	const worldOf = (point: ShapePoint): Vec3 => [point.u, elevation, point.v];
	const segments: (readonly [Vec3, Vec3])[] = [];
	let label: DrawPreview['label'] = null;
	if (tile === 'free') {
		const drawn = runs.flat();
		for (let index = 1; index < drawn.length; index += 1) {
			segments.push([worldOf(drawn[index - 1]!), worldOf(drawn[index]!)]);
		}
		const last = drawn.at(-1);
		if (last !== undefined && pointer !== null) {
			segments.push([worldOf(last), worldOf(pointer)]);
			const dx = pointer.u - last.u;
			const dz = pointer.v - last.v;
			const length = Math.hypot(dx, dz);
			if (length >= MIN_SHAPE_EDGE_METERS) {
				const degrees = (Math.atan2(-dz, dx) * 180) / Math.PI;
				label = {
					world: worldOf(pointer),
					text: `${length.toFixed(2)} m · ${degrees.toFixed(0)}°`,
				};
			}
		}
	} else if (press?.dragging && pointer !== null) {
		const width = Math.abs(pointer.u - press.start.u);
		const depth = Math.abs(pointer.v - press.start.v);
		label = {
			world: worldOf(pointer),
			text: `${width.toFixed(2)} × ${depth.toFixed(2)} m`,
		};
	}
	if (entity === null && segments.length === 0 && label === null) return null;
	if (
		input.invalid &&
		input.refusal !== null &&
		pointer !== null &&
		(press !== null || runs.length > 0)
	) {
		label = { world: worldOf(pointer), text: input.refusal };
	}
	return {
		entity,
		refused: input.invalid,
		segments,
		label,
		snap:
			pointer === null || context.drafting().snapSuspended || !context.drafting().snap
				? null
				: worldOf(pointer),
	};
}
