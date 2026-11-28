/**
 * `wall-bands.ts` — the canonical vertical bands of one Wall at a station (C.2).
 *
 * A compiled Wall section's `topY` is a span **maximum** and is never used as a
 * top here. The true top is `compiledWallTopAt(topProfile, s)` (or `height`), and
 * an arched head is the compiled `topBoundary` polyline evaluated at the Opening's
 * own local station.
 *
 * ```text
 * side, no opening    [0, T(s)]
 * side, sill          [0, min(sill, T(s))]
 * lintel              [min(H(s), T(s)), T(s)]     when non-empty
 * ```
 *
 * Bands are half-open in station: the section starting at a boundary wins, so a
 * cut exactly through a jamb reads the opening's cross-section once and the band
 * switch happens at one `u`, never as a zero-width sliver of both.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON, archProfileTopAt } from '../../geometry/openings';
import type { CompiledPhysicalWall, CompiledWallSection } from '../../geometry/types';
import { compiledWallTopAt, compiledWallTopKnots } from '../../wall/wall-top';

export type WallBand = { readonly bottom: number; readonly top: number };

/** The compiled facts a band evaluation reads. */
export type WallBandWall = Pick<
	CompiledPhysicalWall,
	'height' | 'topProfile' | 'sections' | 'openings' | 'samples'
>;

/** The Wall-local top at one station (`height` for a level top). */
export function wallTopAtStation(wall: WallBandWall, station: number): number {
	return wall.topProfile ? compiledWallTopAt(wall.topProfile, station) : wall.height;
}

/** The compiled centerline tangent at one station, interpolated like the strip. */
export function wallStationTangent(wall: WallBandWall, station: number): LayoutVec2 {
	const samples = wall.samples;
	if (samples.length === 0) return [1, 0];
	for (let index = 1; index < samples.length; index += 1) {
		const a = samples[index - 1]!;
		const b = samples[index]!;
		if (station <= b.distance + 1e-9) {
			const span = b.distance - a.distance;
			const amount = span > 1e-9 ? Math.min(1, Math.max(0, (station - a.distance) / span)) : 0;
			const x = a.tangent[0] + (b.tangent[0] - a.tangent[0]) * amount;
			const z = a.tangent[1] + (b.tangent[1] - a.tangent[1]) * amount;
			const length = Math.hypot(x, z) || 1;
			return [x / length, z / length];
		}
	}
	return [...samples[samples.length - 1]!.tangent] as unknown as LayoutVec2;
}

/**
 * The sections that own one station, half-open.
 *
 * A section covers `[start, end)`; the last section of the list also covers its
 * end so a Wall's own end station is never empty. Two sections starting at the
 * same station (a sill and its lintel) both cover it: their bands are disjoint.
 */
export function wallBandSectionsAt(wall: WallBandWall, station: number): CompiledWallSection[] {
	const sections = wall.sections;
	const covering: CompiledWallSection[] = [];
	for (const [index, section] of sections.entries()) {
		if (station < section.startDistance - LAYOUT_GEOMETRY_EPSILON) continue;
		if (station > section.endDistance + LAYOUT_GEOMETRY_EPSILON) continue;
		const atEnd = station >= section.endDistance - LAYOUT_GEOMETRY_EPSILON;
		if (atEnd && index !== sections.length - 1) continue;
		covering.push(section);
	}
	return covering;
}

function openingSillOf(wall: WallBandWall, section: CompiledWallSection): number {
	if (section.openingId !== undefined) {
		const opening = wall.openings.find((entry) => entry.openingId === section.openingId);
		if (opening !== undefined) return opening.sillHeight;
	}
	return section.topY;
}

function headAt(_wall: WallBandWall, section: CompiledWallSection, station: number): number {
	if (section.profile !== undefined && section.profileBaseY !== undefined) {
		return (
			section.profileBaseY + archProfileTopAt(section.profile, station - section.startDistance)
		);
	}
	return section.bottomY;
}

export function wallBandForSection(
	wall: WallBandWall,
	section: CompiledWallSection,
	station: number,
): WallBand {
	const top = wallTopAtStation(wall, station);
	if (section.kind === 'side') {
		const bottom = section.bottomY;
		const limit = section.openingId !== undefined ? openingSillOf(wall, section) : top;
		return { bottom, top: Math.min(limit, top) };
	}
	return { bottom: Math.min(headAt(wall, section, station), top), top };
}

/**
 * One band per covering section, evaluated at `station`.
 *
 * `keepEmpty` is used at a run's endpoints: a lintel that tapers to zero at a jamb
 * must still be that run's band, so its quad closes as a triangle instead of the
 * band count changing.
 */
export function wallBandsForSections(
	wall: WallBandWall,
	sections: readonly CompiledWallSection[],
	station: number,
	keepEmpty = false,
): WallBand[] {
	const bands: WallBand[] = [];
	for (const section of sections) {
		const band = wallBandForSection(wall, section, station);
		if (!keepEmpty && band.top - band.bottom <= LAYOUT_GEOMETRY_EPSILON) continue;
		bands.push(band);
	}
	return bands.sort((left, right) => left.bottom - right.bottom || left.top - right.top);
}

/** The ordered non-empty solid intervals at one station. */
export function wallBandsAt(wall: WallBandWall, station: number): WallBand[] {
	return wallBandsForSections(wall, wallBandSectionsAt(wall, station), station, false);
}

/**
 * Every station strictly inside `(from, to)` where the band set or a band's slope
 * can change: section boundaries, Opening edges, arch knots and Wall-top knots.
 *
 * A lintel also gains every root of `T(s) = H(s)`: that is where the band becomes
 * empty (a Wall top dipping under a head), and a quad must not be emitted across
 * it with an inverted bottom and top.
 *
 * `T` and `H` are each affine between consecutive knots of the compiled top and
 * the compiled arch polyline, so `T − H` is affine there too. Every root is
 * solved on those intervals in closed form. A fixed scan misses a pair of roots
 * that both fall inside one sample step without changing the sample's sign; the
 * knot partition cannot.
 */
export function wallBandBreaks(wall: WallBandWall, from: number, to: number): number[] {
	const low = Math.min(from, to);
	const high = Math.max(from, to);
	const breaks: number[] = [];
	const add = (station: number): void => {
		if (!(station > low + 1e-9 && station < high - 1e-9)) return;
		if (breaks.some((existing) => Math.abs(existing - station) <= 1e-9)) return;
		breaks.push(station);
	};
	for (const section of wall.sections) {
		add(section.startDistance);
		add(section.endDistance);
		if (section.profile !== undefined) {
			for (const point of section.profile.topBoundary) {
				add(section.startDistance + point[0]);
			}
		}
	}
	for (const opening of wall.openings) {
		add(opening.offset);
		add(opening.offset + opening.width);
	}
	for (const knot of compiledWallTopKnots(wall.topProfile)) add(knot);
	const knots = [
		low,
		...breaks.filter((station) => station > low && station < high).sort((a, b) => a - b),
		high,
	];
	for (const section of wall.sections) {
		if (section.kind !== 'lintel') continue;
		const start = Math.max(low, section.startDistance);
		const end = Math.min(high, section.endDistance);
		if (!(end - start > 1e-9)) continue;
		const partition = [
			start,
			...knots.filter((station) => station > start + 1e-9 && station < end - 1e-9),
			end,
		];
		for (let index = 0; index + 1 < partition.length; index += 1) {
			const a = partition[index]!;
			const b = partition[index + 1]!;
			if (!(b - a > 1e-9)) continue;
			const valueA = wallTopAtStation(wall, a) - headAt(wall, section, a);
			const valueB = wallTopAtStation(wall, b) - headAt(wall, section, b);
			if (valueA === 0) add(a);
			if (valueB === 0) add(b);
			if (valueA < 0 !== valueB < 0) {
				add(a + ((b - a) * valueA) / (valueA - valueB));
			}
		}
	}
	breaks.sort((left, right) => left - right);
	const unique: number[] = [];
	for (const station of breaks) {
		if (unique.length === 0 || station - unique[unique.length - 1]! > 1e-9) unique.push(station);
	}
	return unique;
}
