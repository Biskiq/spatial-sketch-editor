/**
 * C1 · turned-body construction evidence for the solid-wood material frame.
 *
 * The S2 revolve chart is the authority for a turned body's construction
 * directions. This module scans a turned mesh once and derives the live
 * `SolidWoodRenderContext` the material plan reads. It is split from
 * `material-frame.ts` so each module stays inside the locality budget: the
 * extrude and Layout readers do not need the turned reader, and the turned
 * reader does not need them.
 */
import { revolveTriangleChart, revolveTurningAxis, type FormMesh } from '@portfolio/geometry-core';
import { countWork } from '@portfolio/layout-core/kernel';
import type { MaterialFrameBinding } from '@portfolio/project-model/materials';
import type { SolidWoodRenderContext } from '$lib/render/materials/solid-wood-plan';

type Vec3 = readonly [number, number, number];

/** One whole-body scan of a turned surface: is its turning axis qualified? */
export type RevolveScan =
	| {
			readonly kind: 'turned';
			readonly turningAxis: Vec3;
			/** Keyed meridian segments present on the body, in authored order. */
			readonly meridianSegments: readonly number[];
			readonly poleTriangles: number;
	  }
	| { readonly kind: 'refused'; readonly reason: string };

const revolveScanCache = new WeakMap<FormMesh, RevolveScan>();

/**
 * Scan a turned body once. The S2 chart is the authority: a triangle that the
 * chart refuses with a real defect refuses the whole body, while a pole is a
 * legitimate degeneracy that removes only the azimuthal direction. The turning
 * axis is unique on any full-turn body, so it is a whole-body construction
 * direction; a meridian tangent is not, because it rotates with θ.
 */
export function scanRevolveMesh(mesh: FormMesh): RevolveScan {
	const cached = revolveScanCache.get(mesh);
	if (cached !== undefined) return cached;
	const revolve = mesh.revolve;
	if (revolve === undefined) {
		const refused: RevolveScan = {
			kind: 'refused',
			reason: 'turned mesh carries no meridian provenance',
		};
		revolveScanCache.set(mesh, refused);
		return refused;
	}
	countWork('material:solid-wood-revolve-scan');
	const segments = new Set<number>();
	let poleTriangles = 0;
	const triangles = Math.floor(mesh.indices.length / 3);
	for (let triangle = 0; triangle < triangles; triangle += 1) {
		const chart = revolveTriangleChart(mesh, triangle);
		if ('kind' in chart) {
			const refused: RevolveScan = { kind: 'refused', reason: chart.code };
			revolveScanCache.set(mesh, refused);
			return refused;
		}
		segments.add(chart.role.segmentKey);
		if (chart.atPole.some(Boolean)) poleTriangles += 1;
	}
	const scan: RevolveScan = {
		kind: 'turned',
		turningAxis: revolveTurningAxis(revolve.axis),
		meridianSegments: [...segments].sort((a, b) => a - b),
		poleTriangles,
	};
	revolveScanCache.set(mesh, scan);
	return scan;
}

/**
 * Derive a live `SolidWoodRenderContext` for a turned body from its S2 chart.
 *
 * The lathe axis is a genuine whole-body construction direction, so a `turning`
 * binding follows the stock the part was turned from. A meridian tangent is not
 * offered as a fixed axis: it rotates with the angle. At a pole the chart
 * advertises no azimuth, so a fixed roll needs an explicit `rollRadians`; that
 * is `ambiguous-roll`, never a fabricated reference. A body whose provenance the
 * chart refuses carries a refusal, so the procedural plan is not built on a
 * guess.
 */
export function revolveContextFromFormMesh(input: {
	readonly entityId: string;
	readonly materialFrame?: MaterialFrameBinding;
	readonly mesh: FormMesh;
	readonly originMeters?: Vec3;
}): SolidWoodRenderContext {
	const base: SolidWoodRenderContext = {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		metricScale: [1, 1, 1],
		memberKey: input.entityId,
		transformParity: 1,
	};
	const scan = scanRevolveMesh(input.mesh);
	if (scan.kind === 'refused') {
		return {
			...base,
			hints: { defined: [] },
			refusal: {
				code: 'unsupported-representation',
				path: '$.form.generator',
				action: `This turned body has no usable surface chart (${scan.reason}).`,
			},
		};
	}
	return {
		...base,
		hints: {
			defined: ['turning'],
			turningAxis: scan.turningAxis,
			originMeters: input.originMeters ?? [0, 0, 0],
		},
	};
}
