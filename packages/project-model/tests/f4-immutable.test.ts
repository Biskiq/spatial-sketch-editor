/** F4 immutable-data capture and Layout validation cache correctness. */
import { describe, expect, it } from 'vitest';
import { freezeF4Data, immutableF4Data } from '@portfolio/project-model/f4';
import { rememberImmutableJsonNode } from '@portfolio/layout-core/kernel';
import { validateWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	g1DocumentWithRooms,
	g1RectangleRoom
} from './__fixtures__/layout-g1-fixtures';

describe('F4 immutable data', () => {
	it('reuses only F4-owned captured JSON and detaches a merely shallow-frozen input', () => {
		const input = Object.freeze({ child: { value: 1 } });
		const captured = immutableF4Data(input);
		input.child.value = 2;
		expect(captured.child.value).toBe(1);
		expect(immutableF4Data(captured)).toBe(captured);

		const map = immutableF4Data(new Map([['key', { value: 1 }]]));
		expect(immutableF4Data(map)).not.toBe(map);
		const customArray = Object.freeze(Object.setPrototypeOf([1], Object.create(Array.prototype)));
		expect(rememberImmutableJsonNode(customArray)).toBe(false);
	});

	it('shares captured children, detaches new containers and preserves aliases', () => {
		const owned = immutableF4Data({ stable: { value: 1 } });
		const fresh = { value: 2 };
		const captured = immutableF4Data({ stable: owned.stable, left: fresh, right: fresh });
		expect(captured.stable).toBe(owned.stable);
		expect(captured.left).toBe(captured.right);
		expect(captured.left).not.toBe(fresh);
		fresh.value = 3;
		expect(captured.left.value).toBe(2);

		let getterReads = 0;
		const accessor = {
			get child() {
				getterReads += 1;
				return fresh;
			}
		};
		expect(immutableF4Data(accessor).child.value).toBe(3);
		expect(getterReads).toBe(1);
	});

	it('does not certify mutable Layout validation output before its later freeze', () => {
		const document = g1DocumentWithRooms([g1RectangleRoom('room-a', 0, 0, 4, 3)]);
		const parsed = validateWallFirstLayoutDocument(document);
		if (!parsed.success) throw new Error('fixture did not validate');
		parsed.document.junctions[0]!.point[0] = Number.NaN;
		freezeF4Data(parsed.document);
		expect(validateWallFirstLayoutDocument(parsed.document).success).toBe(false);
	});

	it('revalidates a frozen document against its current junction directory', () => {
		const raw = g1DocumentWithRooms([g1RectangleRoom('room-a', 0, 0, 4, 3)]);
		const first = validateWallFirstLayoutDocument(raw);
		if (!first.success) throw new Error('fixture did not validate');
		const frozen = immutableF4Data(first.document);
		const seeded = validateWallFirstLayoutDocument(frozen);
		expect(seeded.success).toBe(true);
		if (!seeded.success) return;
		expect(seeded.canonicalJson).toBe(first.canonicalJson);
		const deleted = validateWallFirstLayoutDocument({
			...frozen,
			junctions: frozen.junctions.slice(1)
		});
		expect(deleted.success).toBe(false);
	});
});
