import type { LayoutVec2 } from '../../geometry/coordinates';
import { pointStrictlyInsidePolygon } from '../../geometry/face-extraction/polygons';
import { flatFace } from '../../geometry/surface-stage/evaluate';
import type { PhysicalSurface } from '../../geometry/surface-stage/types';
import { geometryId, type CompiledLayoutGeometry, type CompiledRegion } from '../../geometry/types';
import type { Vec3 } from '../../kernel/types';
import type { LayoutSurfaceFace } from '../../plan/surface-reference';
import { regionUndersideAt, regionUndersideNormalAt } from '../region/form';
import {
	FLOOR_SUPPORT_TOLERANCES,
	OVERHEAD_SUPPORT_DOWN_NORMAL,
	type FloorSupportWitness,
} from './contracts';
import { polygonContainsWithTolerance } from './floor';

type Hit = { witness: FloorSupportWitness; normal: Vec3; inside: boolean };
type StageSupportInput = { x: number; z: number; scope?: { floorId?: string } };

function slopedAt(region: CompiledRegion, point: LayoutVec2): { elevation: number; normal: Vec3 } {
	const facts = {
		role: region.role,
		form: region.form ?? { kind: 'flat' as const },
		datumY: region.datumY ?? region.bottomY,
		thickness: region.thickness ?? region.topY - region.bottomY,
		footprint: region.footprint,
	};
	return {
		elevation: regionUndersideAt(facts, point),
		normal: regionUndersideNormalAt(facts, point),
	};
}

/**
 * Whether a stage surface may support anything at all (ML4): an up-facing face
 * a Region owns supports only when that Region is a floor-role Region, so an
 * overhead Region's top is never a floor. Every other face is eligible.
 */
export function stageSurfaceOffersSupport(
	compiled: Pick<CompiledLayoutGeometry, 'regions'>,
	surface: Pick<PhysicalSurface, 'owner' | 'facing'>,
): boolean {
	const { owner, facing } = surface;
	if (facing !== 'up' || owner.kind !== 'region') return true;
	return compiled.regions.find((entry) => entry.regionId === owner.id)?.role === 'floor';
}

function supportHit(
	compiled: CompiledLayoutGeometry,
	surface: PhysicalSurface,
	point: LayoutVec2,
	floorIdScope: string | undefined,
): Hit | null {
	const { owner, ref, facing } = surface;
	const region =
		owner.kind === 'region'
			? compiled.regions.find((entry) => entry.regionId === owner.id)
			: undefined;
	if (!stageSurfaceOffersSupport(compiled, surface)) return null;
	const room =
		ref.kind !== 'region-face'
			? compiled.rooms.find((entry) => entry.roomId === ref.roomId)
			: undefined;
	const floorId = room?.floorId ?? owner.floorId;
	if (floorIdScope !== undefined && floorId !== floorIdScope) return null;
	const matching = surface.pieces.filter(({ ring }) => polygonContainsWithTolerance(point, ring));
	if (!matching.length) return null;
	const evaluation = matching[0]!.evaluation;
	const value =
		evaluation.kind === 'region-form' && region
			? slopedAt(region, point)
			: {
					elevation: evaluation.kind === 'flat' ? evaluation.elevation : NaN,
					normal: (facing === 'up' ? [0, 1, 0] : [...OVERHEAD_SUPPORT_DOWN_NORMAL]) as Vec3,
				};
	const sourceId = ref.kind === 'region-face' ? ref.regionId : ref.roomId;
	const kind =
		ref.kind === 'region-face' ? (facing === 'up' ? 'region-top' : 'region-underside') : ref.kind;
	const query =
		kind === 'room-floor' || kind === 'region-underside' || kind === 'region-top'
			? compiled.queries.polygons.find(
					(record) => record.kind === kind && record.sourceId === sourceId,
				)
			: undefined;
	const claim = owner.kind === 'region' && ref.kind !== 'region-face';
	const recordId = claim
		? geometryId([kind, floorId, sourceId, owner.id])
		: (query?.id ??
			(kind === 'room-lid' ? room?.id : undefined) ??
			geometryId([kind, floorId, sourceId]));
	const orderKey =
		kind === 'room-lid'
			? geometryId([sourceId, floorId, recordId])
			: geometryId([sourceId, sourceId, floorId, recordId]);
	const witness: FloorSupportWitness = {
		source:
			ref.kind === 'region-face'
				? { kind: 'region', regionId: sourceId }
				: { kind: 'room', roomId: sourceId },
		floorId,
		recordId,
		cacheKey:
			claim || ref.kind === 'room-soffit'
				? surface.digest
				: (query?.cacheKey ?? room?.cacheKey ?? region?.cacheKey ?? surface.digest),
		sourceId,
		orderKey,
		elevation: value.elevation,
		...(claim || ref.kind === 'room-soffit' ? { ref, owner } : {}),
	};
	return {
		witness,
		normal: value.normal,
		inside: matching.some(({ ring }) => pointStrictlyInsidePolygon(ring, point)),
	};
}

/** Read the same partition used for semantic drawing and picking. */
export function stageSupportHits(
	compiled: CompiledLayoutGeometry,
	facing: PhysicalSurface['facing'],
	input: StageSupportInput,
): Hit[] {
	const point: LayoutVec2 = [input.x, input.z];
	const hits: Hit[] = [];
	for (const surface of compiled.surfaces ?? []) {
		if (surface.facing !== facing) continue;
		const hit = supportHit(compiled, surface, point, input.scope?.floorId);
		if (hit) hits.push(hit);
	}
	// A tolerance-only hit across a seam must not displace the piece whose
	// interior contains the pointer. A true common boundary can report both.
	const interiors = hits.filter((hit) => hit.inside);
	return hits.filter(
		(hit) =>
			hit.inside ||
			!interiors.some(
				({ witness }) =>
					witness.floorId === hit.witness.floorId &&
					Math.abs(witness.elevation - hit.witness.elevation) <=
						FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters,
			),
	);
}

/** Facets of the qualified downward host, preserving the original form planes at a ridge. */
export function overheadHostFacets(
	compiled: CompiledLayoutGeometry,
	witness: FloorSupportWitness,
): LayoutSurfaceFace[] {
	const expected =
		witness.ref?.kind ?? (witness.source.kind === 'room' ? 'room-lid' : 'region-face');
	// Ordinary lid and Region witnesses keep their existing shape. Claims and
	// soffits carry explicit correspondence, including the carrier's Level.
	const host = witness.owner ?? {
		kind: witness.source.kind,
		id: witness.sourceId,
		floorId: witness.floorId,
	};
	const faces: LayoutSurfaceFace[] = [];
	for (const surface of compiled.surfaces ?? []) {
		if (surface.facing !== 'down') continue;
		const { owner, ref } = surface;
		if (owner.kind !== host.kind || owner.id !== host.id || owner.floorId !== host.floorId)
			continue;
		if (ref.kind !== expected) continue;
		if (witness.source.kind === 'room') {
			if (ref.kind === 'region-face' || ref.roomId !== witness.source.roomId) continue;
		} else if (ref.kind !== 'region-face' || ref.regionId !== witness.source.regionId) continue;
		const form = surface.pieces[0]?.evaluation;
		if (form?.kind === 'region-form') {
			const region = compiled.regions.find((entry) => entry.regionId === form.regionId);
			if (region) faces.push(...region.faces.filter((face) => face.surface === 'underside'));
		} else {
			faces.push(...surface.pieces.map((piece) => flatFace(surface, piece)));
		}
	}
	return faces;
}
