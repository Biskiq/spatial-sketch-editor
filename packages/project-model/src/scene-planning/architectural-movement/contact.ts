/**
 * Per-root contact for qualified carry (§6.10): a contact plane and up to two
 * X/Z footprints that bracket the root's true contact.
 *
 * - The **inner** footprint lies inside the true contact, so meeting a support
 *   with it proves contact.
 * - The **outer** footprint contains the true contact, so missing a support
 *   with it proves no contact.
 *
 * Only an upright box is exact. Every other shape is a named approximation;
 * nothing here samples a mesh or guesses a base.
 */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { evaluateSceneForm } from '../../form';
import type { SceneEntity } from '../../scene';
import { sceneRootContactMinY } from '../region-contact';

export type MovementVec3 = readonly [number, number, number];
export type MovementBounds = {
	readonly min: MovementVec3;
	readonly max: MovementVec3;
};

/** Host facts a pure planner cannot read itself, each optional. */
export type ArchitecturalMovementHost = {
	readonly assemblyBounds?: (
		entity: import('../../object-definition').SceneAssemblyEntity,
	) => MovementBounds | null;
	/**
	 * An approved model resource's local, unscaled facts: its verified
	 * `contactMinY` (or `null` when unverified) and its bounds.
	 */
	readonly modelResource?: (entity: SceneEntity) => {
		readonly contactMinY: number | null;
		readonly bounds: MovementBounds;
	} | null;
	/**
	 * An admitted ceiling fixture: the local Y of its top plane and, when known,
	 * its canopy as a local X/Z ring. Any other root is not a fixture.
	 */
	readonly ceilingFixture?: (entity: SceneEntity) => {
		readonly top: number;
		readonly canopy: readonly LayoutVec2[] | null;
	} | null;
	/** The Wall an artwork hangs on by the existing hanging predicate, else `null`. */
	readonly artworkHostWallId?: (entity: SceneEntity) => string | null;
};

/** A face a root offers to roots resting on it: its top plane and outer top footprint. */
export type RootTop = { readonly plane: number; readonly outer: LayoutVec2[] };

export type RootContact =
	/** A free Light keeps its position. */
	| { readonly kind: 'free' }
	/** Wall-hosted artwork follows its host Wall; `null` when it hangs on none. */
	| {
			readonly kind: 'wall';
			readonly wallId: string | null;
			readonly bounds: MovementBounds;
	  }
	/** No analytic or verified contact plane. */
	| { readonly kind: 'unknown'; readonly bounds: MovementBounds }
	| {
			/** `resting` meets up-facing supports; `overhead` meets down-facing ones. */
			readonly kind: 'resting' | 'overhead';
			readonly plane: number;
			/** Proves contact; `null` when nothing is known to lie inside it. */
			readonly inner: LayoutVec2[] | null;
			/** Bounds contact; a single point for a sphere's tangent. */
			readonly outer: LayoutVec2[];
			readonly point: boolean;
			readonly bounds: MovementBounds;
			readonly top: RootTop | null;
	  };

const UPRIGHT_TOLERANCE = 1e-9;
const POLYGON_SIDES = 32;

function isUpright(rotation: readonly number[]): boolean {
	return (
		rotation.length === 3 &&
		rotation.every((value) => Number.isFinite(value)) &&
		Math.abs(rotation[0]!) <= UPRIGHT_TOLERANCE &&
		Math.abs(rotation[2]!) <= UPRIGHT_TOLERANCE
	);
}

function scaleOf(entity: SceneEntity): number {
	if (entity.kind === 'form' || entity.kind === 'artwork') return 1;
	const scale = entity.scale;
	return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/** Local X/Z (already scaled) to world X/Z under the root's yaw. */
function placer(entity: SceneEntity): (local: readonly [number, number]) => LayoutVec2 {
	const yaw = entity.rotation[1] ?? 0;
	const cos = Math.cos(yaw);
	const sin = Math.sin(yaw);
	const [px, , pz] = entity.position;
	return ([x, z]) => [px + x * cos + z * sin, pz - x * sin + z * cos];
}

function rectangle(halfX: number, halfZ: number): [number, number][] {
	return [
		[-halfX, -halfZ],
		[halfX, -halfZ],
		[halfX, halfZ],
		[-halfX, halfZ],
	];
}

function regularPolygon(radius: number): [number, number][] {
	return Array.from({ length: POLYGON_SIDES }, (_, index) => {
		const angle = (2 * Math.PI * index) / POLYGON_SIDES;
		return [radius * Math.cos(angle), radius * Math.sin(angle)];
	});
}

function boundsOfWorld(ring: readonly LayoutVec2[], bottom: number, top: number): MovementBounds {
	let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const [x, z] of ring) {
		x0 = Math.min(x0, x);
		z0 = Math.min(z0, z);
		x1 = Math.max(x1, x);
		z1 = Math.max(z1, z);
	}
	return { min: [x0, bottom, z0], max: [x1, top, z1] };
}

/** A conservative world box: the sphere around the pivot through the farthest local corner. */
function sphereBounds(entity: SceneEntity, local: MovementBounds, scale: number): MovementBounds {
	let radius = 0;
	for (const x of [local.min[0], local.max[0]]) {
		for (const y of [local.min[1], local.max[1]]) {
			for (const z of [local.min[2], local.max[2]]) radius = Math.max(radius, Math.hypot(x, y, z));
		}
	}
	const r = radius * scale;
	const [px, py, pz] = entity.position;
	return { min: [px - r, py - r, pz - r], max: [px + r, py + r, pz + r] };
}

function localBoundsOf(
	entity: SceneEntity,
	host: ArchitecturalMovementHost,
): MovementBounds | null {
	switch (entity.kind) {
		case 'assembly':
			return host.assemblyBounds?.(entity) ?? null;
		case 'primitive': {
			const d = entity.dimensions as Record<string, number>;
			if (entity.primitive === 'box') {
				return {
					min: [-d.width! / 2, -d.height! / 2, -d.depth! / 2],
					max: [d.width! / 2, d.height! / 2, d.depth! / 2],
				};
			}
			if (entity.primitive === 'cylinder') {
				const r = d.radius! / Math.cos(Math.PI / POLYGON_SIDES);
				return { min: [-r, -d.height! / 2, -r], max: [r, d.height! / 2, r] };
			}
			if (entity.primitive === 'sphere') {
				return {
					min: [-d.radius!, -d.radius!, -d.radius!],
					max: [d.radius!, d.radius!, d.radius!],
				};
			}
			return {
				min: [-d.width! / 2, -d.height! / 2, 0],
				max: [d.width! / 2, d.height! / 2, 0],
			};
		}
		case 'form': {
			try {
				return evaluateSceneForm(entity.form).bounds;
			} catch {
				return null;
			}
		}
		case 'model':
			return host.modelResource?.(entity)?.bounds ?? null;
		case 'artwork':
			return {
				min: [-entity.widthMeters / 2, -entity.widthMeters / 2, -0.1],
				max: [entity.widthMeters / 2, entity.widthMeters / 2, 0.1],
			};
		case 'light':
			return null;
	}
}

/** A root's local X/Z bounds as a world rectangle under its yaw. */
function boundsRectangle(
	local: MovementBounds,
	scale: number,
	place: (local: readonly [number, number]) => LayoutVec2,
): LayoutVec2[] {
	return [
		place([local.min[0] * scale, local.min[2] * scale]),
		place([local.max[0] * scale, local.min[2] * scale]),
		place([local.max[0] * scale, local.max[2] * scale]),
		place([local.min[0] * scale, local.max[2] * scale]),
	];
}

/** The world bounds of an upright root from its local bounds. */
function uprightBounds(entity: SceneEntity, local: MovementBounds, scale: number): MovementBounds {
	const ring = boundsRectangle(local, scale, placer(entity));
	return boundsOfWorld(
		ring,
		entity.position[1] + local.min[1] * scale,
		entity.position[1] + local.max[1] * scale,
	);
}

function worldBounds(
	entity: SceneEntity,
	local: MovementBounds | null,
	scale: number,
): MovementBounds {
	const [px, py, pz] = entity.position;
	if (local === null) return { min: [px, py, pz], max: [px, py, pz] };
	return isUpright(entity.rotation)
		? uprightBounds(entity, local, scale)
		: sphereBounds(entity, local, scale);
}

/** Classify one root's contact by the §6.10 table. */
export function rootContactOf(entity: SceneEntity, host: ArchitecturalMovementHost): RootContact {
	if (entity.kind === 'light') return { kind: 'free' };
	const scale = scaleOf(entity);
	const local = localBoundsOf(entity, host);
	const bounds = worldBounds(entity, local, scale);
	if (entity.kind === 'artwork') {
		return {
			kind: 'wall',
			wallId: host.artworkHostWallId?.(entity) ?? null,
			bounds,
		};
	}
	const upright = isUpright(entity.rotation);
	const place = placer(entity);
	const fixture = upright ? (host.ceilingFixture?.(entity) ?? null) : null;
	if (fixture !== null) {
		const canopy = fixture.canopy?.map(([x, z]) => place([x * scale, z * scale])) ?? null;
		const outer = canopy ?? (local === null ? null : boundsRectangle(local, scale, place));
		if (outer === null) return { kind: 'unknown', bounds };
		return {
			kind: 'overhead',
			plane: entity.position[1] + fixture.top * scale,
			inner: canopy,
			outer,
			point: false,
			bounds,
			top: null,
		};
	}

	const resource = entity.kind === 'model' ? (host.modelResource?.(entity) ?? null) : null;
	const contact = sceneRootContactMinY(
		entity,
		entity.kind === 'assembly' ? (local?.min[1] ?? null) : (resource?.contactMinY ?? null),
	);
	if (contact === null || !upright) return { kind: 'unknown', bounds };
	const plane = entity.position[1] + contact * scale;
	const resting = (
		inner: LayoutVec2[] | null,
		outer: LayoutVec2[],
		top: RootTop | null,
		point = false,
	) => ({ kind: 'resting', plane, inner, outer, point, bounds, top }) as const;

	if (entity.kind === 'primitive') {
		const d = entity.dimensions as Record<string, number>;
		const topPlane = entity.position[1] + ((d.height ?? 0) * scale) / 2;
		if (entity.primitive === 'box') {
			const rect = rectangle((d.width! * scale) / 2, (d.depth! * scale) / 2).map(place);
			return resting(rect, rect, { plane: topPlane, outer: rect });
		}
		if (entity.primitive === 'cylinder') {
			const r = d.radius! * scale;
			const inner = regularPolygon(r).map(place);
			const outer = regularPolygon(r / Math.cos(Math.PI / POLYGON_SIDES)).map(place);
			return resting(inner, outer, { plane: topPlane, outer });
		}
		// An upright sphere touches at its tangent point and offers no top face.
		const tangent: LayoutVec2[] = [[entity.position[0], entity.position[2]]];
		return resting(tangent, tangent, null, true);
	}

	if (entity.kind === 'form') {
		const mesh = evaluateSceneForm(entity.form);
		const footprint = mesh.footprint.map(([x, z]) => place([x, z]));
		const top = {
			plane: entity.position[1] + mesh.bounds.max[1],
			outer: footprint,
		};
		// A plan-plane extrusion's base cap is exactly its footprint; an
		// elevation-plane or revolved form has no flat polygonal base cap.
		return entity.form.generator.kind === 'extrude' && entity.form.generator.plane === 'plan'
			? resting(footprint, footprint, top)
			: resting(null, footprint, top);
	}

	// A model with verified contact: local bounds bracket its base, nothing proves it.
	if (local === null) return { kind: 'unknown', bounds };
	const rect = boundsRectangle(local, scale, place);
	return resting(null, rect, {
		plane: entity.position[1] + local.max[1] * scale,
		outer: rect,
	});
}
