/**
 * T2 P6 — stable model-part identity and the admitted cast policy.
 *
 * A loaded GLB is a template; every drawn instance is a clone. A primitive's
 * identity must survive that clone and never depend on display names or
 * traversal order, so the identity is taken from the parser's own associations
 * at load — glTF node, mesh and primitive indices — and stamped on the template
 * mesh's `userData` **before** cloning. `Object3D.copy` deep-copies `userData`,
 * so a drawn mesh can always say which primitive it is.
 *
 * The resolution is one of exactly three states:
 *
 * - `unqualified` — no pinned inventory names this asset. The existing
 *  whole-model behaviour applies unchanged.
 * - `qualified` — the pinned inventory names every primitive of this exact
 *  parse, so a non-caster primitive can be excluded from the emitter's shadow.
 * - `unavailable` — a pinned inventory exists but this parse does not match it
 *  (a missing/duplicate/unidentifiable primitive). The model is marked
 *  unavailable and keeps the existing whole-model behaviour; no partial role map
 *  is ever guessed.
 *
 * The manifest itself is compile-time content, tied to the exact production SHA
 * and proven against the shipped bytes by `fixture-model-parts.test.ts`.
 */
import type { Mesh, Object3D } from 'three';
import {
	type FixtureDrawRole,
	type FixtureModelParts,
	fixtureEmittingParts,
	fixtureModelParts,
} from '$lib/content/fixture-model-parts';

/** The template-mesh `userData` slot a drawn clone carries. */
export const MODEL_PART_USER_DATA_KEY = 'biskiq.modelPart';

/** The glTF identity of one primitive. */
export type ModelPartIdentity = {
	readonly node: number;
	readonly mesh: number;
	readonly primitive: number;
};

/** The canonical key of one primitive identity. */
export function modelPartKey(identity: ModelPartIdentity): string {
	return `${identity.node}:${identity.mesh}:${identity.primitive}`;
}

/**
 * The exact primitive keys a linked Glow emits on, for an admitted receiver.
 *
 * Empty for an asset with no pinned emitting primitive: no primitive is guessed
 * from its shadow role, its material name or its position in the hierarchy.
 */
export function fixtureGlowReceiverKeys(assetId: string): ReadonlySet<string> {
	const emitting = fixtureEmittingParts(assetId) ?? [];
	return new Set(emitting.map((part) => modelPartKey(part)));
}

/** The stamped identity of a template or drawn mesh, or null. */
export function modelPartKeyOf(object: Object3D): string | null {
	const value = (object.userData as Record<string, unknown> | undefined)?.[
		MODEL_PART_USER_DATA_KEY
	];
	return typeof value === 'string' ? value : null;
}

/** The subset of Three's parser associations this module reads. */
export type ModelPartAssociation = {
	readonly nodes?: number;
	readonly meshes?: number;
	readonly primitives?: number;
};

/** The parser's association map, structurally typed so tests can supply one. */
export type ModelPartAssociations = {
	get(object: Object3D): ModelPartAssociation | undefined;
};

/** What one arrived template says about its primitives. */
export type ModelPartResolution =
	| { readonly kind: 'unqualified' }
	| { readonly kind: 'qualified'; readonly roles: ReadonlyMap<string, FixtureDrawRole> }
	| { readonly kind: 'unavailable'; readonly reason: string };

const UNQUALIFIED: ModelPartResolution = { kind: 'unqualified' };

function meshesOfTemplate(root: Object3D): Mesh[] {
	const meshes: Mesh[] = [];
	root.traverse((candidate) => {
		if ((candidate as Mesh).isMesh === true) meshes.push(candidate as Mesh);
	});
	return meshes;
}

/**
 * Stamp every template mesh with its primitive identity and resolve its roles.
 *
 * A node index is read from the nearest ancestor that carries one, because a
 * multi-primitive mesh is a Group whose primitive children name only the mesh
 * and primitive. A single-primitive mesh names all three on itself.
 */
export function extractModelParts(
	root: Object3D,
	associations: ModelPartAssociations,
	assetId: string,
): ModelPartResolution {
	const manifest: FixtureModelParts | undefined = fixtureModelParts(assetId);
	const identities: ModelPartIdentity[] = [];
	let unidentifiable = false;
	for (const mesh of meshesOfTemplate(root)) {
		let meshIndex: number | undefined;
		let primitive: number | undefined;
		let node: number | undefined;
		let current: Object3D | null = mesh;
		while (current !== null) {
			const association = associations.get(current);
			if (association !== undefined) {
				if (meshIndex === undefined && association.meshes !== undefined) {
					meshIndex = association.meshes;
				}
				if (primitive === undefined && association.primitives !== undefined) {
					primitive = association.primitives;
				}
				if (node === undefined && association.nodes !== undefined) node = association.nodes;
			}
			current = current.parent;
		}
		if (meshIndex === undefined || primitive === undefined || node === undefined) {
			unidentifiable = true;
			continue;
		}
		const identity = { node, mesh: meshIndex, primitive };
		(mesh.userData as Record<string, unknown>)[MODEL_PART_USER_DATA_KEY] = modelPartKey(identity);
		identities.push(identity);
	}
	if (manifest === undefined) return UNQUALIFIED;
	if (unidentifiable) return { kind: 'unavailable', reason: 'unidentified-primitive' };

	const keys = new Set(identities.map(modelPartKey));
	if (keys.size !== identities.length)
		return { kind: 'unavailable', reason: 'duplicate-primitive' };
	if (keys.size !== manifest.parts.length) {
		return { kind: 'unavailable', reason: 'part-count-mismatch' };
	}
	const roles = new Map<string, FixtureDrawRole>();
	for (const part of manifest.parts) {
		const key = modelPartKey(part);
		if (!keys.has(key)) return { kind: 'unavailable', reason: `unmatched-role:${key}` };
		if (roles.has(key)) return { kind: 'unavailable', reason: `duplicate-role:${key}` };
		roles.set(key, part.role);
	}
	return { kind: 'qualified', roles };
}
