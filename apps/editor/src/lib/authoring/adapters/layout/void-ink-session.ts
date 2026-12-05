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
import { discoverVoidColumn } from '@portfolio/layout-core/room';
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

import type { LayoutSessionPorts } from './session-ports';
import { candidatePreviewOf } from './candidate-preview';
import { pointerWorkingPlanePoint } from './stage-pointer';
import { previewCoordinates } from './manipulation-support';
import { voidCreateIntent, voidIdFromCapture } from './void-planners';

/** The smallest opening the tool authors, in meters. */
export const VOID_MIN_SIDE_METERS = 0.05;

export type VoidInkSnapshot = {
	readonly points: readonly LayoutVec2[];
	readonly elevation: number;
	readonly hint: string;
	readonly refusal: string | null;
};

type Press = {
	readonly evaluationId: string;
	readonly css: readonly [number, number];
	readonly point: LayoutVec2;
	dragging: boolean;
};

export function createVoidInkSession(
	ports: Pick<LayoutSessionPorts, 'services' | 'document' | 'levelId' | 'inkTaskOpen'> & {
		readonly publish: () => void;
		readonly select: (sourceKind: 'void', sourceId: string) => void;
	},
) {
	const { services, document, levelId } = ports;
	let points: LayoutVec2[] = [];
	let hoverPoint: LayoutVec2 | null = null;
	let press: Press | null = null;
	let refusal: string | null = null;
	let hostRegionId: string | null = null;
	let capture: LayoutIdCapture | null = null;
	let lease: GestureAcquisition | null = null;
	let committing = false;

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

	async function commit(ring: readonly LayoutVec2[]): Promise<void> {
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
		const column = discoverVoidColumn(document, {
			levelId,
			contour: { kind: 'rectangle', center, width, depth, rotation: 0 },
			...(hostRegionId === null ? {} : { hostRegionId }),
		});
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
		const cuts = column.targets.map(({ regionId }) => regionId);
		if (cuts.length === 0) {
			refusal = 'That opening would not cut any carrier.';
			publish();
			return;
		}
		committing = true;
		try {
			const snapshot = services.stage.snapshot();
			const voidCapture = capture ?? mintLayoutIdCapture();
			const voidId = voidIdFromCapture(document, voidCapture);
			const outcome = await services.authoring.accept(
				voidCreateIntent({
					voidId,
					levelId,
					center,
					width,
					depth,
					rotation: 0,
					cuts,
					bottom: column.span.bottom,
					top: column.span.top,
					capture: voidCapture,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision: stageUnitRevision(snapshot, 'layout'),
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

	function pointer(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		if (!ports.inkTaskOpen()) return false;
		if (intent.phase === 'cancel') {
			clear();
			publish();
			return true;
		}
		const worldY = sheetWorldHeight();
		if (intent.phase === 'down') {
			const point = pointerWorkingPlanePoint(ctx, intent.css, worldY);
			if (point === null) return true;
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
				// §6.14: the carrier picked under the pointer hosts the opening. In 3D
				// the scene hit names the Region; Plan has no scene hit and the
				// column's topmost carrier is the fallback.
				const ray = ctx.ray(intent.css);
				const hit = ray === null ? null : ctx.pickScene(ray);
				hostRegionId = hit !== null && hit.layoutKind === 'region' ? (hit.layoutId ?? null) : null;
				points = [[point[0], point[1]]];
				press = {
					evaluationId: intent.evaluationId,
					css: intent.css,
					point: [point[0], point[1]],
					dragging: false,
				};
				hoverPoint = [point[0], point[1]];
			} else {
				void commit(boxRhombus(points[0]!, [point[0], point[1]]));
			}
			publish();
			return true;
		}
		if (intent.phase === 'move') {
			const point = pointerWorkingPlanePoint(ctx, intent.css, worldY);
			if (point !== null) hoverPoint = [point[0], point[1]];
			if (press !== null && intent.evaluationId === press.evaluationId) {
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
			void commit(boxRhombus(current.point, hoverPoint));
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
		const point = pointerWorkingPlanePoint(ctx, intent.css, sheetWorldHeight());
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
			if (points.length === 0) return false;
			points = [];
			press = null;
			publish();
			return true;
		}
		return false;
	}

	function snapshot(): VoidInkSnapshot {
		return {
			points,
			elevation: sheetLocalHeight(),
			hint: 'Press one corner and drag to the opposite corner, or click two opposite corners.',
			refusal,
		};
	}

	function previews(_ctx: StageAdapterContext, y: number): readonly StageCandidatePreview[] {
		const ring = liveRing();
		if (ring.length < 3) return [];
		const { world } = previewCoordinates(y);
		const first = ring[0]!;
		const last = ring.at(-1)!;
		const elevation = y + sheetLocalHeight();
		return [
			candidatePreviewOf({
				id: 'layout-void-ink-candidate',
				role: 'subject',
				geometry: {
					polygons: [ring.map((point) => world(point, elevation))],
					segments: [[world(last, elevation), world(first, elevation)]],
				},
				labels: [{ world: world(first, elevation), text: 'Cut opening' }],
			}),
		];
	}

	return { pointer, hover, key, clear, snapshot, previews };
}

export type VoidInkSession = ReturnType<typeof createVoidInkSession>;
