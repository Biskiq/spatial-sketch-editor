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

/** Captures sites of the lattice; those that lie in a solid or too close to a surface move once. */
export async function captureSites(
	grid: SiteGrid,
	indices: readonly number[],
	capture: (origins: readonly Vec3[]) => Promise<DirectionalVisibility[]>,
	relocate: boolean,
): Promise<Site[]> {
	const origins = indices.map((index) => sitePosition(grid, index));
	const sites: Site[] = (await capture(origins)).map((visibility, i) => ({
		origin: origins[i]!,
		active: isFree(visibility, grid.far),
		...visibility,
	}));
	const moved = relocate ? sites.flatMap((site, i) => (site.active ? [] : [i])) : [];
	if (moved.length === 0) return sites;
	const shift = 0.4 * grid.spacing;
	const places = moved.map((i): Vec3 => {
		const { origin } = sites[i]!;
		const direction = escapeDirection(sites[i]!, grid.far);
		return [
			origin[0] + shift * direction[0],
			origin[1] + shift * direction[1],
			origin[2] + shift * direction[2],
		];
	});
	for (const [n, visibility] of (await capture(places)).entries())
		sites[moved[n]!] = {
			origin: places[n]!,
			active: isFree(visibility, grid.far),
			...visibility,
		};
	return sites;
}
