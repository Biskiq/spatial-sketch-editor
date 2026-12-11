/**
 * C1 · S1 correspondence bridge to construction-aware 3D material frames.
 *
 * Consumes S1 `SurfaceAnswer` (`trace-correspondence.ts`) without guessing or
 * reconstructing orientation from positions. Reports explicit orientation
 * status (`defined`, `ambiguous-roll`, `undefined-orientation`) and evaluates
 * the surface tangent at the hit.
 */
import {
	evaluateSolidWoodTangent,
	resolveMaterialFrame,
	type ConstructionFrameHints,
	type MaterialFrameBinding,
	type ResolvedMaterialFrame,
	type SolidWoodRecipe,
	type SolidWoodTangentEval,
} from '@portfolio/project-model/materials';
import type { SurfaceAnswer } from './trace-correspondence';

export type Vec3 = readonly [number, number, number];

function normalizeOrUndefined(v: Vec3 | undefined): Vec3 | undefined {
	if (v === undefined) return undefined;
	const len = Math.hypot(v[0], v[1], v[2]);
	if (!Number.isFinite(len) || len <= 1e-8) return undefined;
	return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Convert an S1 `SurfaceAnswer` into pure `ConstructionFrameHints`.
 * Revision-local or refused answers advertise no defined construction axes.
 */
export function constructionFrameHintsFromSurfaceAnswer(
	answer: SurfaceAnswer,
): ConstructionFrameHints {
	if (answer.kind === 'refused') return { defined: [] };

	const defined = new Set<string>(answer.hints?.defined ?? []);
	let extrusionAxis: Vec3 | undefined;
	let referenceAxis: Vec3 | undefined;
	let segmentAxis: Vec3 | undefined;
	let chainageAxis: Vec3 | undefined;
	let heightAxis: Vec3 | undefined;

	if (answer.owner === 'form') {
		extrusionAxis = normalizeOrUndefined(answer.hints.extrusionAxis);
		if (defined.has('profile-plane')) {
			referenceAxis = normalizeOrUndefined(answer.dPda);
		}
		if (defined.has('segment')) {
			segmentAxis = normalizeOrUndefined(answer.dPda);
		}
	} else if (answer.owner === 'layout') {
		if (answer.kind === 'persistent') {
			if (answer.chartKind === 'wall-development') {
				defined.add('chainage');
				defined.add('height');
				chainageAxis = normalizeOrUndefined(answer.dPda);
				heightAxis = normalizeOrUndefined(answer.dPdb);
			} else {
				// Region horizontal X / -Z faces carry a defined plane reference.
				defined.add('profile-plane');
				referenceAxis = normalizeOrUndefined(answer.dPda);
			}
		} else {
			// Revision-local reveals/edges advertise no persistent construction orientation.
			defined.clear();
		}
	} else if (answer.owner === 'import') {
		// Imported meshes have no semantic construction axes unless authored via rigid-local.
		defined.clear();
	}

	return {
		defined: [...defined],
		...(extrusionAxis === undefined ? {} : { extrusionAxis }),
		...(referenceAxis === undefined ? {} : { referenceAxis }),
		...(segmentAxis === undefined ? {} : { segmentAxis }),
		...(chainageAxis === undefined ? {} : { chainageAxis }),
		...(heightAxis === undefined ? {} : { heightAxis }),
	};
}

export type SurfaceMaterialFrameResolution = {
	readonly hints: ConstructionFrameHints;
	readonly frame: ResolvedMaterialFrame;
	readonly tangent: SolidWoodTangentEval | null;
};

/**
 * Resolve the material frame and surface tangent at an S1 `SurfaceAnswer`.
 */
export function resolveSurfaceMaterialFrame(
	answer: SurfaceAnswer,
	recipe: SolidWoodRecipe,
	binding: MaterialFrameBinding | undefined,
	transformParity: 1 | -1 = 1,
): SurfaceMaterialFrameResolution {
	const hints = constructionFrameHintsFromSurfaceAnswer(answer);
	const frame = resolveMaterialFrame(recipe.stockFrame, binding, hints);
	if (answer.kind === 'refused') {
		return { hints, frame, tangent: null };
	}
	const m = frame.invBasis;
	const rel: Vec3 = [
		answer.position[0] - frame.originMeters[0],
		answer.position[1] - frame.originMeters[1],
		answer.position[2] - frame.originMeters[2],
	];
	const stockCoord: Vec3 = [
		m[0] * rel[0] + m[3] * rel[1] + m[6] * rel[2],
		m[1] * rel[0] + m[4] * rel[1] + m[7] * rel[2],
		m[2] * rel[0] + m[5] * rel[1] + m[8] * rel[2],
	];
	const tangent = evaluateSolidWoodTangent(
		recipe.tangentField.mode,
		recipe.tangentField.anisotropyStrength,
		frame.fibreUnit,
		stockCoord,
		answer.normal,
		(answer.chartParity * transformParity) as 1 | -1,
		frame.radial,
		frame.tangential,
	);
	return { hints, frame, tangent };
}
