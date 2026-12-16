import { describe, expect, it } from 'vitest';
import {
	createSlicedPmremSchedule,
	pmremSlices,
	type FilteredPmrem,
	type PmremSlice,
} from '$lib/render/resources/local-reflection-pmrem';
import type { ReflectionResourceToken } from '$lib/render/resources/reflection-resource-ledger';

function fakeTarget() {
	const token = {
		id: 1,
		bytes: 64,
		label: 'fake',
		kind: 'staging',
		transition: () => {},
		release: () => {},
	} as unknown as ReflectionResourceToken;
	return { target: {} as never, token } as FilteredPmrem;
}

describe('I1 sliced reflection filtering schedule', () => {
	it('plans one source conversion then bounded mip ranges', () => {
		expect(pmremSlices(6, 1)).toEqual([
			{ kind: 'source' },
			{ kind: 'levels', first: 0, end: 1 },
			{ kind: 'levels', first: 1, end: 2 },
			{ kind: 'levels', first: 2, end: 3 },
			{ kind: 'levels', first: 3, end: 4 },
			{ kind: 'levels', first: 4, end: 5 },
			{ kind: 'levels', first: 5, end: 6 },
		]);
		expect(pmremSlices(6, 2)).toEqual([
			{ kind: 'source' },
			{ kind: 'levels', first: 0, end: 2 },
			{ kind: 'levels', first: 2, end: 4 },
			{ kind: 'levels', first: 4, end: 6 },
		]);
	});

	it('advances one bounded slice per step and hands a complete lease over exactly once', () => {
		const slices = pmremSlices(3, 1);
		const ran: PmremSlice[] = [];
		let acquired = 0;
		let dropped = 0;
		const schedule = createSlicedPmremSchedule({
			slices,
			guards: { isCurrent: () => true },
			acquire: () => {
				acquired += 1;
				return fakeTarget();
			},
			runSlice: (slice) => {
				ran.push(slice);
			},
			drop: () => {
				dropped += 1;
			},
		});
		expect(schedule.slices).toHaveLength(4);
		expect(schedule.step().status).toBe('progress');
		expect(ran).toEqual([{ kind: 'source' }]);
		expect(schedule.nextSlice).toBe(1);
		expect(schedule.done).toBe(false);
		expect(schedule.step().status).toBe('progress');
		expect(schedule.step().status).toBe('progress');
		const last = schedule.step();
		expect(last.status).toBe('complete');
		if (last.status === 'complete') expect(last.filtered).toBe(schedule.result());
		expect(schedule.handedOff).toBe(true);
		expect(schedule.done).toBe(true);
		expect(schedule.verify()).toBe(true);
		expect(dropped).toBe(0);
		expect(acquired).toBe(1);
		// Cancelling after handover cannot drop the caller-owned lease.
		schedule.cancel();
		expect(dropped).toBe(0);
	});

	it('checks guards before and after each slice and drops a stale target once through retirement', () => {
		let current = true;
		let dropped = 0;
		const ran: PmremSlice[] = [];
		const schedule = createSlicedPmremSchedule({
			slices: pmremSlices(3, 1),
			guards: { isCurrent: () => current, reason: () => 'accepted-epoch-changed' },
			acquire: fakeTarget,
			runSlice: (slice) => {
				ran.push(slice);
				// Accepted epoch changes while the synchronous slice is in flight.
				if (slice.kind === 'levels' && slice.first === 0) current = false;
			},
			drop: () => {
				dropped += 1;
			},
		});
		expect(schedule.step().status).toBe('progress');
		const cancelled = schedule.step();
		expect(cancelled).toMatchObject({
			status: 'cancelled',
			reason: 'accepted-epoch-changed',
		});
		expect(ran).toEqual([{ kind: 'source' }, { kind: 'levels', first: 0, end: 1 }]);
		expect(dropped).toBe(1);
		expect(schedule.cancelled).toBe(true);
		expect(schedule.handedOff).toBe(false);
		expect(schedule.result()).toBeNull();
		expect(schedule.verify()).toBe(false);
		// No further slice renders and the target is not dropped twice.
		expect(schedule.step().status).toBe('cancelled');
		schedule.cancel();
		expect(ran).toHaveLength(2);
		expect(dropped).toBe(1);
	});

	it('refuses to start a stale slice and drops on a failed slice without publishing partial work', () => {
		let dropped = 0;
		const never = createSlicedPmremSchedule({
			guards: { isCurrent: () => false },
			acquire: fakeTarget,
			runSlice: () => {
				throw new Error('must not run');
			},
			drop: () => {
				dropped += 1;
			},
		});
		expect(never.step().status).toBe('cancelled');
		expect(dropped).toBe(1);

		dropped = 0;
		const broken = createSlicedPmremSchedule({
			slices: pmremSlices(2, 1),
			guards: { isCurrent: () => true },
			acquire: fakeTarget,
			runSlice: () => {
				throw new Error('GPU filter failure');
			},
			drop: () => {
				dropped += 1;
			},
		});
		expect(() => broken.step()).toThrow('GPU filter failure');
		expect(dropped).toBe(1);
		expect(broken.handedOff).toBe(false);
		expect(broken.result()).toBeNull();
	});
});
