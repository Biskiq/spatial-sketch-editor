/**
 * C1 · S1 correspondence bridge to construction-aware 3D material frames.
 *
 * Consumes S1 `SurfaceAnswer` (`trace-correspondence.ts`) without guessing or
 * reconstructing orientation from positions. Reports explicit orientation
 * status (`defined`, `ambiguous-roll`, `undefined-orientation`) and evaluates
 * the surface tangent at the hit.
 */
import type { FormChartFrame, FormMesh } from '@portfolio/geometry-core';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey } from '@portfolio/layout-core/plan';
import type { SceneSurfaceRef } from '@portfolio/project-model/scene';
import {
	evaluateSolidWoodTangent,
	resolveMaterialFrame,
	type ConstructionFrameHints,
	type MaterialFrameBinding,
	type ResolvedMaterialFrame,
	type SolidWoodBevelShape,
	type SolidWoodRecipe,
	type SolidWoodTangentEval,
} from '@portfolio/project-model/materials';
import type { SolidWoodRenderContext } from '$lib/render/materials/solid-wood-plan';
import {
	layoutWallChart,
	type LayoutChartRefusal,
	type LayoutWallChart,
} from './layout-correspondence';
import { layoutWallAnswer } from './layout-surface-answers';
import type { SurfaceAnswer } from './trace-correspondence';
import { formSurfaceAnswer } from './trace-participants';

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

const wallChartCache = new WeakMap<
	CompiledLayoutGeometry,
	Map<string, LayoutWallChart | LayoutChartRefusal>
>();

function cachedWallChart(
	geometry: CompiledLayoutGeometry,
	wallId: string,
): LayoutWallChart | LayoutChartRefusal {
	let byWall = wallChartCache.get(geometry);
	if (byWall === undefined) {
		byWall = new Map();
		wallChartCache.set(geometry, byWall);
	}
	let entry = byWall.get(wallId);
	if (entry === undefined) {
		entry = layoutWallChart(geometry, wallId);
		byWall.set(wallId, entry);
	}
	return entry;
}

/**
 * Derive a live `SolidWoodRenderContext` for a native Form directly from S1's
 * evaluated `formSurfaceAnswer` correspondence and evaluated mesh bounds.
 */
export function solidWoodContextFromFormMesh(input: {
	readonly entityId: string;
	readonly materialFrame?: MaterialFrameBinding;
	readonly mesh: FormMesh;
	readonly frame: FormChartFrame;
	readonly scale?: number;
}): SolidWoodRenderContext {
	const s = input.scale ?? 1;
	const evalPoint = formSurfaceAnswer(input.mesh, input.frame);
	const triCount = Math.floor(input.mesh.indices.length / 3);
	const center: readonly [number, number, number] = [1 / 3, 1 / 3, 1 / 3];

	const defined = new Set<string>();
	let extrusionAxis: Vec3 | undefined;
	let referenceAxis: Vec3 | undefined;
	let segmentAxis: Vec3 | undefined;
	let refused = false;
	for (let tri = 0; tri < triCount; tri += 1) {
		const ans = evalPoint(tri, center, 0);
		if (ans.kind === 'refused') {
			if (ans.code === 'revolved') {
				refused = true;
				break;
			}
			continue;
		}
		const h = constructionFrameHintsFromSurfaceAnswer(ans);
		for (const d of h.defined) defined.add(d);
		if (extrusionAxis === undefined && h.extrusionAxis !== undefined) {
			extrusionAxis = h.extrusionAxis;
		}
		if (ans.chartKind === 'profile-plane' && referenceAxis === undefined && h.referenceAxis !== undefined) {
			referenceAxis = h.referenceAxis;
		}
		if (ans.chartKind === 'segment-height' && segmentAxis === undefined && h.segmentAxis !== undefined) {
			segmentAxis = h.segmentAxis;
		}
		if (extrusionAxis !== undefined && referenceAxis !== undefined && segmentAxis !== undefined) {
			break;
		}
	}

	const hints: ConstructionFrameHints = refused
		? { defined: [] }
		: {
				defined: [...defined],
				...(extrusionAxis === undefined ? {} : { extrusionAxis }),
				...(referenceAxis === undefined ? {} : { referenceAxis }),
				...(segmentAxis === undefined ? {} : { segmentAxis }),
			};

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;
	const pos = input.mesh.positions;
	for (let i = 0; i < pos.length; i += 3) {
		const px = pos[i]!;
		const py = pos[i + 1]!;
		const pz = pos[i + 2]!;
		if (px < minX) minX = px;
		if (px > maxX) maxX = px;
		if (py < minY) minY = py;
		if (py > maxY) maxY = py;
		if (pz < minZ) minZ = pz;
		if (pz > maxZ) maxZ = pz;
	}
	const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX);
	const bevelShape: SolidWoodBevelShape | undefined =
		hasBounds && !refused
			? {
					kind: 'extrude',
					boundsMin: [minX * s, minY * s, minZ * s],
					boundsMax: [maxX * s, maxY * s, maxZ * s],
				}
			: undefined;

	const parityDet = input.frame.scale[0] * input.frame.scale[1] * input.frame.scale[2] * s;
	return {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		hints,
		metricScale: [s, s, s],
		memberKey: input.entityId,
		transformParity: parityDet < 0 ? -1 : 1,
		...(bevelShape === undefined ? {} : { bevelShape }),
	};
}

export function formSolidWoodContext(
	entity: {
		readonly id: string;
		readonly scale?: number;
		readonly materialFrame?: MaterialFrameBinding;
		readonly form: {
			readonly scale: readonly [number, number, number];
			readonly generator: {
				readonly kind: string;
				readonly plane?: 'plan' | 'elevation';
				readonly extent?: number;
			};
		};
	},
	evaluated: { readonly mesh: FormMesh; readonly plane: 'plan' | 'elevation' },
): SolidWoodRenderContext {
	return solidWoodContextFromFormMesh({
		entityId: entity.id,
		materialFrame: entity.materialFrame,
		mesh: evaluated.mesh,
		frame: {
			plane: evaluated.plane,
			extent: entity.form.generator.extent ?? 1,
			scale: entity.form.scale,
		},
		scale: entity.scale,
	});
}

/**
 * Derive a live `SolidWoodRenderContext` for a Layout surface from S1's evaluated
 * Wall / Region correspondence (`layoutWallAnswer` / horizontal X/-Z frame).
 */
export function solidWoodContextFromLayoutSurface(input: {
	readonly geometry?: CompiledLayoutGeometry | null;
	readonly surface: SceneSurfaceRef;
	readonly materialFrame?: MaterialFrameBinding;
}): SolidWoodRenderContext {
	const memberKey = surfaceKey(input.surface);
	const base = {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		metricScale: [1, 1, 1] as const,
		memberKey,
	};

	if (input.surface.kind === 'wall-side') {
		const geometry = input.geometry;
		if (!geometry) {
			return { ...base, hints: { defined: [] } };
		}
		const chart = cachedWallChart(geometry, input.surface.wallId);
		if ('kind' in chart) {
			return { ...base, hints: { defined: [] } };
		}
		const targetRoleKey = surfaceKey({
			kind: 'wall-side',
			wallId: input.surface.wallId,
			side: input.surface.side,
		});
		const bary: readonly [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
		let firstChainage: Vec3 | undefined;
		let firstHeight: Vec3 | undefined;
		let firstNormal: Vec3 | undefined;
		let curved = false;
		let minS = Infinity;
		let maxS = -Infinity;
		let minH = Infinity;
		let maxH = -Infinity;

		for (let tri = 0; tri < chart.triangles.length; tri += 1) {
			const role = chart.triangles[tri]!;
			if (role.kind !== 'persistent' || role.roleKey !== targetRoleKey) continue;
			const ans = layoutWallAnswer(chart, tri, bary);
			if (ans.kind !== 'persistent') continue;
			const cDir = normalizeOrUndefined(ans.dPda);
			const hDir = normalizeOrUndefined(ans.dPdb);
			if (cDir !== undefined && hDir !== undefined) {
				if (firstChainage === undefined) {
					firstChainage = cDir;
					firstHeight = hDir;
					firstNormal = normalizeOrUndefined(ans.normal);
				} else {
					const dot =
						firstChainage[0] * cDir[0] +
						firstChainage[1] * cDir[1] +
						firstChainage[2] * cDir[2];
					if (dot < 0.999) curved = true;
				}
			}
			const s = ans.intrinsic[0];
			const h = ans.intrinsic[1];
			if (s < minS) minS = s;
			if (s > maxS) maxS = s;
			if (h < minH) minH = h;
			if (h > maxH) maxH = h;
		}

		if (firstChainage === undefined || firstHeight === undefined) {
			return { ...base, hints: { defined: [] } };
		}

		const domain = chart.domains.find((d) => d.roleKey === targetRoleKey);
		if (domain !== undefined) {
			for (const tri of domain.chart) {
				for (const [s, h] of tri) {
					if (s < minS) minS = s;
					if (s > maxS) maxS = s;
					if (h < minH) minH = h;
					if (h > maxH) maxH = h;
				}
			}
		}

		const lengthMeters = Number.isFinite(maxS - minS) ? Math.max(0, maxS - minS) : 0;
		const heightMeters = Number.isFinite(maxH - minH) ? Math.max(0, maxH - minH) : 0;
		const bevelShape: SolidWoodBevelShape | undefined =
			heightMeters > 0 ? { kind: 'wall', lengthMeters, heightMeters } : undefined;

		const wantsChainageOrHeight =
			input.materialFrame?.mode === 'construction-axis' &&
			(input.materialFrame.axis === 'chainage' || input.materialFrame.axis === 'height');
		if (curved && wantsChainageOrHeight) {
			const n = firstNormal ?? [0, 0, 1];
			const crossX = n[1] * firstHeight[2] - n[2] * firstHeight[1];
			const crossY = n[2] * firstHeight[0] - n[0] * firstHeight[2];
			const crossZ = n[0] * firstHeight[1] - n[1] * firstHeight[0];
			const signDot =
				crossX * firstChainage[0] + crossY * firstChainage[1] + crossZ * firstChainage[2];
			const chainageSign: 1 | -1 = signDot >= 0 ? 1 : -1;
			return {
				...base,
				coordinateMode: 'wall-development',
				chainageSign,
				hints: {
					defined: ['chainage', 'height'],
					chainageAxis: [1, 0, 0],
					heightAxis: [0, 1, 0],
				},
				...(bevelShape === undefined ? {} : { bevelShape }),
			};
		}

		return {
			...base,
			coordinateMode: 'euclidean',
			hints: {
				defined: ['chainage', 'height'],
				chainageAxis: firstChainage,
				heightAxis: firstHeight,
			},
			...(bevelShape === undefined ? {} : { bevelShape }),
		};
	}

	// Horizontal Room / Region faces have a defined X/-Z profile plane only (no grain construction axis).
	return {
		...base,
		hints: input.geometry
			? { defined: ['profile-plane'], referenceAxis: [1, 0, 0] }
			: { defined: [] },
	};
}
