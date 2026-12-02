/** Shared Section face construction for Wall, Junction patch and Opening cuts. */
import type { Vec3 } from '../../kernel/types';
import type { SectionFace, SectionFragment, SectionFragmentRole } from './types';

export function polygonNormal(points: readonly Vec3[]): Vec3 {
	let nx = 0;
	let ny = 0;
	let nz = 0;
	for (let index = 0; index < points.length; index += 1) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		nx += (a[1] - b[1]) * (a[2] + b[2]);
		ny += (a[2] - b[2]) * (a[0] + b[0]);
		nz += (a[0] - b[0]) * (a[1] + b[1]);
	}
	return [nx, ny, nz];
}

export function orientTowards(points: Vec3[], desired: Vec3): Vec3[] {
	const normal = polygonNormal(points);
	const dot = normal[0] * desired[0] + normal[1] * desired[1] + normal[2] * desired[2];
	return dot >= 0 ? points : [...points].reverse();
}

export function faceOf(input: {
	readonly sourceId: string;
	readonly sourceKind: 'wall' | 'opening';
	readonly role: SectionFragmentRole;
	readonly subRef: SectionFragment['ref']['subRef'];
	readonly vertices: Vec3[];
	readonly normal: Vec3;
	readonly seam: string;
	readonly hostWallId?: string;
}): SectionFace {
	return {
		sourceId: input.sourceId,
		sourceKind: input.sourceKind,
		role: input.role,
		subRef: input.subRef,
		vertices: input.vertices,
		normal: input.normal,
		seam: input.seam,
		convex: true,
		...(input.hostWallId === undefined ? {} : { hostWallId: input.hostWallId }),
	};
}
