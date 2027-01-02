/**
 * G4 · lets go of what was made on the GPU, and of the room it was charged for.
 *
 * A destroyed buffer stays with the device until the work before it has retired. On the Canvas that may
 * never be confirmed: then the page keeps the buffer until the device itself ends, and so does its charge.
 */
import { gpuDone } from '../optics/gpu-slot';
import type { CapacityLease } from '../optics/capacity';
import { releaseGpuObject, type GpuDevice } from './device';

/** Resolves once the bytes are uncharged. Never rejects. */
export async function letGo(
	device: GpuDevice,
	made: {
		readonly buffers?: Iterable<{ destroy(): void }>;
		/** Bind groups and the like. */
		readonly objects?: Iterable<unknown>;
		readonly leases?: Iterable<
			Pick<CapacityLease, 'release' | 'released' | 'bytes' | 'commit'> | null | undefined
		>;
		/** What they hold on this side is not read any more, which takes no word from the GPU. */
		readonly hostGone?: boolean;
	},
): Promise<void> {
	for (const object of made.objects ?? []) releaseGpuObject(device, object);
	for (const buffer of made.buffers ?? []) buffer.destroy();
	const leases = [...(made.leases ?? [])].filter((lease) => !!lease);
	if (leases.length === 0) return;
	if (made.hostGone)
		for (const lease of leases)
			if (!lease.released()) lease.commit({ gpu: lease.bytes().gpu, cpu: 0 });
	// Asked after the buffers were let go, so the answer comes when they are.
	await gpuDone(
		device,
		device.queue.onSubmittedWorkDone().then(
			() => null,
			(error: unknown) => `gpu-retirement-unconfirmed:${String(error).slice(0, 200)}`,
		),
	);
	for (const lease of leases) if (!lease.released()) lease.release();
}
