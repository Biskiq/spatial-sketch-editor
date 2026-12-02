/**
 * T2 P6 — stable pinned primitive identity and the admitted cast policy.
 *
 * A role is decided from the parser's glTF node/mesh/primitive indices at load,
 * stamped on the template mesh before cloning, and read again on the drawn
 * clone. Names and traversal order cannot change it. A pinned inventory that
 * does not match the arrived primitives is unavailable, never partially applied.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import {
	MODEL_PART_USER_DATA_KEY,
	extractModelParts,
	modelPartKey,
	type ModelPartAssociations,
} from '$lib/render/models/model-parts';
import {
	cloneModelHierarchy,
	realizeModel,
} from '$lib/render/models/model-realization';
import { createMaterialStore } from '$lib/render/resources/material-store';

type Part = { node: number; mesh: number; primitive: number };

/**
 * A glTF-shaped template: node group → mesh group → primitive meshes, with the
 * parser associations the loader would write. `parts` names the real primitives.
 */
function template(parts: readonly Part[]): {
	root: Group;
	meshes: Mesh[];
	associations: ModelPartAssociations;
} {
	const root = new Group();
	root.name = 'scene';
	const map = new Map<Object3D, { nodes?: number; meshes?: number; primitives?: number }>();
	const meshes: Mesh[] = [];
	const nodes = new Map<number, Group>();
	const meshGroups = new Map<string, Group>();
	for (const part of parts) {
		let node = nodes.get(part.node);
		if (node === undefined) {
			node = new Group();
			node.name = `display-name-${part.node}`;
			root.add(node);
			nodes.set(part.node, node);
			map.set(node, { nodes: part.node });
		}
		const meshKey = `${part.node}:${part.mesh}`;
		let meshGroup = meshGroups.get(meshKey);
		if (meshGroup === undefined) {
			meshGroup = new Group();
			meshGroup.name = `mesh-name-${part.mesh}`;
			node.add(meshGroup);
			meshGroups.set(meshKey, meshGroup);
			map.set(meshGroup, { meshes: part.mesh });
		}
		const mesh = new Mesh(
			new BoxGeometry(1, 1, 1),
			new MeshStandardMaterial({ color: 0x808080 }),
		);
		mesh.name = `traversal-name-${part.primitive}`;
		meshGroup.add(mesh);
		map.set(mesh, { meshes: part.mesh, primitives: part.primitive });
		meshes.push(mesh);
	}
	return {
		root,
		meshes,
		associations: { get: (object) => map.get(object) },
	};
}

const HANGING: readonly Part[] = [
	{ node: 0, mesh: 0, primitive: 0 },
	{ node: 0, mesh: 0, primitive: 1 },
];
const LANTERN: readonly Part[] = [
	{ node: 0, mesh: 0, primitive: 0 },
	{ node: 0, mesh: 0, primitive: 1 },
	{ node: 0, mesh: 0, primitive: 2 },
];

describe('P6 — pinned part resolution', () => {
	it('stamps every template primitive with its glTF identity, before any clone', () => {
		const { root, meshes, associations } = template(HANGING);
		const resolution = extractModelParts(root, associations, 'fixture-hanging-industrial');
		expect(resolution).toEqual({
			kind: 'qualified',
			roles: new Map([
				[modelPartKey(HANGING[0]!), 'caster'],
				[modelPartKey(HANGING[1]!), 'noncaster'],
			]),
		});
		expect(meshes.map((mesh) => mesh.userData[MODEL_PART_USER_DATA_KEY])).toEqual([
			'0:0:0',
			'0:0:1',
		]);
	});

	it('carries the identity through a clone independently of names and order', () => {
		const { root, meshes, associations } = template(HANGING);
		extractModelParts(root, associations, 'fixture-hanging-industrial');
		// Rename and reorder before cloning: neither is identity.
		meshes[0]!.name = 'glass';
		meshes[1]!.name = 'shade';
		meshes[1]!.parent!.children.reverse();
		const clone = cloneModelHierarchy(root);
		const drawn: Mesh[] = [];
		clone.traverse((candidate) => {
			if ((candidate as Mesh).isMesh) drawn.push(candidate as Mesh);
		});
		expect(drawn.map((mesh) => mesh.userData[MODEL_PART_USER_DATA_KEY])).toEqual(['0:0:1', '0:0:0']);
	});

	it('returns unqualified for an asset without a pinned inventory, still stamping identity', () => {
		const { root, meshes, associations } = template(HANGING);
		expect(extractModelParts(root, associations, 'paris-table-lamp')).toEqual({
			kind: 'unqualified',
		});
		expect(meshes.every((mesh) => typeof mesh.userData[MODEL_PART_USER_DATA_KEY] === 'string')).toBe(
			true,
		);
	});

	it('refuses a pinned inventory with a missing, duplicate or unmatched primitive', () => {
		const missing = template([HANGING[0]!]);
		expect(
			extractModelParts(missing.root, missing.associations, 'fixture-hanging-industrial'),
		).toEqual({ kind: 'unavailable', reason: 'part-count-mismatch' });

		const duplicate = template([HANGING[0]!, HANGING[0]!]);
		expect(
			extractModelParts(duplicate.root, duplicate.associations, 'fixture-hanging-industrial'),
		).toEqual({ kind: 'unavailable', reason: 'duplicate-primitive' });

		const unmatched = template([
			{ node: 0, mesh: 0, primitive: 0 },
			{ node: 0, mesh: 0, primitive: 2 },
		]);
		expect(
			extractModelParts(unmatched.root, unmatched.associations, 'fixture-hanging-industrial'),
		).toEqual({ kind: 'unavailable', reason: 'unmatched-role:0:0:1' });

		const unidentifiable = template(HANGING);
		unidentifiable.associations = {
			get: (object) => (object === unidentifiable.meshes[1] ? undefined : undefined),
		};
		expect(
			extractModelParts(unidentifiable.root, unidentifiable.associations, 'fixture-hanging-industrial'),
		).toEqual({ kind: 'unavailable', reason: 'unidentified-primitive' });
	});
});

describe('P6 — the admitted cast policy on the drawn instance', () => {
	function realized(assetId: string, parts: readonly Part[], castShadow: boolean) {
		const { root, associations } = template(parts);
		const resolution = extractModelParts(root, associations, assetId);
		const store = createMaterialStore();
		const realization = realizeModel(root, {
			asset: assetId,
			store,
			look: null,
			wireframe: false,
			castShadow,
			receiveShadow: true,
			parts: resolution,
		});
		const drawn: Mesh[] = [];
		realization.root.traverse((candidate) => {
			if ((candidate as Mesh).isMesh) drawn.push(candidate as Mesh);
		});
		drawn.sort((left, right) =>
			String(left.userData[MODEL_PART_USER_DATA_KEY]).localeCompare(
				String(right.userData[MODEL_PART_USER_DATA_KEY]),
			),
		);
		return { realization, store, drawn };
	}

	it('excludes the qualified glass and bulb while the shade and housing cast', () => {
		const { realization, store, drawn } = realized(
			'fixture-lantern-chandelier-01',
			LANTERN,
			true,
		);
		expect(drawn.map((mesh) => [mesh.userData[MODEL_PART_USER_DATA_KEY], mesh.castShadow])).toEqual([
			['0:0:0', true],
			['0:0:1', false],
			['0:0:2', false],
		]);
		// Reception is not a role: every primitive keeps the item's flag.
		expect(drawn.every((mesh) => mesh.receiveShadow)).toBe(true);
		realization.release();
		store.dispose();
	});

	it('keeps the whole-model behaviour for an unqualified asset and for an unavailable manifest', () => {
		const unqualified = realized('paris-table-lamp', HANGING, true);
		expect(unqualified.drawn.every((mesh) => mesh.castShadow)).toBe(true);
		unqualified.realization.release();
		unqualified.store.dispose();

		// A pinned asset whose arrived primitives do not match: no partial role map.
		const unavailable = realized('fixture-hanging-industrial', [{ node: 0, mesh: 0, primitive: 0 }], true);
		expect(unavailable.drawn.every((mesh) => mesh.castShadow)).toBe(true);
		unavailable.realization.release();
		unavailable.store.dispose();
	});

	it('casts nothing when the item requests no shadow, roles or not', () => {
		const { realization, store, drawn } = realized('fixture-hanging-industrial', HANGING, false);
		expect(drawn.every((mesh) => mesh.castShadow)).toBe(false);
		realization.release();
		store.dispose();
	});
});
