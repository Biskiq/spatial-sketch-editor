import { registerOpticalStandIn } from './optics/identity';
/**
 * Small, dependency-free entry helpers for the retaining Scene model
 * representation: placement, fallback ownership, source identity and the two
 * Glow facts that must live outside the drawn style.
 *
 * Everything here is structural so the representation keeps its internal Entry
 * type private; no helper reads a name, a role or a neighbour to decide a fact.
 */
import { Group, Mesh, type Object3D } from 'three';
import type { GeometryLease, GeometryStore } from './resources/geometry-store';
import type { MaterialDescriptor } from './resources/material-descriptor';
import type { MaterialLease } from './resources/material-store';
import type { SceneModelGlow, SceneModelItem } from './resources/scene-render-item';

type Fallback = {
	readonly key: string;
	readonly group: Object3D;
	readonly materials: readonly MaterialLease[];
	readonly geometries: readonly GeometryLease[];
};

type GlowEntry = {
	readonly item: SceneModelItem;
	glowValue: string;
	glowIssue: string | undefined;
	realization: { setGlow(linear: readonly [number, number, number]): void } | null;
};

/** The exact linear emission as comparable text; identity lives in the style key. */
export function glowValueOf(item: SceneModelItem): string {
	return item.glow === undefined ? '-' : item.glow.linear.join(',');
}

/**
 * The realization input for a Glow. The value is carried here for acquisition;
 * after that the same owner is updated in place by `applyGlowEdit`.
 */
export function glowRealization(
	item: SceneModelItem,
	refuse: (reason: string) => void,
	bound: () => void,
): {
	glow?: SceneModelGlow;
	onGlowRefused: (reason: string) => void;
	onGlowBound: () => void;
} {
	return {
		...(item.glow === undefined ? {} : { glow: item.glow }),
		onGlowRefused: refuse,
		onGlowBound: bound,
	};
}

/**
 * A value-only Glow edit. The owner (style) is unchanged, so the drawn instance
 * writes one uniform: no presentation, material, texture or pipeline is rebuilt.
 * A changed owner is presented instead, which acquires and binds the new one.
 */
export function applyGlowEdit(
	entry: GlowEntry,
	before: SceneModelItem,
	item: SceneModelItem,
): boolean {
	const next = glowValueOf(item);
	if (entry.glowValue === next) return false;
	const sameOwner = before.glow?.identity === item.glow?.identity;
	entry.glowValue = next;
	if (sameOwner && item.glow !== undefined && entry.realization !== null) {
		entry.realization.setGlow(item.glow.linear);
	}
	return true;
}

/** A refused receiver stays on the public state, across loading and drawn states. */
export function stateWithGlowIssue<T extends { readonly glowIssue?: string }>(
	state: T,
	issue: string | undefined,
): T {
	return issue === undefined ? state : ({ ...state, glowIssue: issue } as T);
}

export function placeEntry(entry: { readonly placement: Object3D }, item: SceneModelItem): void {
	entry.placement.position.set(...item.transform.position);
	entry.placement.rotation.set(...item.transform.rotation);
	entry.placement.scale.set(...item.transform.scale);
	entry.placement.visible = item.visible;
}

export function releaseFallbackEntry(entry: { fallback: Fallback | null }): void {
	const fallback = entry.fallback;
	if (fallback === null) return;
	entry.fallback = null;
	fallback.group.removeFromParent();
	for (const lease of fallback.materials) lease.release();
	for (const lease of fallback.geometries) lease.release();
}

/** Acquire the simple-geometry picture that stands in while no GLB is drawn. */
export function buildFallbackEntry(
	entry: {
		readonly item: SceneModelItem;
		readonly presentation: Object3D;
		fallback: Fallback | null;
	},
	geometry: GeometryStore,
	acquireMaterial: (material: MaterialDescriptor) => MaterialLease,
): void {
	const { fallback } = entry.item;
	const group = new Group();
	group.name = `SceneModelFallback:${entry.item.id}`;
	registerOpticalStandIn(group);
	const geometries: GeometryLease[] = [];
	const materials: MaterialLease[] = [];
	for (const part of fallback.parts) {
		const geometryLease = geometry.acquire(part.geometry);
		const material = acquireMaterial(part.material);
		geometries.push(geometryLease);
		materials.push(material);
		const mesh = new Mesh(geometryLease.geometry, material.material);
		mesh.position.set(...part.position);
		mesh.rotation.set(...part.rotation);
		mesh.scale.set(...part.geometryScale);
		mesh.castShadow = fallback.castShadow;
		mesh.receiveShadow = fallback.receiveShadow;
		group.add(mesh);
	}
	entry.presentation.add(group);
	entry.fallback = { key: entry.item.fallbackKey, group, geometries, materials };
}

export function sourceOfEntry(
	item: SceneModelItem,
	context: { readonly urls?: ReadonlyMap<string, string> | null },
): { key: string; url: string | null } {
	const url = context.urls?.get(item.assetId) ?? item.catalogueUrl;
	return { key: `${item.sourceKey}|${url ?? '-'}`, url };
}
