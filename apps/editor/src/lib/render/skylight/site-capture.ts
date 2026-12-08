import { directions, dot, sitePosition, type SiteGrid } from './sampling';
import type { Site } from './atlas';
import type { Vec3 } from '../atmosphere/types';
import type { DirectionalVisibility } from './visibility-capture';

const CLEARANCE = 0.015;

function isFree(visibility: DirectionalVisibility, far: number): boolean {
	let front = 0;
	let back = 0;
	for (const [index, hit] of visibility.hit.entries()) {
		if (hit === 0) continue;
		if (visibility.depth[index]! * far < CLEARANCE) return false;
		if (hit === 1) front += 1;
		else back += 1;
	}
	// Backfaces distributed around the capture point indicate a solid. An
	// isolated thin, two-sided surface can legitimately show its reverse.
	return back < Math.max(24, 0.4 * front);
}

function escapeDirection(visibility: DirectionalVisibility, far: number): Vec3 {
	const samples = directions.map(({ direction }, i) => ({
		direction,
		distance: visibility.depth[i]! * far,
		back: visibility.hit[i] === 2,
	}));
	const nearest = samples.reduce((a, b) => (a.distance < b.distance ? a : b));
	if (nearest.back) return nearest.direction;
	const away = nearest.direction.map((value) => -value) as unknown as Vec3;
	const best = samples.reduce((a, b) =>
		b.distance * (1 + dot(b.direction, away)) > a.distance * (1 + dot(a.direction, away)) ? b : a,
	);
	return best.direction;
}

export async function captureSite(
	grid: SiteGrid,
	index: number,
	capture: (origin: Vec3) => Promise<DirectionalVisibility>,
	relocate: boolean,
): Promise<Site> {
	let origin = sitePosition(grid, index);
	let visibility = await capture(origin);
	let active = isFree(visibility, grid.far);
	if (!active && relocate) {
		const direction = escapeDirection(visibility, grid.far);
		const shift = 0.4 * grid.spacing;
		origin = [
			origin[0] + shift * direction[0],
			origin[1] + shift * direction[1],
			origin[2] + shift * direction[2],
		];
		visibility = await capture(origin);
		active = isFree(visibility, grid.far);
	}
	return { origin, active, ...visibility };
}
