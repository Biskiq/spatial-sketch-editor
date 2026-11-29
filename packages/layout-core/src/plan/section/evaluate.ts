import type {
	CompiledJunction,
	CompiledLayoutGeometry,
	CompiledOpening,
	CompiledPhysicalWall,
} from '../../geometry/types';
import type { WorkObserver } from '../../kernel/work-observer';
import { legJoinsByWall } from '../../wall/junction/joins';
import { PLAN_SOURCE_KINDS, PLAN_STREAMS } from '../representation/types';
import type { PlanSourceKind, PlanSourceRef } from '../representation/types';
import { compareSourceIds } from '../representation/geometry';
import { SECTION_FRAGMENT_ROLES, type SectionFragmentRole } from './types';
import type {
	SectionEvaluation,
	SectionEvaluationResult,
	SectionFragment,
	SectionMembershipReason,
	SectionParameters,
	SectionSource,
	SectionSourceContext,
	SectionSourceGeometry,
	SectionSourceMembership,
	SectionStreams,
	SectionVec2,
} from './types';
import { LAYOUT_SECTION_REPRESENTATION, type SectionStream } from './types';
import { sectionParameterRefusal } from './parameters';
import { createSectionFrame, type SectionFrame } from './frame';
import { measureSectionSource, type SectionSourceMeasurement } from './membership';
import { wallBody, wallSectionGeometry, openingBody } from './wall-section';
import { regionBody, regionSectionGeometry } from './region-cut';
import { spaceBody, spaceSectionGeometry } from './space-section';
import { objectBody, objectSectionGeometry } from './object-section';
import {
	buildOccluders,
	classifySectionEdges,
	clipSectionFace,
	cutPolygonsOf,
	featureEdges,
	revealedEdgePieces,
	suppressedFaceSegments,
	type SectionEdgePiece,
} from './visibility';
import { subtractOverlaps } from './visibility-occlusion';
import { p2311Measure } from '../../kernel/work-observer';

type MeasuredSource = {
	readonly source: SectionSource;
	readonly measured: SectionSourceMeasurement;
	readonly revealed: boolean;
	readonly reason: SectionMembershipReason;
};

const KIND_ORDER: Readonly<Record<PlanSourceKind, number>> = Object.fromEntries(
	PLAN_SOURCE_KINDS.map((kind, index) => [kind, index]),
) as Record<PlanSourceKind, number>;
const STREAM_ORDER: Readonly<Record<SectionStream, number>> = Object.fromEntries(
	PLAN_STREAMS.map((stream, index) => [stream, index]),
) as Record<SectionStream, number>;
const ROLE_ORDER: Readonly<Record<SectionFragmentRole, number>> = Object.fromEntries(
	SECTION_FRAGMENT_ROLES.map((role, index) => [role, index]),
) as Record<SectionFragmentRole, number>;

function firstPoint(fragment: SectionFragment): SectionVec2 {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return geometry.start;
	if (geometry.kind === 'polyline') return geometry.polyline[0]!;
	return geometry.polygon[0]!;
}

function compareFragments(left: SectionFragment, right: SectionFragment): number {
	const leftKind = KIND_ORDER[left.ref.sourceKind];
	const rightKind = KIND_ORDER[right.ref.sourceKind];
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (left.ref.sourceId !== right.ref.sourceId) {
		return left.ref.sourceId < right.ref.sourceId ? -1 : 1;
	}
	const leftStream = STREAM_ORDER[left.ref.stream];
	const rightStream = STREAM_ORDER[right.ref.stream];
	if (leftStream !== rightStream) return leftStream - rightStream;
	const leftRole = ROLE_ORDER[left.role];
	const rightRole = ROLE_ORDER[right.role];
	if (leftRole !== rightRole) return leftRole - rightRole;
	const a = firstPoint(left);
	const b = firstPoint(right);
	if (a[0] !== b[0]) return a[0] - b[0];
	return a[1] - b[1];
}

function fragmentKey(fragment: SectionFragment): string {
	const round = (value: number): number => Math.round(value * 1e7);
	const points =
		fragment.geometry.kind === 'span'
			? [fragment.geometry.start, fragment.geometry.end]
			: fragment.geometry.kind === 'polyline'
				? fragment.geometry.polyline
				: fragment.geometry.polygon;
	return `${fragment.ref.sourceKind}|${fragment.ref.sourceId}|${fragment.ref.stream}|${fragment.role}|${points
		.map((point) => `${round(point[0])},${round(point[1])}`)
		.join(';')}`;
}

function dedupeFragments(fragments: readonly SectionFragment[]): SectionFragment[] {
	const seen = new Set<string>();
	const unique: SectionFragment[] = [];
	for (const fragment of fragments) {
		const key = fragmentKey(fragment);
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(fragment);
	}
	return unique;
}

function edgeFragment(
	piece: SectionEdgePiece,
	generationId: string,
	stream: 'projected' | 'hidden',
	membership: SectionMembershipReason,
	revealed: boolean,
): SectionFragment {
	return {
		ref: {
			sourceId: piece.edge.sourceId,
			sourceKind: piece.edge.sourceKind,
			generationId,
			stream,
			subRef: piece.edge.subRef,
		},
		geometry: { kind: 'span', start: piece.start, end: piece.end },
		membership,
		role: piece.edge.role,
		depth: { near: piece.near, far: piece.far },
		revealed,
	};
}

function boundsOf(fragments: readonly SectionFragment[]): SectionEvaluation['bounds'] {
	let uMin = Infinity;
	let uMax = -Infinity;
	let vMin = Infinity;
	let vMax = -Infinity;
	for (const fragment of fragments) {
		if (fragment.revealed) continue;
		const points =
			fragment.geometry.kind === 'span'
				? [fragment.geometry.start, fragment.geometry.end]
				: fragment.geometry.kind === 'polyline'
					? fragment.geometry.polyline
					: fragment.geometry.polygon;
		for (const [u, v] of points) {
			uMin = Math.min(uMin, u);
			uMax = Math.max(uMax, u);
			vMin = Math.min(vMin, v);
			vMax = Math.max(vMax, v);
		}
	}
	return Number.isFinite(uMin) ? { uMin, uMax, vMin, vMax } : null;
}

function floorElevations(compiled: CompiledLayoutGeometry): Map<string, number> {
	const map = new Map<string, number>();
	for (const floor of compiled.floors) map.set(floor.floorId, floor.elevation);
	return map;
}

function openingHosts(compiled: CompiledLayoutGeometry): Map<string, CompiledOpening> {
	const openings = new Map<string, CompiledOpening>();
	for (const wall of compiled.walls) {
		for (const opening of wall.openings) {
			if (!openings.has(opening.openingId)) openings.set(opening.openingId, opening);
		}
	}
	return openings;
}

function collectSources(
	compiled: CompiledLayoutGeometry,
	_frame: SectionFrame,
	count: (name: string) => void,
): SectionSource[] {
	const floors = floorElevations(compiled);
	const junctions: readonly CompiledJunction[] | undefined = compiled.junctions;
	const joins = legJoinsByWall(junctions);
	const sources: SectionSource[] = [];
	for (const wall of [...compiled.walls].sort(compareSourceIds((entry) => entry.wallId))) {
		const elevation = floors.get(wall.floorId) ?? 0;
		count('section:source-body');
		sources.push({
			sourceId: wall.wallId,
			sourceKind: 'wall',
			body: wallBody(wall, joins.get(wall.wallId), elevation),
		});
	}
	for (const opening of [...openingHosts(compiled).values()].sort(
		compareSourceIds((entry) => entry.openingId),
	)) {
		const wall = compiled.walls.find((entry) => entry.wallId === opening.segmentId) as
			| CompiledPhysicalWall
			| undefined;
		const elevation = wall === undefined ? 0 : (floors.get(wall.floorId) ?? 0);
		count('section:source-body');
		sources.push({
			sourceId: opening.openingId,
			sourceKind: 'opening',
			body: wall === undefined ? [] : openingBody(wall, opening, joins.get(wall.wallId), elevation),
		});
	}
	for (const region of [...compiled.regions].sort(compareSourceIds((entry) => entry.regionId))) {
		count('section:source-body');
		sources.push({
			sourceId: region.regionId,
			sourceKind: 'region',
			body: regionBody(region),
		});
	}
	for (const room of [...compiled.rooms].sort(compareSourceIds((entry) => entry.roomId))) {
		count('section:source-body');
		sources.push({
			sourceId: room.roomId,
			sourceKind: 'room-floor',
			body: spaceBody(room),
		});
	}
	for (const object of [...compiled.objects].sort(compareSourceIds((entry) => entry.objectId))) {
		count('section:source-body');
		sources.push({
			sourceId: object.objectId,
			sourceKind: 'object',
			body: objectBody(object),
		});
	}
	return sources.sort(
		(left, right) =>
			KIND_ORDER[left.sourceKind] - KIND_ORDER[right.sourceKind] ||
			(left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0),
	);
}

function geometryFor(
	source: SectionSource,
	compiled: CompiledLayoutGeometry,
	joins: ReturnType<typeof legJoinsByWall>,
	floors: Map<string, number>,
	frame: SectionFrame,
	generationId: string,
): SectionSourceGeometry | null {
	if (source.sourceKind === 'wall') {
		const wall = compiled.walls.find((entry) => entry.wallId === source.sourceId);
		if (wall === undefined) return null;
		return (
			wallSectionGeometry({
				wall,
				ends: joins.get(wall.wallId),
				floorElevation: floors.get(wall.floorId) ?? 0,
				frame,
				generationId,
			})[0] ?? null
		);
	}
	if (source.sourceKind === 'opening') {
		const opening = openingHosts(compiled).get(source.sourceId);
		if (opening === undefined) return null;
		const wall = compiled.walls.find((entry) => entry.wallId === opening.segmentId);
		if (wall === undefined) return null;
		const records = wallSectionGeometry({
			wall,
			ends: joins.get(wall.wallId),
			floorElevation: floors.get(wall.floorId) ?? 0,
			frame,
			generationId,
		});
		return records.find((record) => record.sourceId === source.sourceId) ?? null;
	}
	if (source.sourceKind === 'region') {
		const region = compiled.regions.find((entry) => entry.regionId === source.sourceId);
		return region === undefined ? null : regionSectionGeometry(region, frame, generationId);
	}
	if (source.sourceKind === 'room-floor') {
		const room = compiled.rooms.find((entry) => entry.roomId === source.sourceId);
		return room === undefined ? null : spaceSectionGeometry(room, frame, generationId);
	}
	const object = compiled.objects.find((entry) => entry.objectId === source.sourceId);
	return object === undefined ? null : objectSectionGeometry(object, frame, generationId);
}

function wallGeometryFor(
	wall: CompiledPhysicalWall,
	joins: ReturnType<typeof legJoinsByWall>,
	floors: Map<string, number>,
	frame: SectionFrame,
	generationId: string,
): SectionSourceGeometry[] {
	return wallSectionGeometry({
		wall,
		ends: joins.get(wall.wallId),
		floorElevation: floors.get(wall.floorId) ?? 0,
		frame,
		generationId,
	});
}

/**
 * Evaluate one Section.
 *
 * Refusals precede every measurement; an invalid parameter list is never
 * normalized and no partial evaluation is returned.
 */
export function evaluateLayoutSection(
	compiled: CompiledLayoutGeometry,
	parameters: SectionParameters,
	context: SectionSourceContext,
	observer?: WorkObserver,
): SectionEvaluationResult {
	const refusal = sectionParameterRefusal(parameters, context);
	if (refusal !== null) return { kind: 'refused', ...refusal };
	const frame = createSectionFrame(parameters);
	const count = (name: string): void => observer?.count(name, 1);
	const floors = floorElevations(compiled);
	const joins = legJoinsByWall(compiled.junctions);
	const filter = parameters.sourceKindFilter === null ? null : new Set(parameters.sourceKindFilter);
	const reveal = new Set(parameters.reveal);
	const sources = p2311Measure('section:collect', () => collectSources(compiled, frame, count));
	const measured: MeasuredSource[] = p2311Measure('section:measure', () =>
		sources.map((source) => {
			count('section:source');
			const base = measureSectionSource(source, frame, count);
			const filtered = filter !== null && !filter.has(source.sourceKind);
			const outside =
				!filtered && (base.reason === 'outside-depth' || base.reason === 'outside-crop');
			const revealed = outside && reveal.has(source.sourceId);
			const reason: SectionMembershipReason = filtered ? 'filtered-type' : base.reason;
			return { source, measured: base, revealed, reason };
		}),
	);
	const byId = new Map(measured.map((entry) => [entry.source.sourceId, entry]));

	const records = p2311Measure('section:geometry', () => {
		const generated: SectionSourceGeometry[] = [];
		const generatedWalls = new Set<string>();
		for (const wall of [...compiled.walls].sort(compareSourceIds((entry) => entry.wallId))) {
			const wallEntry = byId.get(wall.wallId);
			const openEntries = wall.openings
				.map((opening) => byId.get(opening.openingId))
				.filter((entry): entry is MeasuredSource => entry !== undefined);
			const needed =
				wallEntry?.reason === 'included' ||
				wallEntry?.revealed === true ||
				openEntries.some((entry) => entry.reason === 'included' || entry.revealed);
			if (!needed || generatedWalls.has(wall.wallId)) continue;
			generatedWalls.add(wall.wallId);
			count('section:wall');
			generated.push(...wallGeometryFor(wall, joins, floors, frame, context.generationId));
		}
		for (const entry of measured) {
			if (entry.source.sourceKind === 'wall' || entry.source.sourceKind === 'opening') continue;
			if (entry.reason !== 'included' && !entry.revealed) continue;
			count('section:shape');
			const geometry = geometryFor(
				entry.source,
				compiled,
				joins,
				floors,
				frame,
				context.generationId,
			);
			if (geometry !== null) generated.push(geometry);
		}
		return generated;
	});

	const included = records.filter((record) => byId.get(record.sourceId)?.reason === 'included');
	const revealedRecords = records.filter((record) => byId.get(record.sourceId)?.revealed === true);

	const fragments: SectionFragment[] = [];
	for (const record of included) fragments.push(...record.cut, ...record.symbol);

	const classified = p2311Measure('section:visibility', () => {
		const faces = p2311Measure('section:visibility-faces', () =>
			included.flatMap((record) => record.faces),
		);
		const suppressed = p2311Measure('section:visibility-suppress', () =>
			suppressedFaceSegments(faces, frame),
		);
		const clipped = p2311Measure('section:visibility-clip', () =>
			faces.flatMap((face) => {
				count('section:face');
				return clipSectionFace(face, frame);
			}),
		);
		const edges = p2311Measure('section:visibility-edges', () =>
			featureEdges(clipped, suppressed, count, frame),
		);
		const cutPolygons = cutPolygonsOf(
			included
				.filter((record) => record.sourceKind !== 'room-floor')
				.flatMap((record) => record.cut)
				.filter((fragment) => fragment.role !== 'space'),
		);
		const occluders = p2311Measure('section:visibility-occluders', () =>
			buildOccluders(clipped, cutPolygons, frame),
		);
		return p2311Measure('section:visibility-classify', () =>
			classifySectionEdges(edges, occluders, frame, observer),
		);
	});
	for (const piece of classified.projected) {
		fragments.push(edgeFragment(piece, context.generationId, 'projected', 'included', false));
	}
	for (const piece of classified.hidden) {
		fragments.push(edgeFragment(piece, context.generationId, 'hidden', 'included', false));
	}

	const revealedPieces: SectionEdgePiece[] = [];
	for (const record of revealedRecords) {
		const entry = byId.get(record.sourceId)!;
		if (!entry.revealed || entry.reason !== 'outside-depth') continue;
		const ownSuppressed = suppressedFaceSegments(record.faces, frame);
		const ownClipped = record.faces.flatMap((face) => clipSectionFace(face, frame, 'crop'));
		const ownEdges = featureEdges(ownClipped, ownSuppressed, count, frame);
		revealedPieces.push(...revealedEdgePieces(ownEdges, frame));
	}
	// N12 applies to x-ray ink too: reveal is not an exemption from the
	// same-source, same-stream uniqueness and hidden/projected exclusion.
	for (const piece of subtractOverlaps(revealedPieces, [], count)) {
		const entry = byId.get(piece.edge.sourceId)!;
		fragments.push(edgeFragment(piece, context.generationId, 'hidden', entry.reason, true));
	}

	const { finalized, streams, membership } = p2311Measure('section:finalize', () => {
		const deduped = dedupeFragments(fragments);
		const counted = new Map<string, number>();
		for (const fragment of deduped) {
			counted.set(fragment.ref.sourceId, (counted.get(fragment.ref.sourceId) ?? 0) + 1);
		}
		const sorted: SectionFragment[] = deduped.map((fragment) => {
			const entry = byId.get(fragment.ref.sourceId)!;
			return {
				...fragment,
				membership: entry.revealed && fragment.revealed ? entry.reason : fragment.membership,
			};
		});
		sorted.sort(compareFragments);
		const orderedStreams: SectionStreams = {
			cut: sorted.filter((fragment) => fragment.ref.stream === 'cut'),
			projected: sorted.filter((fragment) => fragment.ref.stream === 'projected'),
			hidden: sorted.filter((fragment) => fragment.ref.stream === 'hidden'),
			symbol: sorted.filter((fragment) => fragment.ref.stream === 'symbol'),
		};
		const rows: SectionSourceMembership[] = measured.map((entry) => {
			const noFragments = (counted.get(entry.source.sourceId) ?? 0) === 0;
			const reason: SectionMembershipReason =
				entry.reason === 'included' && noFragments ? 'no-meaningful-projection' : entry.reason;
			return {
				sourceId: entry.source.sourceId,
				sourceKind: entry.source.sourceKind,
				reason,
				eligible: reason === 'included' || entry.revealed,
				revealed: entry.revealed,
				depthRange: entry.measured.depthRange,
				cropOverhangMeters: entry.measured.cropOverhangMeters,
			};
		});
		return { finalized: sorted, streams: orderedStreams, membership: rows };
	});
	const known = new Set(sources.map((source) => source.sourceId));
	const unmatchedRevealIds = [...reveal].filter((id) => !known.has(id)).sort();

	return {
		kind: 'evaluated',
		section: {
			representation: LAYOUT_SECTION_REPRESENTATION,
			generationId: context.generationId,
			parameters,
			streams,
			fragments: finalized,
			membership,
			unmatchedRevealIds,
			bounds: boundsOf(finalized),
		},
	};
}

export type { PlanSourceRef };
