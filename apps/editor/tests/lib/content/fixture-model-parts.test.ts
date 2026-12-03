/**
 * T2 P6 — the pinned fixture draw-role inventory against the shipped bytes.
 *
 * The manifest is not trusted from its own record: this case recomputes each
 * production pin, parses the actual GLB and proves the inventory names every
 * primitive exactly once with the material the bytes carry. It also pins the
 * two role decisions P6 made from the retained D8 measurements: the body casts,
 * the qualified glass and the emitting bulb do not.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { SHIPPED_MODEL_PINS } from '@portfolio/project-model/package';
import {
	FIXTURE_MODEL_PARTS,
	fixtureModelParts,
	type FixtureDrawPart,
} from '$lib/content/fixture-model-parts';
import { CURATED_FIXTURE_VERIFICATIONS } from '$lib/content/fixture-verifications';

const EDITOR_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const STATIC_ROOT = resolve(EDITOR_ROOT, 'static');

function productionPath(assetId: string): string {
	return resolve(STATIC_ROOT, `models/fixtures/${assetId}.glb`);
}

async function parsed(assetId: string): Promise<{
	sha256: string;
	byteSize: number;
	parts: FixtureDrawPart[];
}> {
	const bytes = readFileSync(productionPath(assetId));
	const sha256 = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
	await MeshoptDecoder.ready;
	const io = new NodeIO()
		.registerExtensions(ALL_EXTENSIONS)
		.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
	const document = await io.readBinary(new Uint8Array(bytes));

	// The glTF primitive indices are the identity; gltf-transform preserves the
	// parsed node/mesh/primitive order it read from the container.
	const root = document.getRoot();
	const parts: FixtureDrawPart[] = [];
	const nodes = root.listNodes();
	const meshes = root.listMeshes();
	nodes.forEach((node, nodeIndex) => {
		const mesh = node.getMesh();
		if (mesh === null) return;
		const meshIndex = meshes.indexOf(mesh);
		mesh.listPrimitives().forEach((primitive, primitiveIndex) => {
			parts.push({
				node: nodeIndex,
				mesh: meshIndex,
				primitive: primitiveIndex,
				material: primitive.getMaterial()?.getName() ?? '',
				role: 'caster',
			});
		});
	});
	return { sha256, byteSize: bytes.byteLength, parts };
}

describe('P6 — fixture draw-role inventory', () => {
	it('covers each pinned fixture exactly, against its exact production bytes', async () => {
		for (const entry of FIXTURE_MODEL_PARTS) {
			const pin = SHIPPED_MODEL_PINS[entry.assetId as keyof typeof SHIPPED_MODEL_PINS];
			expect(pin, entry.assetId).toBeDefined();
			expect(entry.sha256).toBe(pin.sha256);

			const record = CURATED_FIXTURE_VERIFICATIONS.find(
				(candidate) => candidate.assetId === entry.assetId,
			);
			expect(record, entry.assetId).toBeDefined();

			const actual = await parsed(entry.assetId);
			expect(actual.sha256, entry.assetId).toBe(pin.sha256);
			expect(actual.byteSize, entry.assetId).toBe(pin.byteSize);
			expect(actual.parts.length, entry.assetId).toBe(entry.parts.length);

			const expected = actual.parts.map((part) => `${part.node}:${part.mesh}:${part.primitive}`);
			const named = entry.parts.map((part) => `${part.node}:${part.mesh}:${part.primitive}`);
			expect(new Set(named), entry.assetId).toEqual(new Set(expected));
			expect(new Set(named).size, entry.assetId).toBe(entry.parts.length);

			// The emission receiver is a subset of the named draws: the diffuser and
			// the bulb, never the shade or the glass.
			const keys = entry.parts.map((part) => `${part.node}:${part.mesh}:${part.primitive}`);
			for (const emitting of entry.emitting) {
				expect(keys, entry.assetId).toContain(
					`${emitting.node}:${emitting.mesh}:${emitting.primitive}`,
				);
			}

			for (const part of entry.parts) {
				const primitive = actual.parts.find(
					(candidate) =>
						candidate.node === part.node &&
						candidate.mesh === part.mesh &&
						candidate.primitive === part.primitive,
				);
				expect(primitive, `${entry.assetId} ${named.join(',')}`).toBeDefined();
				expect(primitive!.material, `${entry.assetId} material`).toBe(part.material);
			}
		}
	});

	it('makes the body the caster and the glass and emitting bulb non-casters', () => {
		const hanging = fixtureModelParts('fixture-hanging-industrial')!;
		expect(hanging.parts.map((part) => [part.material, part.role])).toEqual([
			['hanging_industrial_lamp', 'caster'],
			['hanging_industrial_lamp_glass', 'noncaster'],
		]);

		const lantern = fixtureModelParts('fixture-lantern-chandelier-01')!;
		expect(lantern.parts.map((part) => [part.material, part.role])).toEqual([
			['lantern_chandelier_01', 'caster'],
			['lantern_chandelier_01_glass', 'noncaster'],
			['lantern_chandelier_01_lamp', 'noncaster'],
		]);
	});

	it('names only the diffuser and the bulb as emission receivers', () => {
		const hanging = fixtureModelParts('fixture-hanging-industrial')!;
		expect(hanging.emitting).toEqual([{ node: 0, mesh: 0, primitive: 1 }]);
		const lantern = fixtureModelParts('fixture-lantern-chandelier-01')!;
		expect(lantern.emitting).toEqual([{ node: 0, mesh: 0, primitive: 2 }]);
	});

	it('names nothing for an unqualified model', () => {
		expect(fixtureModelParts('paris-table-lamp')).toBeUndefined();
	});
});
