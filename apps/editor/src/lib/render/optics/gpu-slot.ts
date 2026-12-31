/** G4 · the scene worker's turn at the one GPU slot of a Canvas. */
import type { GpuDevice } from '../gpu-view/device';
import type { OpticalCoordinator, OpticalPurpose, OpticalRequestDescriptor } from './coordinator';

/** Until work is offered again to a Canvas that takes none. */
const REST_MS = 100;
/** Not retired as far as the coordinator knows: another renderer took the place of its own. */
export const REPLACED = 'gpu-device-replaced';

/** Work that had the slot. Part of it may have reached the GPU also when it failed. */
export type SlotRun = {
	readonly error: Error | null;
	/** Settles once the GPU is done with it: `null` when that is confirmed, or why it is not. */
	readonly retired: Promise<string | null>;
};

/**
 * Runs `submit` in the slot, and resolves once it ran. The slot stays taken until the GPU confirms that the
 * work retired. An edit does not drop it: the worker counts on the order of what it wrote, and stops by
 * itself. `null` when this Canvas takes no more work.
 *
 * Work that goes on, as a promise tells, has the slot until it ends and has retired.
 * `submit` is called once at most, and never again when it failed: it may have used up its commands.
 */
export async function inGpuSlot(
	coordinator: OpticalCoordinator,
	/** Of the World as it is then. */
	descriptorNow: () => OpticalRequestDescriptor,
	disposed: () => boolean,
	submit: () => void | Promise<void>,
	/** What it is for, where that may change while it waits. */
	purposeNow?: () => OpticalPurpose,
): Promise<SlotRun | null> {
	while (!disposed()) {
		const descriptor = descriptorNow();
		coordinator.setDependency(descriptor.producer, descriptor.dependencySignature);
		const token = coordinator.open(descriptor);
		const got = await new Promise<SlotRun | string>((resolve) => {
			let ran = false;
			let generation = 0;
			let retire!: (reason: string | null) => void;
			const retired = new Promise<string | null>((settle) => (retire = settle));
			void coordinator
				.submit(token, {
					kind: 'gpu',
					producer: descriptor.producer,
					...(purposeNow ? { purposeNow } : {}),
					run: () => {
						ran = true;
						generation = coordinator.stats().deviceGeneration;
						const done = () => resolve({ error: null, retired });
						const failed = (thrown: unknown): never => {
							const error = thrown instanceof Error ? thrown : new Error(String(thrown));
							resolve({ error, retired });
							throw error;
						};
						let going: void | Promise<void>;
						try {
							going = submit();
						} catch (thrown) {
							return failed(thrown);
						}
						if (going) return going.then(done, failed);
						done();
					},
				})
				.then((outcome) => {
					const reason = outcome.status === 'completed' ? 'not-run' : outcome.reason;
					if (!ran) resolve(reason);
					else if (/^gpu-(device-lost|retirement-unconfirmed)/.test(reason)) retire(reason);
					// The coordinator let go of the slot with the renderer, not when the GPU was done.
					else if (coordinator.stats().deviceGeneration !== generation) retire(REPLACED);
					else retire(null);
				});
		});
		if (typeof got !== 'string') return got;
		if (got === 'disposed' || got.startsWith('gpu-')) return null;
		// Hidden or at rest it waits; after an edit it asks again, but never without a pause.
		const rests = got === 'hidden' || got === 'suspended';
		await new Promise((resolve) => setTimeout(resolve, rests ? REST_MS : 0));
	}
	return null;
}

/**
 * Settles when a device can have nothing more to do with work that retired for `reason`. Where the
 * coordinator did not confirm it, only the end of the device will do, or its own word if it was replaced.
 */
export async function gpuDone(
	device: Pick<GpuDevice, 'lost' | 'freed' | 'queue'>,
	retired: string | null | Promise<string | null>,
): Promise<void> {
	const gone = (device.freed ?? device.lost).then(
		() => null,
		() => null,
	);
	const reason = await Promise.race([retired, gone]);
	if (reason === null) return;
	if (reason !== REPLACED) return void (await gone);
	await Promise.race([gone, device.queue.onSubmittedWorkDone().catch(() => gone)]);
}
