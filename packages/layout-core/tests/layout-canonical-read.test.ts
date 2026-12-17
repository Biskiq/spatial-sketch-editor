/**
 * Canonical session-less read of compiled Layout geometry.
 *
 * A frozen document is compiled once and reused by object identity; unfrozen,
 * shallow-frozen or distinct documents compile independently. Issue-bearing
 * documents are reused but never seed a session store, and the fresh entry is a
 * cold oracle.
 */
import { describe, expect, it } from 'vitest';
import { createWallSamplingDerivation, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileSession
} from '@portfolio/layout-core/geometry';
import {
	g1DocumentWithRooms,
	g1Opening,
	g1RectangleRoom
} from './__fixtures__/layout-g1-fixtures';

function grid(prefix: string): LayoutDocumentFields {
	return g1DocumentWithRooms([
		g1RectangleRoom(`${prefix}-a`, 0, 0, 4, 3, [
			g1Opening(`${prefix}-a-door`, `${prefix}-a:wall:0`, 'door', 1, 0.9, 2.1, 0)
		]),
		g1RectangleRoom(`${prefix}-b`, 6, 0, 4, 3)
	]);
}

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value;
}

function issueBearing(prefix: string): LayoutDocumentFields {
	const document = structuredClone(grid(prefix));
	document.openings[0]!.offset = 1000;
	return document;
}

describe('canonical Layout read', () => {
	it('compiles a frozen document once and returns the same geometry with a fresh issue array', () => {
		const document = deepFreeze(grid('canonical-frozen'));
		const first = compileWallFirstLayoutGeometry(document);
		const second = compileWallFirstLayoutGeometry(document);
		expect(second.geometry).toBe(first.geometry);
		expect(second.issues).not.toBe(first.issues);
		expect(second.issues).toEqual(first.issues);
	});

	it('never serves a record written before the document was frozen', () => {
		const document = grid('canonical-late-freeze');
		const first = compileWallFirstLayoutGeometry(document);
		deepFreeze(document);
		const second = compileWallFirstLayoutGeometry(document);
		expect(second.geometry).not.toBe(first.geometry);
		expect(compileWallFirstLayoutGeometry(document).geometry).toBe(second.geometry);
	});

	it('never serves a shallow-frozen document', () => {
		const document = grid('canonical-shallow');
		const authored = document.walls[0]!.thickness;
		const changed = authored === 0.5 ? 0.6 : 0.5;
		Object.freeze(document);
		const first = compileWallFirstLayoutGeometry(document);
		expect(first.geometry.walls!.every((wall) => wall.thickness === authored)).toBe(true);
		document.walls[0]!.thickness = changed;
		const second = compileWallFirstLayoutGeometry(document);
		expect(second.geometry).not.toBe(first.geometry);
		expect(second.geometry.walls!.some((wall) => wall.thickness === changed)).toBe(true);
		expect(
			compileWallFirstLayoutGeometryFresh(document).geometry.walls!.some(
				(wall) => wall.thickness === changed
			)
		).toBe(true);
	});

	it('compiles unfrozen and distinct equal frozen documents independently', () => {
		const open = grid('canonical-open');
		const firstOpen = compileWallFirstLayoutGeometry(open);
		const secondOpen = compileWallFirstLayoutGeometry(open);
		expect(secondOpen.geometry).not.toBe(firstOpen.geometry);

		const a = deepFreeze(grid('canonical-equal'));
		const b = deepFreeze(grid('canonical-equal'));
		expect(JSON.stringify(a)).toBe(JSON.stringify(b));
		const fromA = compileWallFirstLayoutGeometry(a);
		const fromB = compileWallFirstLayoutGeometry(b);
		expect(fromB.geometry).not.toBe(fromA.geometry);
		expect(JSON.stringify(fromB.geometry)).toBe(JSON.stringify(fromA.geometry));
	});

	it('reuses an issue-bearing frozen document but never seeds a store from it', () => {
		const document = deepFreeze(issueBearing('canonical-issues'));
		const first = compileWallFirstLayoutGeometry(document);
		expect(first.issues.length).toBeGreaterThan(0);
		const second = compileWallFirstLayoutGeometry(document);
		expect(second.geometry).toBe(first.geometry);
		expect(second.issues).toEqual(first.issues);

		const session = createLayoutCompileSession();
		expect(session.seedFromCompiled(document)).toBe(false);
		expect(session.retained().walls).toBe(0);
	});

	it('bypasses the record for a non-canonical sampling derivation', () => {
		const document = deepFreeze(grid('canonical-observer'));
		const canonical = compileWallFirstLayoutGeometry(document);
		const observed = compileWallFirstLayoutGeometry(
			document,
			createWallSamplingDerivation({ observer: () => undefined })
		);
		expect(observed.geometry).not.toBe(canonical.geometry);
		expect(JSON.stringify(observed.geometry)).toBe(JSON.stringify(canonical.geometry));
	});

	it('keeps the fresh entry a cold oracle', () => {
		const document = deepFreeze(grid('canonical-oracle'));
		const session = createLayoutCompileSession();
		const fromSession = session.compile(document);
		expect(compileWallFirstLayoutGeometry(document).geometry).toBe(fromSession.geometry);
		const cold = compileWallFirstLayoutGeometryFresh(document);
		expect(cold.geometry).not.toBe(fromSession.geometry);
		expect(JSON.stringify(cold.geometry)).toBe(JSON.stringify(fromSession.geometry));
	});
});
