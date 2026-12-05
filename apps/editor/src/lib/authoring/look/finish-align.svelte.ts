/**
 * Align on wall and floor: one geometry-owned chart, one assignment-local affine.
 *
 * Align used to write a Finish's own set mapping, which moved every user of that
 * Finish. It now writes `SceneSurfaceFinish.alignment` on the one surface the
 * Card is open on. The Finish, its recipe and every other user keep their
 * sampling.
 *
 * The chart is never reconstructed here. `metricSurfaceBasis` (layout-core) owns
 * the wall's chainage/height chart and the horizontal world X/−Z chart, including
 * the single-planar-run proof. This module reads that basis, derives the
 * renderer's effective sampling and refuses a target whose geometry or enabled
 * UV-only role cannot share the metric chart.
 */
import { baseRecipeOf, type FinishSource } from '@portfolio/project-model/scene-planning';
import {
	MATERIAL_MAP_ROLES,
	NEUTRAL_RECIPE,
	type Mapping,
	type MetricAlignment,
	type Recipe,
} from '@portfolio/project-model/materials';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import {
	metricSurfaceBasis,
	type MetricSurfaceBasisRefusal,
	type LayoutSurfaceRef,
} from '@portfolio/layout-core/plan';
import { wallSideFaceFrame, type WallFaceFrame } from '$lib/layout/wall-face';
import { wallFace } from '$lib/authoring/layout/wall-face-store';
import type { FinishCardTarget } from './finish-card.svelte';
import { finishCardTargetKey } from './finish-card-contract';
import {
	chartCorners,
	chartToWorld,
	chartOfBasis,
	samplingOf,
	type AlignSampling,
	type AlignSurfaceChart,
	type Vec2,
} from './align-chart';

export function mod(value: number, period: number): number {
	return ((value % period) + period) % period;
}

export type AlignEligibility =
	| { readonly kind: 'ok'; readonly base: AlignSampling }
	| { readonly kind: 'refused'; readonly reason: string };

/**
 * The Finish mapping Align moves. A UV-only mapping (the set mapping or any
 * enabled role's own binding) cannot share a metric chart, so Align refuses
 * rather than partially aligning a Finish without notice.
 */
export function alignEligibility(
	source: FinishSource,
	recipes: ReadonlyMap<string, Recipe>,
): AlignEligibility {
	const base = baseRecipeOf({ id: '', name: '', base: source.base }, recipes) ?? NEUTRAL_RECIPE;
	const mapping = source.overrides?.mapping ?? base.mapping;
	if (mapping.kind === 'uv') {
		return {
			kind: 'refused',
			reason: 'This Finish uses a UV mapping · Align needs a metre mapping',
		};
	}
	for (const role of MATERIAL_MAP_ROLES) {
		const override = source.overrides?.maps?.[role];
		if (override === null) continue;
		const binding = (override ?? base.maps[role]) as { readonly mapping?: Mapping } | undefined;
		if (binding?.mapping?.kind === 'uv') {
			return {
				kind: 'refused',
				reason: `${role[0]!.toUpperCase()}${role.slice(1)} uses a UV mapping · Align needs metre mappings`,
			};
		}
	}
	return { kind: 'ok', base: samplingOf(mapping, [1, 1]) };
}

/** Arrow key → screen direction (px, y down). Null for other keys. */
export function alignArrowDirection(key: string): readonly [number, number] | null {
	switch (key) {
		case 'ArrowLeft':
			return [-1, 0];
		case 'ArrowRight':
			return [1, 0];
		case 'ArrowUp':
			return [0, -1];
		case 'ArrowDown':
			return [0, 1];
		default:
			return null;
	}
}

/** Arrow key on the round handle → ±15° (counter-clockwise as seen for Left/Up). */
export function alignArrowTurn(key: string): number | null {
	if (key === 'ArrowLeft' || key === 'ArrowUp') return 1;
	if (key === 'ArrowRight' || key === 'ArrowDown') return -1;
	return null;
}

export type AlignCorner = readonly [number, number, number];

/** What the Camera port needs to frame the surface inside the chrome-free region. */
export type AlignFit = {
	readonly center: AlignCorner;
	readonly surfaceMeters: readonly [number, number];
};

export type ActiveFinishAlign = {
	readonly target: Extract<FinishCardTarget, { kind: 'surface' }>;
	readonly surface: 'wall' | 'floor';
	readonly place: string;
	readonly widthMeters: number;
	readonly heightMeters: number;
	/** The surface's geometry-owned native UV chart in world space. */
	readonly chart: AlignSurfaceChart;
	/** The chart's four world corners: (uMin,vMin) (uMax,vMin) (uMax,vMax) (uMin,vMax). */
	readonly corners: readonly AlignCorner[];
	/** Unit direction from the surface toward the faced eye (walls: −look; floors: up). */
	readonly toward: AlignCorner;
	/** Walls in front of a faced wall side, cut to the floor while Align is open ([] for floors). */
	readonly occluders: readonly string[];
	/** The accepted assignment-local alignment, absent for identity. */
	readonly alignment: MetricAlignment | null;
	/** The Finish's own metric sampling on this chart, before the local affine. */
	readonly base: AlignSampling;
	readonly invoker: HTMLElement | null;
};

/**
 * Walls that could hide a faced wall side: every other Wall with any part on the
 * eye's side of the faced plane. Wall Align cuts them to the floor for the
 * session (view-only, like Paper during floor Align), whatever the near-wall
 * switch says, so the whole surface stays visible.
 */
export function alignOccluders(
	active: Pick<ActiveFinishAlign, 'surface' | 'target' | 'corners' | 'toward'>,
	walls: readonly {
		readonly wallId: string;
		readonly bounds3: { readonly min: readonly number[]; readonly max: readonly number[] };
	}[],
): string[] {
	if (active.surface !== 'wall' || active.target.surface.kind !== 'wall-side') return [];
	const faced = active.target.surface.wallId;
	const p = active.corners[0];
	if (p === undefined) return [];
	const [tx, ty, tz] = active.toward;
	const ids: string[] = [];
	for (const wall of walls) {
		if (wall.wallId === faced) continue;
		const { min, max } = wall.bounds3;
		let front = false;
		for (let corner = 0; corner < 8 && !front; corner += 1) {
			const x = (corner & 1) === 0 ? min[0]! : max[0]!;
			const y = (corner & 2) === 0 ? min[1]! : max[1]!;
			const z = (corner & 4) === 0 ? min[2]! : max[2]!;
			front = (x - p[0]) * tx + (y - p[1]) * ty + (z - p[2]) * tz > 1e-3;
		}
		if (front) ids.push(wall.wallId);
	}
	return ids.sort();
}

function fitOf(chart: AlignSurfaceChart): AlignFit {
	return {
		center: chartToWorld(chart, [(chart.uMin + chart.uMax) / 2, (chart.vMin + chart.vMax) / 2]),
		surfaceMeters: [
			(chart.uMax - chart.uMin) * chart.uvMeters[0],
			(chart.vMax - chart.vMin) * chart.uvMeters[1],
		],
	};
}

/** The typed refusal copy for a geometry basis this surface cannot supply. */
function basisRefusal(refusal: MetricSurfaceBasisRefusal): string {
	switch (refusal.code) {
		case 'non-planar':
			return 'Align needs one flat run · this face is curved or closed';
		case 'unsupported-face':
			return refusal.message;
		case 'missing-surface':
			return 'That surface is not in the current Layout.';
		case 'not-compiled':
		case 'degenerate':
		default:
			return refusal.message;
	}
}

export function createFinishAlign() {
	let active = $state.raw<ActiveFinishAlign | null>(null);
	let refusal = $state<string | null>(null);
	/** The last framing request, so a resize or a lane change can re-frame without a new standpoint. */
	let framing:
		| { readonly kind: 'wall'; readonly frame: WallFaceFrame; readonly fit: AlignFit }
		| {
				readonly kind: 'floor';
				readonly bounds: { readonly min: AlignCorner; readonly max: AlignCorner };
				readonly fit: AlignFit;
		  }
		| null = null;

	function refuse(message: string): { readonly ok: false; readonly message: string } {
		refusal = message;
		return { ok: false, message };
	}

	function enter(input: {
		readonly target: FinishCardTarget;
		readonly place: string;
		readonly layout: LayoutDocumentWallFirst;
		readonly geometry: CompiledLayoutGeometry;
		readonly alignment?: MetricAlignment | null;
		readonly source: FinishSource;
		readonly recipes: ReadonlyMap<string, Recipe>;
		readonly invoker?: HTMLElement | null;
	}): { readonly ok: true } | { readonly ok: false; readonly message: string } {
		refusal = null;
		const { target, place, geometry, invoker } = input;
		if (target.kind !== 'surface') {
			return { ok: false, message: 'Align works on wall sides and room floors.' };
		}
		const surface: LayoutSurfaceRef = target.surface;
		if (surface.kind === 'region-face') {
			return refuse('Align on a Region top is not available yet · use the shared Finish.');
		}
		if (surface.kind !== 'wall-side' && surface.kind !== 'room-floor') {
			return refuse('Align works on wall sides and room floors.');
		}
		const eligible = alignEligibility(input.source, input.recipes);
		if (eligible.kind === 'refused') return refuse(eligible.reason);
		const basis = metricSurfaceBasis(geometry, surface);
		if (basis.kind === 'refused') return refuse(basisRefusal(basis));
		const chart = chartOfBasis(basis);
		const fit = fitOf(chart);
		const corners = chartCorners(chart).map((uv) => chartToWorld(chart, uv));
		const alignment = input.alignment ?? null;
		if (surface.kind === 'wall-side') {
			const compiled = geometry.walls.find((wall) => wall.wallId === surface.wallId);
			if (compiled === undefined) return refuse('That wall is not compiled yet.');
			const frame = wallSideFaceFrame(compiled, surface.side);
			if (frame === null) return refuse('Could not frame that wall side.');
			const outcome = wallFace.face({ wallId: compiled.wallId, frame, fit });
			if (outcome.kind === 'refused') return refuse('Camera could not face this wall right now.');
			framing = { kind: 'wall', frame, fit };
			const toward: AlignCorner = [-frame.look[0], -frame.look[1], -frame.look[2]];
			active = {
				target,
				surface: 'wall',
				place,
				widthMeters: (chart.uMax - chart.uMin) * chart.uvMeters[0],
				heightMeters: (chart.vMax - chart.vMin) * chart.uvMeters[1],
				chart,
				corners,
				toward,
				occluders: alignOccluders({ surface: 'wall', target, corners, toward }, geometry.walls),
				alignment,
				base: eligible.base,
				invoker: invoker ?? null,
			};
			return { ok: true };
		}
		const room = geometry.rooms.find((candidate) => candidate.roomId === surface.roomId);
		if (room === undefined) return refuse('That floor is not compiled yet.');
		// A horizontal chart's u/v are world x/−z, so its corner extents already
		// are the Plan bounds the Camera fit reads.
		const planBounds = {
			min: [chart.uMin, chart.origin[1], -chart.vMax] as AlignCorner,
			max: [chart.uMax, chart.origin[1] + 0.05, -chart.vMin] as AlignCorner,
		};
		const outcome = wallFace.faceFloor({ roomId: room.roomId, bounds: planBounds, fit });
		if (outcome.kind === 'refused') return refuse('Camera could not frame this floor right now.');
		framing = { kind: 'floor', bounds: planBounds, fit };
		active = {
			target,
			surface: 'floor',
			place,
			widthMeters: (chart.uMax - chart.uMin) * chart.uvMeters[0],
			heightMeters: (chart.vMax - chart.vMin) * chart.uvMeters[1],
			chart,
			corners,
			toward: [0, 1, 0],
			occluders: [],
			alignment,
			base: eligible.base,
			invoker: invoker ?? null,
		};
		return { ok: true };
	}

	/**
	 * Re-frame the active surface for a changed region (resize, Index or Card
	 * toggled). The entry standpoint is untouched, so Put back still returns to
	 * where Align started. A refusal leaves one line in the bar.
	 */
	function reframe(): boolean {
		if (active === null || framing === null) return false;
		const outcome =
			framing.kind === 'wall'
				? wallFace.reframe({ frame: framing.frame, fit: framing.fit })
				: wallFace.reframe({ floor: framing.bounds, fit: framing.fit });
		if (outcome.kind === 'refused') {
			refusal = 'Camera could not re-frame this surface. Put back and try again.';
			return false;
		}
		if (refusal?.startsWith('Camera could not re-frame')) refusal = null;
		return true;
	}

	function putBack(restoreFocus = true): boolean {
		if (active === null) return false;
		const returnTo = active.invoker;
		const outcome = wallFace.putBack();
		if (outcome.kind !== 'restored') {
			refusal = 'Camera could not return to the previous view. Try Put back again.';
			return false;
		}
		active = null;
		framing = null;
		refusal = null;
		if (restoreFocus && returnTo && returnTo.isConnected) {
			queueMicrotask(() => returnTo.focus());
		}
		return true;
	}

	/**
	 * Adopt one accepted Align commit into the open session. The entry object is a
	 * snapshot; without this the overlay would keep rendering the pre-commit
	 * alignment after its own keyup/pointerup commit.
	 */
	function acceptAlignment(target: FinishCardTarget, alignment: MetricAlignment | null): boolean {
		if (active === null || finishCardTargetKey(active.target) !== finishCardTargetKey(target))
			return false;
		active = { ...active, alignment };
		return true;
	}

	function clear(): void {
		active = null;
		framing = null;
		refusal = null;
	}

	return {
		get active() {
			return active;
		},
		acceptAlignment,
		get refusal() {
			return refusal;
		},
		enter,
		reframe,
		putBack,
		clear,
	};
}

export type FinishAlign = ReturnType<typeof createFinishAlign>;
export type { Vec2 };
