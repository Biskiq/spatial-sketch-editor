/** Room is not lacking on a device that was given up with its Canvas. */
import { describe, expect, it } from 'vitest';
import { hasRoom, LEFT, wasLeft, type GpuDevice } from '$lib/render/gpu-view/device';

const device = (pop: () => Promise<unknown>) =>
	({ pushErrorScope() {}, popErrorScope: pop }) as unknown as GpuDevice;

describe('hasRoom', () => {
	it('says that a device was given up where that is why it made nothing', async () => {
		const left = device(() => Promise.reject(new Error(LEFT)));
		expect(await hasRoom(left, () => {})).toBe(false);
		expect(wasLeft(left)).toBe(true);
	});

	it('leaves every other failure a lack of room', async () => {
		const full = device(async () => ({ message: 'out of memory' }));
		const lost = device(() => Promise.reject(new Error('device-lost')));
		for (const each of [full, lost]) {
			expect(await hasRoom(each, () => {})).toBe(false);
			expect(wasLeft(each)).toBe(false);
		}
	});
});
