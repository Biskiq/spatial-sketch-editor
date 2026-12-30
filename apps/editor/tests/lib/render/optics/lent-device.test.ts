/** G4 · the device of a Canvas, for a thread that belongs to none. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { borrowDevice, offerDevice } from '$lib/render/optics/lent-device';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('lends that of the Canvas made last, and gives it back once', () => {
	const ended: string[] = [];
	const lend = (name: string) => vi.fn(() => () => void ended.push(name));
	const [stage, preview] = [lend('stage'), lend('preview')];
	const leaveStage = offerDevice(stage);
	const leavePreview = offerDevice(preview);
	const give = vi.fn();
	const end = borrowDevice(give);
	expect([stage.mock.calls.length, preview.mock.calls.length]).toEqual([0, 1]);
	expect(give.mock.calls[0]![0]).toBeInstanceOf(MessagePort);
	end();
	end();
	expect(ended).toEqual(['preview']);
	leavePreview();
	borrowDevice(give)();
	expect(ended).toEqual(['preview', 'stage']);
	leaveStage();
	for (const [port] of give.mock.calls) (port as MessagePort).close();
});

it('waits a while for a Canvas, and says when there is none', async () => {
	const give = vi.fn();
	borrowDevice(give);
	await vi.advanceTimersByTimeAsync(1000);
	expect(give).not.toHaveBeenCalled();
	const lend = vi.fn(() => () => {});
	const leave = offerDevice(lend);
	expect(lend).toHaveBeenCalledTimes(1);
	(give.mock.calls[0]![0] as MessagePort).close();
	leave();
	const none = vi.fn();
	borrowDevice(none);
	const stopped = vi.fn();
	borrowDevice(stopped)();
	await vi.advanceTimersByTimeAsync(3000);
	expect(none.mock.calls).toEqual([[null]]);
	expect(stopped).not.toHaveBeenCalled();
});
