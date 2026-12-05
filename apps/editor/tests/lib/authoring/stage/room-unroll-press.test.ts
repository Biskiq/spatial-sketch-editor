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
});
