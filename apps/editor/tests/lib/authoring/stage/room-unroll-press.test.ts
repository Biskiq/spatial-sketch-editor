// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
import { pressRoomUnroll } from '$lib/authoring/stage/route/room-unroll-press';

describe('Room strip press', () => {
	it('passes the press through when no strip is open', () => {
		roomUnroll.clear();
		const select = vi.fn();
		const refuse = vi.fn();

		const handled = pressRoomUnroll(
			{ selectSubject: select, press: { refuse } },
			new PointerEvent('pointerdown'),
			{} as never,
		);

		expect(handled).toBe(false);
		expect(select).not.toHaveBeenCalled();
		expect(refuse).not.toHaveBeenCalled();
	});

	it('passes the press through in Plan, where the strip draws nothing', () => {
		// The reading survives a 2D/3D switch, so a live strip can exist behind a
		// Plan frame. An invisible band must never take the Plan's pick.
		roomUnroll.enter({ roomId: 'room', strip: { panels: [] } } as never);
		const select = vi.fn();
		const refuse = vi.fn();

		const handled = pressRoomUnroll(
			{ selectSubject: select, press: { refuse } },
			new PointerEvent('pointerdown'),
			{ settledReading: 'plan' } as never,
		);

		expect(handled).toBe(false);
		expect(select).not.toHaveBeenCalled();
		expect(refuse).not.toHaveBeenCalled();
		roomUnroll.clear();
	});
});
