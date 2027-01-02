/**
 * G4 · another relay for a worker whose own failed, on a device that still works.
 *
 * A relay that failed is fenced: it takes no more commands, and nothing it still answers reaches the
 * worker. The next begins once the GPU is done with all that the last one left, and only if the device
 * then takes work without an error. A device that is lost, or never confirms, is not tried: its renderer
 * is replaced, and that path gives the worker another one.
 */
import type { GpuDevice } from '../gpu-view/device';

/** Why a service ends when a command of its worker could not be run. The device itself may be well. */
export const RELAY_FAILED = 'relay-failed';
/** For one accepted World on one device: work that fails each time must not be tried for ever. */
export const MOST_RECOVERIES = 2;

const USAGE_COPY_DST = 8;

/** `device` once it has shown that it still takes work; `null` when it has not, or is lost. */
export async function healthyDevice(
	device: GpuDevice | null,
	/** The GPU is done with what the failed relay left. */
	freed: Promise<void>,
): Promise<GpuDevice | null> {
	if (!device) return null;
	const gone = device.lost.then(
		() => false,
		() => false,
	);
	const well = (async () => {
		await freed;
		device.pushErrorScope('out-of-memory');
		device.pushErrorScope('validation');
		let found: Promise<unknown>[] = [];
		try {
			device.createBuffer({ size: 16, usage: USAGE_COPY_DST }).destroy();
		} finally {
			found = [device.popErrorScope(), device.popErrorScope()];
		}
		const errors = await Promise.all(found);
		await device.queue.onSubmittedWorkDone();
		return errors.every((error) => !error);
	})().catch(() => false);
	return (await Promise.race([gone, well])) ? device : null;
}

/** Counts the recoveries of one World on one device. */
export function createRecoveryBudget() {
	let of = '';
	let used = 0;
	let total = 0;
	return {
		take(key: string): boolean {
			if (key !== of) {
				of = key;
				used = 0;
			}
			if (used >= MOST_RECOVERIES) return false;
			used++;
			total++;
			return true;
		},
		total: () => total,
	};
}
