/**
 * `region-cut.ts` — a Region's cut and faces (C.4, C.5).
 *
 * A Region is a compiled slab: `faces` are canonical planar polygons, and the
 * underside/top evaluators are the same `regionUndersideAt` / `regionTopAt` the
 * compiler, V3b, V3c and Plan read. The cut is the line ∩ footprint, split where
 * `q(p(u)) = qRidge`, so each piece's underside is affine in `u` and class E.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { CompiledRegion } from '../../geometry/types';
import type { Vec3 } from '../../kernel/types';
import {
	regionFormProfile,
	regionUndersideAt,
	regionTopAt,
	type RegionFormFacts,
} from '../../room/region/form';
import type { LayoutRegionForm } from '../../wall/types';
import {
	counterClockwise,
	lineIntervalsInRing,
	type LineInterval,
	SECTION_CONTACT_METERS,
	SECTION_STATION_EPSILON,
	signedArea,
	type SectionFrame,
} from './frame';
import { clipConvex2 } from './slab-clip';
import type { SectionFace, SectionFragment, SectionSourceGeometry, SectionVec2 } from './types';

const EPS = 1e-6;

function factsOf(region: CompiledRegion): RegionFormFacts {
	const thickness = region.thickness ?? Math.max(0, region.topY - region.bottomY);
	const datumY = region.datumY ?? (region.role === 'floor' ? region.topY : region.bottomY);
	return {
		role: region.role,
		form: region.form ?? ({ kind: 'flat' } as LayoutRegionForm),
		footprint: region.footprint,
		datumY,
		thickness,
	};
}

function clipToCrop(points: readonly SectionVec2[], halfLength: number): SectionVec2[] | null {
	const clipped = clipConvex2(points as readonly LayoutVec2[], [
		{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
		{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
	]);
	if (clipped.length < 3) return null;
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const point of clipped) {
		minU = Math.min(minU, point[0]);
		maxU = Math.max(maxU, point[0]);
		minV = Math.min(minV, point[1]);
		maxV = Math.max(maxV, point[1]);
	}
	if (maxU - minU <= EPS || maxV - minV <= EPS) return null;
	return counterClockwise(clipped as SectionVec2[]);
}

function cutFragment(
	region: CompiledRegion,
	generationId: string,
	polygon: SectionVec2[],
): SectionFragment {
	return {
		ref: {
			sourceId: region.regionId,
			sourceKind: 'region',
			generationId,
			stream: 'cut',
			subRef: { kind: 'component', componentId: 'edge' },
		},
		geometry: { kind: 'polygon', polygon },
		membership: 'included',
		role: 'body',
		depth: { near: SECTION_CONTACT_METERS, far: SECTION_CONTACT_METERS },
		revealed: false,
	};
}

function materialIntervals(region: CompiledRegion, frame: SectionFrame): readonly LineInterval[] {
	const intervals = regionBody(region).flatMap((ring) =>
		lineIntervalsInRing(ring, frame.lineOrigin, frame.parameters.along),
	);
	if (intervals.length < 2) return intervals;
	intervals.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: LineInterval[] = [];
	for (const interval of intervals) {
		const previous = merged.at(-1);
		if (previous && interval.start <= previous.end + SECTION_STATION_EPSILON)
			merged[merged.length - 1] = {
				start: previous.start,
				end: Math.max(previous.end, interval.end),
			};
		else merged.push(interval);
	}
	return merged;
}

function regionCut(
	region: CompiledRegion,
	frame: SectionFrame,
	generationId: string,
): SectionFragment[] {
	const facts = factsOf(region);
	const fragments: SectionFragment[] = [];
	const form = facts.form;
	const profile = form.kind === 'flat' ? null : regionFormProfile(form, region.footprint);
	const azimuth = form.kind === 'flat' ? 0 : form.azimuth;
	const direction: LayoutVec2 = [Math.cos(azimuth), Math.sin(azimuth)];
	const alongDot =
		frame.parameters.along[0] * direction[0] + frame.parameters.along[1] * direction[1];
	const originQ = frame.lineOrigin[0] * direction[0] + frame.lineOrigin[1] * direction[1];
	for (const interval of materialIntervals(region, frame)) {
		const stations = [interval.start, interval.end];
		if (profile !== null && form.kind === 'gable' && Math.abs(alongDot) > 1e-9) {
			const atRidge = (profile.qRidge - originQ) / alongDot;
			if (
				atRidge > interval.start + SECTION_STATION_EPSILON &&
				atRidge < interval.end - SECTION_STATION_EPSILON
			) {
				stations.splice(1, 0, atRidge);
			}
		}
		for (let index = 0; index + 1 < stations.length; index += 1) {
			const start = stations[index]!;
			const end = stations[index + 1]!;
			if (!(end - start > SECTION_STATION_EPSILON)) continue;
			const underside: SectionVec2[] = [];
			const top: SectionVec2[] = [];
			for (const station of [start, end]) {
				const point = frame.planAt(station, SECTION_CONTACT_METERS);
				underside.push([station, frame.v(regionUndersideAt(facts, point))]);
				top.push([station, frame.v(regionTopAt(facts, point))]);
			}
			const clipped = clipToCrop([...underside, ...top.reverse()], frame.parameters.halfLength);
			if (clipped !== null) fragments.push(cutFragment(region, generationId, clipped));
		}
	}
	return fragments;
}

function faceNormalOf(points: readonly Vec3[]): Vec3 {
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

function regionFaces(region: CompiledRegion): SectionFace[] {
	const faces: SectionFace[] = [];
	for (const face of region.faces) {
		if (face.polygon.length < 3) continue;
		let vertices = face.polygon.map((point): Vec3 => [point[0], point[1], point[2]]);
		const normal = faceNormalOf(vertices);
		const dot =
			normal[0] * face.normal[0] + normal[1] * face.normal[1] + normal[2] * face.normal[2];
		if (dot < 0) vertices = [...vertices].reverse();
		faces.push({
			sourceId: region.regionId,
			sourceKind: 'region',
			role: 'body',
			subRef: { kind: 'component', componentId: face.surface },
			vertices,
			normal: [face.normal[0], face.normal[1], face.normal[2]],
			seam: `region:${region.regionId}:${face.surface}`,
			convex: false,
		});
	}
	return faces;
}

export function regionSectionGeometry(
	region: CompiledRegion,
	frame: SectionFrame,
	generationId: string,
): SectionSourceGeometry {
	return {
		sourceId: region.regionId,
		sourceKind: 'region',
		cut: regionCut(region, frame, generationId),
		symbol: [],
		faces: regionFaces(region),
	};
}

/** The Region's plan body for membership. */
export function regionBody(region: CompiledRegion): LayoutVec2[][] {
	if (region.material && (!region.form || region.form.kind === 'flat'))
		return region.material.pieces;
	if (region.footprint.length < 3) return [];
	return [[...region.footprint]];
}

/** Signed area helper re-exported for tests that inspect Region cut orientation. */
export { signedArea };
