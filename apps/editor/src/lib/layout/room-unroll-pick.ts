/**
 * The Room Unroll strip's world map, bounds, pick and labels.
 *
 * The strip model itself (panels, frame, traversal) lives in `room-unroll.ts`.
 * These functions read only a built strip: they never touch the document and
 * never invent a station, so the pick is the same inverse map the Stage draws.
 */
import { developmentOpeningIdentity } from '@portfolio/layout-core/wall';

import { rayTriangle as rayTriangleHit } from './wall-unfold-pick';
import type { RoomUnrollGapPanel, RoomUnrollStrip, RoomUnrollWallPanel } from './room-unroll';

function wrap(value: number, length: number): number {
	if (!(length > 0)) return 0;
	const result = value % length;
	return result < 0 ? result + length : result;
}

/** One world point on the strip: `stripStart + sheet` along it, `lateral` across. */
export function roomUnrollWorldPoint(
	strip: RoomUnrollStrip,
	panel: RoomUnrollWallPanel,
	sheet: number,
	lateral: number,
	height: number,
): readonly [number, number, number] {
	const along = panel.stripStart + sheet;
	return [
		strip.frame.origin[0] + strip.frame.direction[0] * along + strip.frame.lateral[0] * lateral,
		panel.baseY + height,
		strip.frame.origin[1] + strip.frame.direction[1] * along + strip.frame.lateral[1] * lateral,
	];
}

/** The strip's world bounds: one band, its panels' thickness and its full height. */
export function roomUnrollBounds(strip: RoomUnrollStrip): {
	readonly min: [number, number, number];
	readonly max: [number, number, number];
} {
	const pad = 0.2;
	const thickness = Math.max(
		0,
		...strip.panels.map((panel) => (panel.kind === 'wall' ? panel.thicknessMeters : 0)),
	);
	const firstWall = strip.panels.find(
		(panel): panel is RoomUnrollWallPanel => panel.kind === 'wall',
	)!;
	const ends = [
		roomUnrollWorldPoint(strip, firstWall, 0, -thickness, 0),
		roomUnrollWorldPoint(strip, firstWall, strip.lengthMeters, thickness, 0),
	];
	const xs = ends.map((point) => point[0]);
	const zs = ends.map((point) => point[2]);
	return {
		min: [Math.min(...xs) - pad, strip.minY - pad, Math.min(...zs) - pad],
		max: [Math.max(...xs) + pad, strip.maxY + pad, Math.max(...zs) + pad],
	};
}

export type RoomUnrollRay = {
	readonly origin: readonly [number, number, number];
	readonly direction: readonly [number, number, number];
};

export type RoomUnrollPick = {
	readonly wallId: string;
	/** Canonical station on the Wall as authored. */
	readonly station: number;
	/** `+` is the Room side of the Wall. */
	readonly lateral: number;
	/** Height above the Wall's subject base. */
	readonly height: number;
	readonly face: 'inside' | 'outside' | 'top' | 'bottom';
	readonly openingId: string | null;
	readonly panelIndex: number;
	readonly distanceMeters: number;
};

function wrapStation(value: number, length: number): number {
	return wrap(value, length);
}

/**
 * Pick the developed strip.
 *
 * The ray is tested against the strip's own triangles, the nearest positive hit
 * wins, and the barycentric interpolation of the panel's `(sheet, lateral,
 * height)` attribution gives the canonical station. A reverse panel maps its
 * traversal station back to the authored Wall. A miss is `null`: no guessed
 * station, no proximity scan.
 */
export function pickRoomUnroll(strip: RoomUnrollStrip, ray: RoomUnrollRay): RoomUnrollPick | null {
	const origin = ray.origin;
	const direction = ray.direction;
	if (![...origin, ...direction].every(Number.isFinite)) return null;
	const directionLength = Math.hypot(direction[0], direction[1], direction[2]);
	if (!(directionLength > 0)) return null;
	let nearest: RoomUnrollPick | null = null;
	for (const panel of strip.panels) {
		if (panel.kind !== 'wall') continue;
		const positions = panel.mesh.vertices.map((vertex) =>
			roomUnrollWorldPoint(strip, panel, vertex.sheet, vertex.lateral, vertex.height),
		);
		for (const triangle of panel.mesh.triangles) {
			const [a, b, c] = triangle.indices;
			const pa = positions[a]!;
			const pb = positions[b]!;
			const pc = positions[c]!;
			const hit = rayTriangleHit(
				origin,
				direction,
				pa[0],
				pa[1],
				pa[2],
				pb[0],
				pb[1],
				pb[2],
				pc[0],
				pc[1],
				pc[2],
			);
			if (hit === null) continue;
			// Nearest positive hit; an exact tie keeps the earlier mesh order, so a
			// ray on a cusp or a panel edge has one answer rather than a float answer.
			if (nearest !== null && hit.distance >= nearest.distanceMeters) continue;
			const va = panel.mesh.vertices[a]!;
			const vb = panel.mesh.vertices[b]!;
			const vc = panel.mesh.vertices[c]!;
			const wa = 1 - hit.u - hit.v;
			const sheet = va.sheet * wa + vb.sheet * hit.u + vc.sheet * hit.v;
			const lateral = va.lateral * wa + vb.lateral * hit.u + vc.lateral * hit.v;
			const height = va.height * wa + vb.height * hit.u + vc.height * hit.v;
			const traversalStation = Math.min(panel.lengthMeters, Math.max(0, sheet));
			const station =
				panel.direction === 'forward'
					? traversalStation
					: wrapStation(panel.lengthMeters - traversalStation, panel.lengthMeters);
			nearest = {
				wallId: panel.wallId,
				station,
				lateral,
				height,
				face:
					triangle.face === 'top' || triangle.face === 'bottom'
						? triangle.face
						: lateral >= 0
							? 'inside'
							: 'outside',
				openingId: developmentOpeningIdentity(
					panel.development,
					panel.openingBands,
					traversalStation,
					height,
				),
				panelIndex: panel.panelIndex,
				distanceMeters: hit.distance,
			};
		}
	}
	// An Opening's void carries no triangles, so the solid pass above cannot name
	// it. The ray is tested against each panel's own sheet plane and converted to
	// `(station, height)`; the same displayed-profile authority the mesh built the
	// void from decides whether that point is inside an Opening. No centre
	// proximity, no width-derived guess, and a point above an arch or below a sill
	// stays solid Wall.
	const normalX = -strip.frame.direction[1];
	const normalZ = strip.frame.direction[0];
	const denominator = direction[0] * normalX + direction[2] * normalZ;
	if (Math.abs(denominator) > 1e-9) {
		for (const panel of strip.panels) {
			if (panel.kind !== 'wall') continue;
			if (panel.openingBands.length === 0) continue;
			const plane = roomUnrollWorldPoint(strip, panel, 0, 0, 0);
			const distance =
				((plane[0] - origin[0]) * normalX + (plane[2] - origin[2]) * normalZ) / denominator;
			if (!(distance > 0)) continue;
			const hit: readonly [number, number, number] = [
				origin[0] + direction[0] * distance,
				origin[1] + direction[1] * distance,
				origin[2] + direction[2] * distance,
			];
			const alongStrip =
				(hit[0] - strip.frame.origin[0]) * strip.frame.direction[0] +
				(hit[2] - strip.frame.origin[1]) * strip.frame.direction[1];
			const sheet = alongStrip - panel.stripStart;
			if (sheet < 0 || sheet > panel.lengthMeters) continue;
			const height = hit[1] - panel.baseY;
			const openingId = developmentOpeningIdentity(
				panel.development,
				panel.openingBands,
				sheet,
				height,
			);
			if (openingId === null) continue;
			if (nearest !== null && distance >= nearest.distanceMeters) continue;
			const station = Math.min(panel.lengthMeters, Math.max(0, sheet));
			nearest = {
				wallId: panel.wallId,
				station:
					panel.direction === 'forward'
						? station
						: wrapStation(panel.lengthMeters - station, panel.lengthMeters),
				lateral: 0,
				height,
				face: 'inside',
				openingId,
				panelIndex: panel.panelIndex,
				distanceMeters: distance,
			};
		}
	}
	return nearest;
}

/** The strip's gap label text: length to two decimals with the unit. */
export function roomUnrollGapLabel(panel: RoomUnrollGapPanel): string {
	return `${panel.lengthMeters.toFixed(2)} m open`;
}
