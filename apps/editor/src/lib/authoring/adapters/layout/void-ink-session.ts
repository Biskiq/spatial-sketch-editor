/**
 * ML10 — `Cut opening`, in the one Pen.
 *
 * Box only: press one corner and drag to the opposite corner, or click two
 * opposite corners. On release the tool asks `discoverVoidColumn` for the flat
 * carriers under the rectangle and the canonical span, then submits one
 * `planCreateVoid` through the ordinary captured-intent acceptance. The draft is
 * proposal math only; no document is planned per pointer move.
 *
 * The hole itself is drawn by the ordinary Plan symbology; this session adds the
 * live rectangle so the creator sees the area before they release.
 */
import { mintLayoutIdCapture, type LayoutIdCapture } from '@portfolio/layout-core/plan';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { discoverVoidColumn, voidColumnSpanForTargets } from '@portfolio/layout-core/room';
import type {
	StageAdapterContext,
	StageCandidatePreview,
	StageKeyboardIntent,
	StagePointerIntent,
} from '$lib/authoring/stage/stage-adapter-host';
import {
	isStageDrag,
	stageUnitRevision,
	type GestureAcquisition,
} from '$lib/authoring/stage/stage-adapter-host';

import { stageLayout } from '$lib/authoring/stage/stage-adapter-host';
import type { LayoutSessionPorts } from './session-ports';
import { candidatePreviewOf } from './candidate-preview';
import { pointerViewportRay, pointerWorkingPlanePoint } from './stage-pointer';
import { previewCoordinates } from './manipulation-support';
import { voidCreateIntent, voidIdFromCapture } from './void-planners';
import { labelVoidColumn } from './layout-void-card-actions';

/** The smallest opening the tool authors, in meters. */
export const VOID_MIN_SIDE_METERS = 0.05;

/**
 * The carrier and exact plane a first press names.
 *
 * The pick and the working-plane projection must consume the same viewport
 * ray. A 3D pick also returns its world point: the rectangle is drawn on the
 * carrier's own plane, not the session horizon, so opposite corners stay under
 * the pointer when the picked carrier sits at another elevation. Plan is
 * orthographic, so a scene hit there is the roof seen down through the Level,
 * not a carrier choice: Plan keeps the horizon.
 */
export function pickVoidCarrier(input: {
	readonly context: StageAdapterContext;
	readonly css: readonly [number, number];
	readonly fallbackWorldY: number;
	readonly priorWorldY?: number | null;
}): {
	readonly point: LayoutVec2;
	readonly hostRegionId: string | null;
	readonly worldY: number;
} | null {
	const ray = pointerViewportRay(input.context, input.css);
	const plan = input.context.evaluation.renderedReading === 'plan';
	const hit = plan || ray === null ? null : input.context.pickScene(ray);
	const pickedCarrier = hit !== null && hit.layoutKind === 'region' ? hit : null;
	const hostRegionId = pickedCarrier === null ? null : (pickedCarrier.layoutId ?? null);
	// Only a picked carrier names a different drawing plane. A hit on a Wall,
	// stair or other object is not a carrier authority: keep the working horizon
	// rather than projecting the rectangle onto that object's height.
	const worldY =
		input.priorWorldY ??
		(pickedCarrier === null ? input.fallbackWorldY : pickedCarrier.worldPoint[1]);
	const point = pointerWorkingPlanePoint(input.context, input.css, worldY);
	return point === null ? null : { point: [point[0], point[1]], hostRegionId, worldY };
}

export type VoidInkSnapshot = {
	readonly points: readonly LayoutVec2[];
	readonly elevation: number;
	readonly hint: string;
	readonly refusal: string | null;
	/** The proposal awaiting the creator's target choices, before planCreateVoid. */
	readonly proposal: VoidInkProposal | null;
};

export type VoidInkProposal = {
	readonly targets: readonly {
		readonly regionId: string;
		readonly name: string;
		readonly chosen: boolean;
	}[];
	readonly obstructions: readonly {
		readonly kind: string;
		readonly name: string;
		readonly top: number;
		readonly bottom: number;
	}[];
	readonly span: { readonly bottom: number; readonly top: number };
};

type Press = {
	readonly evaluationId: string;
	readonly css: readonly [number, number];
	readonly point: LayoutVec2;
	dragging: boolean;
};

export function createVoidInkSession(
	ports: Pick<LayoutSessionPorts, 'services' | 'levelId' | 'inkTaskOpen'> & {
		readonly publish: () => void;
		readonly select: (sourceKind: 'void', sourceId: string) => void;
	},
) {
	/**
	 * Discovery and identity read the full accepted Layout from the Stage
	 * snapshot, never the binding's working-Level projection: a carrier or Room
	 * on another Level is then a real record with its authored name, and the
	 * created opening is authored on that carrier's Level.
	 */
	const { services, levelId } = ports;
	let points: LayoutVec2[] = [];
	let hoverPoint: LayoutVec2 | null = null;
	let press: Press | null = null;
	let refusal: string | null = null;
	let hostRegionId: string | null = null;
	let capture: LayoutIdCapture | null = null;
	let lease: GestureAcquisition | null = null;
	let committing = false;
	let drawWorldY: number | null = null;
	let pending: {
		readonly levelId: string;
		readonly center: LayoutVec2;
		readonly width: number;
		readonly depth: number;
		readonly ring: readonly LayoutVec2[];
		readonly column: NonNullable<ReturnType<typeof discoverVoidColumn>>;
		readonly chosen: Set<string>;
		/**
		 * The Layout content revision discovery read. The reviewed targets, span
		 * and host elevation are facts of that revision only: Create submits
		 * against it, and a proposal outliving it is dropped, never re-aimed.
		 */
		readonly contentRevision: string;
	} | null = null;

	function publish(): void {
		services.stage.notifySurfaceChange();
		ports.publish();
	}

	function endLease(): void {
		if (lease?.kind === 'granted' && lease.lease.active) lease.lease.release();
		lease = null;
	}

	function clear(): void {
		points = [];
		hoverPoint = null;
		press = null;
		refusal = null;
		hostRegionId = null;
		capture = null;
		drawWorldY = null;
		pending = null;
		endLease();
	}

	function sheetWorldHeight(): number {
		const sheet = services.stage.heightSheet?.();
		if (sheet !== undefined) return sheet.worldHeightMeters();
		return services.stage.snapshot().domain.datumMeters;
	}

	function sheetLocalHeight(): number {
		const sheet = services.stage.heightSheet?.();
		return sheet === undefined ? 0 : sheet.height();
	}

	function boxRing(anchor: LayoutVec2, opposite: LayoutVec2): LayoutVec2[] {
		const [x0, z0] = anchor;
		const [x1, z1] = opposite;
		return [
			[x0, z0],
			[x1, z0],
			[x1, z1],
			[x0, z1],
		];
	}

	function liveRing(): LayoutVec2[] {
		if (press !== null && press.dragging && hoverPoint !== null) {
			return boxRing(press.point, hoverPoint);
		}
		const anchor = points[0];
		return anchor !== undefined && hoverPoint !== null ? boxRing(anchor, hoverPoint) : [];
	}

	function propose(ring: readonly LayoutVec2[]): void {
		if (committing) return;
		const xs = ring.map(([x]) => x);
		const zs = ring.map(([, z]) => z);
		const width = Math.max(...xs) - Math.min(...xs);
		const depth = Math.max(...zs) - Math.min(...zs);
		if (!(width >= VOID_MIN_SIDE_METERS) || !(depth >= VOID_MIN_SIDE_METERS)) {
			refusal = `An opening needs at least ${VOID_MIN_SIDE_METERS.toFixed(2)} m on both sides.`;
			publish();
			return;
		}
		const center: LayoutVec2 = [
			(Math.min(...xs) + Math.max(...xs)) / 2,
			(Math.min(...zs) + Math.max(...zs)) / 2,
		];
		const discoveredFrom = services.stage.snapshot();
		const document = stageLayout(discoveredFrom);
		const discovered = discoverVoidColumn(document, discoveredFrom.domain.geometry, {
			levelId,
			contour: { kind: 'rectangle', center, width, depth, rotation: 0 },
			...(hostRegionId === null ? {} : { hostRegionId }),
			horizonMeters: sheetWorldHeight(),
		});
		const column = discovered === null ? null : labelVoidColumn(document, discovered);
		if (column === null) {
			const picked =
				hostRegionId === null
					? undefined
					: document.regions.find((region) => region.id === hostRegionId);
			refusal =
				picked !== undefined && picked.form.kind !== 'flat'
					? 'Skylights through sloped roofs come later.'
					: picked === undefined
						? 'There is nothing flat to cut here. Aim at a slab, ceiling or drop region.'
						: 'That opening does not meet the carrier you picked.';
			publish();
			return;
		}
		if (column.targets.length === 0) {
			refusal = 'That opening would not cut any carrier.';
			publish();
			return;
		}
		pending = {
			levelId: column.hostLevelId,
			center,
			width,
			depth,
			ring,
			column,
			chosen: new Set(column.targets.map(({ regionId }) => regionId)),
			contentRevision: stageUnitRevision(discoveredFrom, 'layout'),
		};
		points = [
			[center[0] - width / 2, center[1] - depth / 2],
			[center[0] + width / 2, center[1] + depth / 2],
		];
		press = null;
		hoverPoint = null;
		refusal = null;
		publish();
	}

	async function accept(): Promise<void> {
		const proposal = pending;
		if (proposal === null || committing) return;
		const cuts = proposal.column.targets
			.map(({ regionId }) => regionId)
			.filter((regionId) => proposal.chosen.has(regionId));
		if (cuts.length === 0) {
			refusal = 'Choose at least one target before creating the opening.';
			publish();
			return;
		}
		const span = voidColumnSpanForTargets(
			proposal.column,
			cuts,
			proposal.column.hostElevationMeters,
		);
		if (span === null) {
			refusal = 'Those targets no longer meet the opening. Resize it and try again.';
			publish();
			return;
		}
		const snapshot = services.stage.snapshot();
		if (stageUnitRevision(snapshot, 'layout') !== proposal.contentRevision) {
			pending = null;
			points = [];
			refusal = 'The layout changed while this opening was in review. Draw it again.';
			publish();
			return;
		}
		committing = true;
		try {
			const voidCapture = capture ?? mintLayoutIdCapture();
			const voidId = voidIdFromCapture(stageLayout(snapshot), voidCapture);
			const outcome = await services.authoring.accept(
				voidCreateIntent({
					voidId,
					levelId: proposal.levelId,
					center: proposal.center,
					width: proposal.width,
					depth: proposal.depth,
					rotation: 0,
					cuts,
					bottom: span.bottom,
					top: span.top,
					capture: voidCapture,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision: proposal.contentRevision,
				}),
			);
			if (outcome.kind === 'refused') {
				refusal = outcome.message;
				publish();
				return;
			}
			clear();
			// The opening is the thing the creator just made; select it on the fresh
			// source so its Card and handles are reachable without a second click.
			ports.select('void', voidId);
			services.stage.notifySurfaceChange();
			publish();
		} finally {
			committing = false;
		}
	}

	function setTarget(regionId: string, chosen: boolean): void {
		if (pending === null) return;
		if (pending.chosen.has(regionId) === chosen) return;
		if (chosen) pending.chosen.add(regionId);
		else pending.chosen.delete(regionId);
		refusal = null;
		publish();
	}

	function pointer(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		if (!ports.inkTaskOpen()) return false;
		if (intent.phase === 'cancel') {
			// A cancelled press ends the press. A proposal in review is not a
			// press: it ends only through Create, Esc, Backtrack or the tool.
			if (pending !== null) {
				press = null;
				endLease();
			} else clear();
			publish();
			return true;
		}
		if (intent.phase === 'down') {
			if (pending !== null) return true;
			// §6.14: the carrier picked under the pointer hosts the opening. A 3D
			// pick also names the plane the rectangle is drawn on: drawing on the
			// working horizon would skew opposite corners whenever the carrier is
			// at another elevation. Plan has no scene hit and uses the horizon.
			const pick = pickVoidCarrier({
				context: ctx,
				css: intent.css,
				fallbackWorldY: sheetWorldHeight(),
				priorWorldY: points.length === 0 ? null : drawWorldY,
			});
			if (pick === null) return true;
			const point = pick.point;
			const picked = pick.hostRegionId;
			const worldY = pick.worldY;
			const acquisition = services.stage.acquireGesture({
				owner: 'layout-void-draw',
				evaluationId: intent.evaluationId,
				policy: 'cancel-on-reading-change',
			});
			if (acquisition.kind !== 'granted') {
				refusal = `The ${acquisition.owner} gesture owns the pointer; finish or cancel it first.`;
				publish();
				return false;
			}
			lease = acquisition;
			refusal = null;
			if (capture === null) capture = mintLayoutIdCapture();
			if (points.length === 0) {
				hostRegionId = picked;
				drawWorldY = worldY;
				points = [[point[0], point[1]]];
				press = {
					evaluationId: intent.evaluationId,
					css: intent.css,
					point: [point[0], point[1]],
					dragging: false,
				};
				hoverPoint = [point[0], point[1]];
			} else {
				propose(boxRhombus(points[0]!, [point[0], point[1]]));
			}
			publish();
			return true;
		}
		if (intent.phase === 'move') {
			const point = pointerWorkingPlanePoint(ctx, intent.css, drawWorldY ?? sheetWorldHeight());
			if (point !== null) hoverPoint = [point[0], point[1]];
			// A surface publish may refresh the evaluation id between two samples of
			// the same captured press. The gesture lease, not this id, owns the
			// lifetime; a genuine reading change cancels the lease before this runs.
			if (press !== null) {
				press.dragging =
					press.dragging ||
					isStageDrag({ x: press.css[0], y: press.css[1] }, { x: intent.css[0], y: intent.css[1] });
			}
			publish();
			return true;
		}
		const current = press;
		press = null;
		if (current !== null && intent.phase === 'up' && current.dragging && hoverPoint !== null) {
			propose(boxRhombus(current.point, hoverPoint));
		}
		endLease();
		publish();
		return true;
	}

	/** Box corners, kept as the simple ring the range calls a rectangle. */
	function boxRhombus(anchor: LayoutVec2, opposite: LayoutVec2): LayoutVec2[] {
		return boxRing(anchor, opposite);
	}

	function hover(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		if (intent.phase !== 'move') return false;
		if (pending !== null) return true;
		const point = pointerWorkingPlanePoint(ctx, intent.css, drawWorldY ?? sheetWorldHeight());
		if (point === null) return false;
		hoverPoint = [point[0], point[1]];
		publish();
		return true;
	}

	function key(intent: StageKeyboardIntent): boolean {
		if (intent.kind === 'cancel') {
			if (points.length === 0 && hoverPoint === null) return false;
			clear();
			publish();
			return true;
		}
		if (intent.kind === 'backtrack') {
			if (points.length === 0 && pending === null) return false;
			points = [];
			press = null;
			pending = null;
			publish();
			return true;
		}
		return false;
	}

	function snapshot(): VoidInkSnapshot {
		const datum = services.stage.snapshot().domain.datumMeters;
		const span =
			pending === null
				? null
				: (voidColumnSpanForTargets(
						pending.column,
						[...pending.chosen],
						pending.column.hostElevationMeters,
					) ?? pending.column.span);
		return {
			points,
			elevation: drawWorldY === null ? sheetLocalHeight() : drawWorldY - datum,
			hint: 'Press one corner and drag to the opposite corner, or click two opposite corners.',
			refusal,
			proposal:
				pending === null
					? null
					: {
							targets: pending.column.targets.map(({ regionId, name }) => ({
								regionId,
								name,
								chosen: pending!.chosen.has(regionId),
							})),
							obstructions: pending.column.obstructions.map(({ kind, name, top, bottom }) => ({
								kind,
								name,
								top,
								bottom,
							})),
							span: span!,
						},
		};
	}

	function previews(_ctx: StageAdapterContext, y: number): readonly StageCandidatePreview[] {
		const ring = pending?.ring ?? liveRing();
		if (ring.length < 3) return [];
		const { world } = previewCoordinates(y);
		const first = ring[0]!;
		const elevation = drawWorldY ?? y + sheetLocalHeight();
		return [
			candidatePreviewOf({
				id: 'layout-void-ink-candidate',
				role: 'subject',
				geometry: {
					polygons: [ring.map((point) => world(point, elevation))],
					segments: ring.map((point, index) => [
						world(point, elevation),
						world(ring[(index + 1) % ring.length]!, elevation),
					]),
				},
				labels: [{ world: world(first, elevation), text: 'Cut opening' }],
			}),
		];
	}

	return { pointer, hover, key, clear, snapshot, previews, accept, setTarget };
}

export type VoidInkSession = ReturnType<typeof createVoidInkSession>;
