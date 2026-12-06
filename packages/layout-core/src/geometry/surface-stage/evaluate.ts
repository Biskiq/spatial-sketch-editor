import { countWork } from '../../kernel/work-observer';
import { polygonContainsPolygon } from '../../room/space-outline';
import type { Vec3 } from '../../kernel/types';
import { createGenerationDigest } from '../generation';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import type { CompiledRegion } from '../types';
import { exposedPlane, ownerFor, regionRef } from './plane';
import { exposedCarrierEdges } from './contact';
import { intersectRings, subtractRings } from './clip';
import {
	meets,
	planMeets,
	type Carrier,
	type RoomPlane,
	type SurfaceInput,
	type VoidInput,
} from './inputs';
import { evaluateCarrierMaterial } from './material';
import { coincident, ownsRoomPlane, planeRanker } from './precedence';
import type {
	CarrierEdge,
	CarrierMaterial,
	HorizontalSurfaceRef,
	PhysicalSurface,
	RoomCover,
	SurfaceEvaluation,
	SurfaceOwner,
	SurfacePiece,
} from './types';

export type EvaluatedInput = {
	readonly surfaces: readonly PhysicalSurface[];
	readonly region?: CompiledRegion;
	readonly cover?: RoomCover;
	readonly digest?: string;
};

function surface(
	owner: SurfaceOwner,
	ref: HorizontalSurfaceRef,
	facing: PhysicalSurface['facing'],
	pieces: readonly SurfacePiece[],
	formKey?: string,
): PhysicalSurface[] {
	if (!pieces.length) return [];
	const digest = createGenerationDigest({ countBuild: false });
	digest.add(owner.kind);
	digest.add(owner.id);
	digest.add(owner.floorId);
	digest.add(facing);
	digest.add(JSON.stringify(ref));
	for (const { ring, evaluation } of pieces) {
		digest.add(JSON.stringify(evaluation));
		digest.addNumber(ring.length);
		for (const [x, z] of ring) {
			digest.addNumber(x);
			digest.addNumber(z);
		}
	}
	if (formKey !== undefined) digest.add(formKey);
	return [{ owner, ref, facing, pieces, digest: digest.finish() }];
}

type Context = {
	readonly planes: readonly RoomPlane[];
	readonly carriers: readonly Carrier[];
	readonly openings: readonly VoidInput[];
};

export function surfaceEvaluator({ planes, carriers, openings }: Context) {
	const materials = new Map<Carrier, CarrierMaterial>();
	function material(carrier: Carrier, uncut = false): CarrierMaterial {
		const region = carrier.region;
		if (!carrier.flat || uncut || !openings.length)
			return region.material ?? evaluateCarrierMaterial(region);
		const retained = materials.get(carrier);
		if (retained) return retained;
		const targets = openings.filter(({ source }) => source.cuts.includes(region.regionId));
		const computed = targets.length
			? evaluateCarrierMaterial(
					region,
					targets.map(({ source }) => source),
				)
			: (region.material ?? evaluateCarrierMaterial(region));
		materials.set(carrier, computed);
		return computed;
	}

	const rank = planeRanker(planes);
	const planeResults = new Map<RoomPlane, ReturnType<typeof exposedPlane>>();
	function roomPlane(plane: RoomPlane) {
		const retained = planeResults.get(plane);
		if (retained) return retained;
		const result = exposedPlane(
			plane,
			planes,
			carriers.filter((carrier) => meets(carrier, plane)),
			openings.filter((opening) => meets(plane, opening)),
			material,
			rank,
		);
		planeResults.set(plane, result);
		return result;
	}

	const claims = new Map<RoomPlane, boolean>();
	function claimsPlane(plane: RoomPlane): boolean {
		const retained = claims.get(plane);
		if (retained !== undefined) return retained;
		const eligible = carriers.filter((carrier) => claimCandidate(plane, carrier));
		// SP3 — a floor-backed Space's floor is its own carrier's outline, so it
		// claims by construction; no floating-point partition equality is asked.
		const followed = plane.kind === 'floor' ? plane.room.floorRegionId : undefined;
		const covered =
			(followed !== undefined && eligible.some(({ region }) => region.regionId === followed)) ||
			(eligible.length > 0 &&
				subtractRings(
					plane.rings,
					eligible.flatMap((carrier) => material(carrier, true).pieces),
				).length === 0);
		claims.set(plane, covered);
		return covered;
	}

	function evaluateRoom(plane: RoomPlane): EvaluatedInput {
		const current = roomPlane(plane);
		const owner = ownerFor(plane.room);
		const facing = plane.kind === 'floor' ? 'up' : 'down';
		const evaluation = { kind: 'flat', elevation: plane.y } as const;
		const intact =
			current.rings.length === plane.rings.length &&
			current.rings.every((ring, i) => ring === plane.rings[i]);
		const visible = intact && current.rings.length ? [plane.outline] : current.rings;
		const surfaces = surface(
			owner,
			{ kind: plane.kind === 'floor' ? 'room-floor' : 'room-lid', roomId: owner.id },
			facing,
			visible.map((ring) => ({ ring, evaluation })),
		);
		if (plane.soffit && current.rings.length) {
			const lids = planes.filter(
				(lid) =>
					lid.kind === 'lid' &&
					lid.room.floorElevation < plane.y - EPSILON &&
					coincident(plane.y, lid.y) &&
					planMeets(plane, lid),
			);
			const soffit = subtractRings(
				current.rings,
				lids.flatMap((lid) => roomPlane(lid).rings),
			);
			surfaces.push(
				...surface(
					owner,
					{ kind: 'room-soffit', roomId: owner.id },
					'down',
					soffit.map((ring) => ({ ring, evaluation })),
				),
			);
		}
		return { surfaces, cover: current.cover };
	}

	function evaluateFlat(carrier: Carrier): EvaluatedInput {
		const region = carrier.region;
		const owner: SurfaceOwner = { kind: 'region', id: region.regionId, floorId: region.floorId };
		const base = material(carrier);
		const neighbors = carriers.filter(
			(other) => other !== carrier && other.flat && meets(carrier, other),
		);
		const surfaces: PhysicalSurface[] = [];
		let hasCarrierContact = false;

		for (const face of ['top', 'underside'] as const) {
			const up = face === 'top';
			const y = up ? region.topY : region.bottomY;
			const opposite = neighbors.filter((other) => coincident(y, up ? other.bottom : other.top));
			const exposed = subtractRings(
				base.pieces,
				opposite.flatMap((other) => material(other).pieces),
			);
			hasCarrierContact ||=
				exposed.length !== base.pieces.length ||
				exposed.some((ring, index) => ring !== base.pieces[index]);
			const evaluation = { kind: 'flat', elevation: y } as const;
			const publish = (ref: HorizontalSurfaceRef, rings: typeof exposed) =>
				surfaces.push(
					...surface(
						owner,
						ref,
						up ? 'up' : 'down',
						rings.map((ring) => ({ ring, evaluation })),
					),
				);
			const eligible = planes.filter(
				(plane) =>
					plane.kind === (up ? 'floor' : 'lid') &&
					claimCandidate(plane, carrier) &&
					claimsPlane(plane),
			);
			for (const plane of eligible) {
				const owners = planes.filter(
					(other) =>
						other.kind === plane.kind &&
						coincident(plane.y, other.y) &&
						planMeets(plane, other) &&
						claimsPlane(other),
				);
				const partition = ownsRoomPlane(plane, owners, rank);
				const rings = intersectRings(exposed, partition);
				publish({ kind: up ? 'room-floor' : 'room-lid', roomId: plane.room.roomId }, rings);
			}
			// Remove the covered outline union in its own right. A change to a
			// contained Room cannot introduce seams in the carrier's outer strip.
			const outermost = eligible.filter(
				(plane) =>
					!eligible.some(
						(other) =>
							other !== plane &&
							polygonContainsPolygon(other.outline, plane.outline) &&
							!polygonContainsPolygon(plane.outline, other.outline),
					),
			);
			publish(
				regionRef(region, face),
				subtractRings(
					exposed,
					outermost.flatMap(({ rings }) => rings),
				),
			);
		}

		const edges = exposedCarrierEdges(
			region,
			base.edges,
			neighbors.flatMap((other) => material(other).edges),
		);
		hasCarrierContact ||= edges !== base.edges;
		const materialWithExposure = edges === base.edges ? base : { ...base, edges };
		const faces = surfaces.flatMap((entry) => {
			const outline = base.outline;
			const uncut =
				entry.ref.kind === 'region-face' &&
				outline &&
				entry.pieces.length === base.pieces.length &&
				entry.pieces.every(({ ring }, i) => ring === base.pieces[i]);
			return uncut
				? [flatFace(entry, { ring: outline, evaluation: entry.pieces[0]!.evaluation })]
				: entry.pieces.map((piece) => flatFace(entry, piece));
		});
		faces.push(...edges.map(edgeFace));
		const digest = createGenerationDigest({ countBuild: false });
		digest.add(JSON.stringify(materialWithExposure));
		for (const entry of surfaces) digest.add(entry.digest);
		const key = digest.finish();
		return {
			surfaces,
			region: {
				...region,
				material: materialWithExposure,
				faces,
				surfaceKey: key,
				hasCarrierContact,
			},
			digest: key,
		};
	}

	function evaluateSloped(carrier: Carrier): EvaluatedInput {
		const region = carrier.region;
		const owner: SurfaceOwner = { kind: 'region', id: region.regionId, floorId: region.floorId };
		const surfaces: PhysicalSurface[] = [];
		for (const face of ['top', 'underside'] as const) {
			const evaluation: SurfaceEvaluation = {
				kind: 'region-form',
				regionId: region.regionId,
				face,
			};
			// These are the existing form compiler's maximal planar faces, with
			// its ridge crossings and exact authored profile evaluation.
			const pieces = region.faces
				.filter(({ surface }) => surface === face)
				.map(({ polygon }) => {
					const ring = polygon.map(([x, , z]): [number, number] => [x, z]);
					return { ring: face === 'top' ? ring.reverse() : ring, evaluation };
				});
			surfaces.push(
				...surface(
					owner,
					regionRef(region, face),
					face === 'top' ? 'up' : 'down',
					pieces,
					region.cacheKey,
				),
			);
		}
		return {
			surfaces,
			region: region.material ? region : { ...region, material: material(carrier) },
		};
	}

	return (input: Exclude<SurfaceInput, VoidInput>): EvaluatedInput => {
		countWork('surface-stage:evaluated');
		countWork(
			`surface-stage:evaluated:${input.kind === 'carrier' ? input.region.floorId : input.room.floorId}`,
		);
		if (input.kind !== 'carrier') return evaluateRoom(input);
		return input.flat ? evaluateFlat(input) : evaluateSloped(input);
	};
}

function claimCandidate(plane: RoomPlane, carrier: Carrier): boolean {
	const up = plane.kind === 'floor';
	return (
		carrier.flat &&
		(!up || carrier.region.role === 'floor') &&
		coincident(plane.y, up ? carrier.top : carrier.bottom) &&
		planMeets(plane, carrier)
	);
}

export function flatFace(
	surface: PhysicalSurface,
	piece: SurfacePiece,
): CompiledRegion['faces'][number] {
	if (piece.evaluation.kind !== 'flat')
		throw new Error('Flat surface piece needs a flat evaluation');
	const y = piece.evaluation.elevation;
	const up = surface.facing === 'up';
	const polygon = piece.ring.map(([x, z]): Vec3 => [x, y, z]);
	return {
		surface: up ? 'top' : 'underside',
		...(surface.ref.kind === 'region-face' ? {} : { ref: surface.ref }),
		polygon: up ? polygon.reverse() : polygon,
		normal: [0, up ? 1 : -1, 0],
	};
}

function edgeFace({
	from,
	to,
	bottom,
	top,
	provenance,
}: CarrierEdge): CompiledRegion['faces'][number] {
	const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
	const length = Math.hypot(dx, dz);
	return {
		surface: 'edge',
		...(provenance.kind === 'void' ? { provenance } : {}),
		polygon: [
			[from[0], bottom, from[1]],
			[from[0], top, from[1]],
			[to[0], top, to[1]],
			[to[0], bottom, to[1]],
		],
		normal: [dz / length, 0, -dx / length],
	};
}
