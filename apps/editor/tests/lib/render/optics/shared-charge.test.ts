import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { holdAllShared, holdShared } from '$lib/render/optics/shared-charge';

const used = (capacity: ReturnType<typeof createOpticalCapacity>) => capacity.stats().used.cpu;

describe('shared capacity charge', () => {
	it('shares a charge across scopes of one pool and isolates independent pools', () => {
		const pool = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const other = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const mesh = {};
		const retain = (view: typeof pool) =>
			holdShared(view, mesh, 'mesh', 60, 'committed-optical')!;
		const first = retain(pool.scoped('first'));
		const second = retain(pool.scoped(() => 'second'));
		const display = retain(pool);
		const independent = retain(other);
		expect(first.shared()).toBe(true);
		expect(independent.shared()).toBe(false);
		first.release();
		second.release();
		expect(used(pool)).toBe(60);
		display.release();
		expect(used(pool)).toBe(0);
		expect(used(other)).toBe(60);
		independent.release();
		expect(used(other)).toBe(0);
	});

	it('charges an object once, from its first holder until its last', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const mesh = {};
		const session = holdShared(capacity, mesh, 'session', 60, 'committed-optical')!;
		expect(session.shared()).toBe(false);
		const picture = holdShared(capacity, mesh, 'picture', 60, 'committed-optical')!;
		expect(used(capacity)).toBe(60);
		expect(session.shared()).toBe(true);
		session.release();
		session.release();
		expect(session.bytes()).toBe(0);
		expect(used(capacity)).toBe(60);
		expect(picture.shared()).toBe(false);
		picture.release();
		expect(used(capacity)).toBe(0);
		// Released objects are charged again, on this ledger and on any other.
		expect(holdShared(capacity, mesh, 'next', 60, 'committed-optical')).not.toBeNull();
		expect(used(capacity)).toBe(60);
	});

	it('holds all parts or none when the last does not fit', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const parts = [
			{ object: {}, bytes: 60 },
			{ object: {}, bytes: 60 },
		];
		expect(holdAllShared(capacity, parts, 'session', 'committed-optical')).toBeNull();
		expect(used(capacity)).toBe(0);
	});
});
