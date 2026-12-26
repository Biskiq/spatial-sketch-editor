import {
	LAYOUT_GEOMETRY_EPSILON,
	pointInPolygon,
	type CompiledLayoutGeometry,
	type CompiledRoom,
} from '@portfolio/layout-core/geometry';
import {
	layoutSurfaceFaceAnchor,
	regionFootprintSpaceRelation,
	resolveLayoutSurfaceReference,
	wallSideSign,
	type LayoutSurfaceRef,
} from '@portfolio/layout-core/plan';
import {
	isGeographicSky,
	type SceneExposureHold,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import { horizontalDirection, type SkyRadianceMap } from './atmosphere';
import { localSky } from './weather/field';
import {
	cachedGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from './geographic-environment';
import type { SkyColors } from './sky-background';
import { worldEnvironmentLook } from './world-environment';
import type { SkylightPublication } from './skylight/publication.svelte';

type Rgb = readonly [number, number, number];
export type ReflectionAnchor = readonly [number, number, number];
/** Options of `provideWorldReflections`. */
export type WorldReflectionOptions = {
	readonly transfer?: () => boolean;
	readonly exposureHold?: () => SceneExposureHold | undefined;
	readonly previewing?: () => boolean;
	/** Marks of a gesture lie in the World, where the traced picture would cover them. */
	readonly drawnOnly?: () => boolean;
	/** The product on screen while the Sky is dragged; the scope's own Sky is the accepted one. */
	readonly draftSky?: () => GeographicOpticalProduct | null;
	/** The environment hand-off, when the scope's owner created the resolved environment. */
	readonly publication?: SkylightPublication;
	/** Opt-in Stage 3c physical caustic publication for this canvas's G3 stage. */
	readonly caustic?: import('./g4/publication-binding').CausticStageSource;
};
export type ReflectionCategory = 'interior' | 'exterior';
type Recipe =
	| { readonly recipe: 'gallery-light/1'; readonly tint: Rgb }
	| ({ readonly recipe: 'exterior-sky/1'; readonly ground: Rgb } & SkyColors)
	| {
			readonly recipe: 'exterior-sky/2';
			readonly field: SkyRadianceMap;
			readonly storageExponent: number;
	  };

export type WorldReflectionSource = Recipe & { readonly key: string };

function source<T extends Recipe>(
	recipe: T,
	key = JSON.stringify(recipe),
): T & { readonly key: string } {
	return { ...recipe, key };
}

export function worldReflectionSources(
	sky: SceneSkySource | null,
	_hold?: SceneExposureHold,
	options?: { readonly allowSyncGeographic?: boolean; origin?: readonly [number, number, number] },
) {
	if (sky === null) return null;
	const origin = options?.origin;
	const spatial = (field: SkyRadianceMap) =>
		origin && field.weather
			? { ...field, sample: (d: readonly [number, number, number]) => localSky(field, d, origin) }
			: field;
	if (isGeographicSky(sky) && options?.allowSyncGeographic === false) {
		const product = cachedGeographicOpticalProduct(sky, 'full');
		if (product === undefined) return null;
		const horizon = product.field.sample(horizontalDirection(0, 0, product.frame));
		const tint = (channel: number) => 0.9 + 0.1 * Math.min(1, Math.max(0, channel));
		return {
			interior: source({
				recipe: 'gallery-light/1',
				tint: [tint(horizon[0]), tint(horizon[1]), tint(horizon[2])],
			}),
			exterior: source(
				{
					recipe: 'exterior-sky/2',
					field: spatial(product.field),
					storageExponent: product.storageExponent,
				},
				`exterior-sky/2|${product.opticalKey}${origin ? '@' + origin.join(',') : ''}`,
			),
		};
	}
	const look = worldEnvironmentLook(sky);
	if (look === null) return null;
	const { horizon, zenith, ground, glow } = look;
	const tint = (channel: number) => 0.9 + 0.1 * Math.min(1, Math.max(0, channel));
	if (look.kind === 'geographic') {
		return {
			interior: source({
				recipe: 'gallery-light/1',
				tint: [tint(horizon[0]), tint(horizon[1]), tint(horizon[2])],
			}),
			exterior: source(
				{
					recipe: 'exterior-sky/2',
					field: spatial(look.field),
					storageExponent: look.storageExponent,
				},
				`exterior-sky/2|${look.opticalKey}${origin ? '@' + origin.join(',') : ''}`,
			),
		};
	}
	return {
		interior: source({
			recipe: 'gallery-light/1',
			tint: [tint(horizon[0]), tint(horizon[1]), tint(horizon[2])],
		}),
		exterior: source({
			recipe: 'exterior-sky/1',
			zenith,
			horizon,
			ground,
			glow: glow?.strength ? glow : null,
		}),
	};
}

const EPSILON = LAYOUT_GEOMETRY_EPSILON;

function closed(room: CompiledRoom): boolean {
	return (
		room.overhead === 'closed' &&
		(room.cover === undefined || room.cover === 'closed') &&
		!room.openSides?.length &&
		room.floorPolygon.length >= 3 &&
		room.ceilingPolygon.length >= 3 &&
		room.ceilingElevation > room.floorElevation
	);
}

function onBoundary(point: [number, number], polygon: CompiledRoom['floorPolygon']): boolean {
	return polygon.some(([x, z], index) => {
		const [endX, endZ] = polygon[(index + 1) % polygon.length]!;
		const dx = endX - x;
		const dz = endZ - z;
		const length = Math.hypot(dx, dz);
		if (length <= EPSILON) return Math.hypot(point[0] - x, point[1] - z) <= EPSILON;
		const station = ((point[0] - x) * dx + (point[1] - z) * dz) / length;
		return (
			station >= -EPSILON &&
			station <= length + EPSILON &&
			Math.abs((point[0] - x) * dz - (point[1] - z) * dx) <= EPSILON * length
		);
	});
}

/** Room bounds and elevations are the compiler's merged World readings. */
export function reflectionAt(
	layout: CompiledLayoutGeometry | null,
	[x, y, z]: ReflectionAnchor,
	membership?: ReadonlySet<string>,
): ReflectionCategory | null {
	let ambiguous = false;
	for (const room of layout?.rooms ?? []) {
		if (!closed(room) || y < room.floorElevation - EPSILON || y > room.ceilingElevation + EPSILON)
			continue;
		if (
			x < room.bounds2.min[0] - EPSILON ||
			x > room.bounds2.max[0] + EPSILON ||
			z < room.bounds2.min[1] - EPSILON ||
			z > room.bounds2.max[1] + EPSILON
		)
			continue;
		const point: [number, number] = [x, z];
		const edge = onBoundary(point, room.floorPolygon);
		if (!edge && !pointInPolygon(point, room.floorPolygon)) continue;
		const between = y > room.floorElevation + EPSILON && y < room.ceilingElevation - EPSILON;
		if ((!edge && between) || membership?.has(room.roomId)) return 'interior';
		ambiguous = true;
	}
	return ambiguous ? null : 'exterior';
}

type RoomReading = { readonly roomId: string; readonly category: ReflectionCategory };

/**
 * The compiled Room a surface's own reading belongs to, when it has one.
 * LF3 admits a surface to a local capture by Room identity, so this is the same
 * boundary walk P5 uses, with the owner kept rather than reduced to a category.
 */
export function reflectionRoomForSurface(
	layout: CompiledLayoutGeometry,
	surface: LayoutSurfaceRef,
): RoomReading | null {
	if (surface.kind === 'room-floor' || surface.kind === 'room-lid') {
		const room = layout.rooms.find((candidate) => candidate.roomId === surface.roomId);
		if (!room || resolveLayoutSurfaceReference(layout, surface).kind !== 'resolved') return null;
		return { roomId: room.roomId, category: closed(room) ? 'interior' : 'exterior' };
	}
	if (surface.kind === 'wall-side') {
		const wall = layout.walls.find((candidate) => candidate.wallId === surface.wallId);
		if (!wall || wall.samples.length < 2) return null;
		const first = wall.samples[0]!;
		const next = wall.samples[1]!;
		const sign = wallSideSign(surface.side);
		for (const room of layout.rooms) {
			if (!closed(room) || room.floorId !== wall.floorId) continue;
			const use = room.walls.find((candidate) => candidate.segmentId === surface.wallId);
			if (!use) continue;
			const [start, end] = use.samples;
			const last = use.samples.at(-1);
			if (!start || !end || !last) continue;
			const distance = ([x, z]: readonly [number, number]) =>
				Math.hypot(x - first.point[0], z - first.point[1]);
			const startDistance = distance(start.point);
			const endDistance = distance(last.point);
			const aligned =
				Math.abs(startDistance - endDistance) > EPSILON
					? endDistance - startDistance
					: next.tangent[0] * start.tangent[0] + next.tangent[1] * start.tangent[1];
			if (aligned * sign > 0) return { roomId: room.roomId, category: 'interior' };
		}
		return null;
	}
	const region = regionReflection(layout, surface);
	if (region === null || region.category !== 'interior' || region.roomId === '') return null;
	return region;
}

/** The unique closed Room owning a point, for a point-receiver selection. */
export function reflectionRoomAt(
	layout: CompiledLayoutGeometry | null,
	[x, y, z]: ReflectionAnchor,
): string | null {
	const matches: string[] = [];
	for (const room of layout?.rooms ?? []) {
		if (!closed(room) || y < room.floorElevation - EPSILON || y > room.ceilingElevation + EPSILON)
			continue;
		if (
			x < room.bounds2.min[0] - EPSILON ||
			x > room.bounds2.max[0] + EPSILON ||
			z < room.bounds2.min[1] - EPSILON ||
			z > room.bounds2.max[1] + EPSILON
		)
			continue;
		const point: [number, number] = [x, z];
		const edge = onBoundary(point, room.floorPolygon);
		if (!edge && !pointInPolygon(point, room.floorPolygon)) continue;
		if (edge || (y > room.floorElevation + EPSILON && y < room.ceilingElevation - EPSILON))
			matches.push(room.roomId);
	}
	return matches.length === 1 ? matches[0]! : null;
}

function regionReflection(
	layout: CompiledLayoutGeometry,
	surface: Extract<LayoutSurfaceRef, { kind: 'region-face' }>,
): RoomReading | null {
	const region = layout.regions.find((candidate) => candidate.regionId === surface.regionId);
	const resolved = resolveLayoutSurfaceReference(layout, surface);
	if (!region || resolved.kind !== 'resolved') return null;
	const rooms = layout.rooms.filter(closed).map((room) => ({
		room,
		relation: regionFootprintSpaceRelation(room.floorPolygon, region.footprint),
	}));
	let selection: ReflectionCategory | undefined;
	let owner: string | null = null;
	for (const face of resolved.faces) {
		const anchor = layoutSurfaceFaceAnchor(face);
		if (anchor === null) return null;
		const roomsAtHeight = rooms.filter(
			({ room }) =>
				anchor[1] >= room.floorElevation - EPSILON && anchor[1] <= room.ceilingElevation + EPSILON,
		);
		if (roomsAtHeight.some(({ relation }) => relation === 'spans')) return null;
		const members = roomsAtHeight.filter(({ relation }) => relation === 'inside');
		if (members.length > 1) return null;
		const membership = new Set(members.map(({ room }) => room.roomId));
		const category = reflectionAt(layout, anchor, membership);
		if (category === null || (selection !== undefined && selection !== category)) return null;
		selection = category;
		owner = members.length === 1 ? members[0]!.room.roomId : null;
	}
	return selection === undefined ? null : { roomId: owner ?? '', category: selection };
}

/** Use compiled face/room identity for boundaries and unanimous Region face readings. */
export function reflectionForSurface(
	layout: CompiledLayoutGeometry,
	surface: LayoutSurfaceRef,
): ReflectionCategory | null {
	if (surface.kind === 'room-floor' || surface.kind === 'room-lid') {
		const room = layout.rooms.find((candidate) => candidate.roomId === surface.roomId);
		if (!room || resolveLayoutSurfaceReference(layout, surface).kind !== 'resolved') return null;
		return closed(room) ? 'interior' : 'exterior';
	}
	if (surface.kind === 'wall-side') {
		const wall = layout.walls.find((candidate) => candidate.wallId === surface.wallId);
		if (!wall || wall.samples.length < 2) return null;
		// Compiled Room wall samples follow the Room's oriented boundary walk.
		// Its inside faces are left of that walk, as in the Layout surface resolver.
		const first = wall.samples[0]!;
		const next = wall.samples[1]!;
		const sign = wallSideSign(surface.side);
		for (const room of layout.rooms) {
			if (!closed(room) || room.floorId !== wall.floorId) continue;
			const use = room.walls.find((candidate) => candidate.segmentId === surface.wallId);
			if (!use) continue;
			const [start, end] = use.samples;
			const last = use.samples.at(-1);
			if (!start || !end || !last) continue;
			const distance = ([x, z]: readonly [number, number]) =>
				Math.hypot(x - first.point[0], z - first.point[1]);
			const startDistance = distance(start.point);
			const endDistance = distance(last.point);
			const aligned =
				Math.abs(startDistance - endDistance) > EPSILON
					? endDistance - startDistance
					: next.tangent[0] * start.tangent[0] + next.tangent[1] * start.tangent[1];
			if (aligned * sign > 0) return 'interior';
		}
		return reflectionAt(layout, wallFaceAnchor(wall, sign));
	}
	return regionReflection(layout, surface)?.category ?? null;
}

function wallFaceAnchor(
	wall: CompiledLayoutGeometry['walls'][number],
	sign: number,
): ReflectionAnchor {
	const middle = wall.samples[Math.floor((wall.samples.length - 1) / 2)]!;
	const after = wall.samples[Math.floor((wall.samples.length - 1) / 2) + 1]!;
	return [
		(middle.point[0] + after.point[0]) / 2 + (middle.normal[0] * sign * wall.thickness) / 2,
		(wall.bounds3.min[1] + wall.bounds3.max[1]) / 2,
		(middle.point[1] + after.point[1]) / 2 + (middle.normal[1] * sign * wall.thickness) / 2,
	];
}

/**
 * One World point standing for a surface receiver. E2 reflections evaluate the
 * cloud layer from here, so a reflected cloud belongs to the receiver, not to
 * whichever camera is looking at it.
 */
export function reflectionAnchorForSurface(
	layout: CompiledLayoutGeometry,
	surface: LayoutSurfaceRef,
): ReflectionAnchor | null {
	if (surface.kind === 'room-floor' || surface.kind === 'room-lid') {
		const room = layout.rooms.find((candidate) => candidate.roomId === surface.roomId);
		if (!room) return null;
		return [
			(room.bounds2.min[0] + room.bounds2.max[0]) / 2,
			surface.kind === 'room-floor' ? room.floorElevation : room.ceilingElevation,
			(room.bounds2.min[1] + room.bounds2.max[1]) / 2,
		];
	}
	if (surface.kind === 'wall-side') {
		const wall = layout.walls.find((candidate) => candidate.wallId === surface.wallId);
		return wall && wall.samples.length >= 2
			? wallFaceAnchor(wall, wallSideSign(surface.side))
			: null;
	}
	const resolved = resolveLayoutSurfaceReference(layout, surface);
	if (resolved.kind !== 'resolved') return null;
	const anchors = resolved.faces.map(layoutSurfaceFaceAnchor).filter((a) => a !== null);
	if (anchors.length === 0) return null;
	const mean = (i: number) => anchors.reduce((s, a) => s + a[i]!, 0) / anchors.length;
	return [mean(0), mean(1), mean(2)];
}
