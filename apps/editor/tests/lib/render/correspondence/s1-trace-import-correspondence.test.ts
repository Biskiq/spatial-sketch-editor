/**
 * S1 · imported geometry correspondence: oriented islands under a content
 * pin, source replacement, transform refusal, transition bounds and the
 * shared surface answer.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import {
	importedIslands,
	importedSurfaceAddress,
	importedSurfaceAnswer,
	importedTransition,
	primitiveIslands,
	type ImportedOccurrence,
} from '$lib/render/correspondence/import-correspondence';

describe('S1 · imported geometry', () => {
	// Two separate quads, plus a triangle glued to the second quad with the
	// same directed edge (inconsistent winding): it is its own oriented island.
	const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 5, 6, 8];
	// prettier-ignore
	const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 3, 0, 0, 4, 0, 0, 4, 1, 0, 3, 1, 0, 4.5, 0.5, 0.5];
	const occurrence = (pin: string, matrix: Matrix4): ImportedOccurrence => ({
		pin,
		matrixWorld: matrix.elements,
		primitives: [{ mesh: 0, primitive: 1, indices, positions, materialGroups: [0, 0, 2, 2, 5] }],
	});

	it('splits primitives into connected oriented islands', () => {
		expect([...primitiveIslands(indices)]).toEqual([0, 0, 1, 1, 2]);
		const islands = importedIslands(occurrence('sha256:a', new Matrix4()));
		expect(islands.roles.size).toBe(3);
		expect(islands.roleKey(0, 1, 3)).toBe(islands.roleKey(0, 1, 2));
		expect(islands.roleKey(0, 1, 4)).not.toBe(islands.roleKey(0, 1, 2));
		expect(islands.roleKey(0, 9, 0)).toBeNull();
	});

	it('keeps every address under a byte-identical pin and classifies the motion', () => {
		const pin = 'sha256:a';
		const rigid = new Matrix4().makeRotationY(0.7).setPosition(3, 0, -2);
		const address = importedSurfaceAddress(occurrence(pin, new Matrix4()), 0, 1, 2, [0.2, 0.3, 0.5])!;
		expect(address.materialGroup).toBe(2);
		const moved = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, rigid));
		expect(moved.class).toBe('isometry');
		expect(moved.toNew(address)).toEqual(address);
		const stretched = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, new Matrix4().makeScale(2, 1, 1)));
		expect(stretched.class).toBe('deformation');
		expect(stretched.toNew(address)).toEqual(address);
		const flipped = importedTransition(occurrence(pin, new Matrix4()), occurrence(pin, new Matrix4().makeScale(-1, 1, 1)));
		expect(flipped).toMatchObject({ class: 'ambiguous', reason: 'handedness-changed' });
		expect(flipped.toNew(address)).toBeNull();
	});

	it('gives a replaced or re-exported source no point correspondence', () => {
		const replaced = importedTransition(occurrence('sha256:a', new Matrix4()), occurrence('sha256:b', new Matrix4()));
		expect(replaced).toMatchObject({ class: 'ambiguous', reason: 'source-replaced' });
		expect(replaced.births).toHaveLength(3);
		expect(replaced.deaths).toHaveLength(3);
		const address = importedSurfaceAddress(occurrence('sha256:a', new Matrix4()), 0, 1, 0, [1, 0, 0])!;
		expect(replaced.toNew(address)).toBeNull();
	});

	it('refuses extrapolated barycentrics and invalid occurrence transforms', () => {
		expect(importedSurfaceAddress(occurrence('sha256:a', new Matrix4()), 0, 1, 2, [2, -1, 0])).toBeNull();
		expect(importedSurfaceAddress(occurrence('sha256:a', new Matrix4()), 0, 1, 1.5, [1, 0, 0])).toBeNull();
		expect(importedSurfaceAnswer(occurrence('sha256:a', new Matrix4()), 0, 1, 2, [2, -1, 0])).toMatchObject({
			kind: 'refused',
		});
		for (const bad of [new Matrix4().makeScale(0, 1, 1), new Matrix4().makeTranslation(Number.NaN, 0, 0)]) {
			const refused = importedTransition(occurrence('sha256:a', new Matrix4()), occurrence('sha256:a', bad));
			expect(refused).toMatchObject({ class: 'ambiguous', reason: 'invalid-transform' });
			const address = importedSurfaceAddress(occurrence('sha256:a', new Matrix4()), 0, 1, 0, [1, 0, 0])!;
			expect(refused.toNew(address)).toBeNull();
		}
	});

	it('reports pins, touched roles and old/new world bounds', () => {
		const moved = importedTransition(
			occurrence('sha256:a', new Matrix4()),
			occurrence('sha256:a', new Matrix4().makeTranslation(0, 2, 0)),
		);
		expect([moved.from, moved.to]).toEqual(['sha256:a', 'sha256:a']);
		expect(moved.touchedRoleKeys).toHaveLength(3);
		expect(moved.oldBounds).toEqual({ min: [0, 0, 0], max: [4.5, 1, 0.5] });
		expect(moved.newBounds).toEqual({ min: [0, 2, 0], max: [4.5, 3, 0.5] });
		const still = importedTransition(occurrence('sha256:a', new Matrix4()), occurrence('sha256:a', new Matrix4()));
		expect(still.class).toBe('isometry');
		expect(still.touchedRoleKeys).toEqual([]);
		const replaced = importedTransition(occurrence('sha256:a', new Matrix4()), occurrence('sha256:b', new Matrix4()));
		expect([replaced.from, replaced.to]).toEqual(['sha256:a', 'sha256:b']);
		expect(replaced.touchedRoleKeys).toHaveLength(6);
	});

	it('answers the shared contract: island role, triangle-local frame and material provenance', () => {
		const source = occurrence('sha256:a', new Matrix4());
		const answer = importedSurfaceAnswer(source, 0, 1, 3, [0.2, 0.3, 0.5]);
		if (answer.kind === 'refused') throw new Error(answer.code);
		expect(answer.roleKey).toBe(importedIslands(source).roleKey(0, 1, 3));
		expect(answer.hints.provenance).toBe('0:1:material-2');
		// Independent: the position is the barycentric mix of the indexed corners.
		const corner = (k: number) => new Vector3().fromArray(positions, indices[9 + k]! * 3);
		const expected = corner(0).multiplyScalar(0.2).addScaledVector(corner(1), 0.3).addScaledVector(corner(2), 0.5);
		expect(new Vector3(...answer.position).distanceTo(expected)).toBeLessThan(1e-12);
		// The triangle-local chart is isometric with parity +1.
		const [a, b] = [new Vector3(...answer.dPda), new Vector3(...answer.dPdb)];
		expect(a.length()).toBeCloseTo(1, 12);
		expect(b.length()).toBeCloseTo(1, 12);
		expect(a.dot(b)).toBeCloseTo(0, 12);
		expect(answer.chartParity).toBe(1);
	});
});
