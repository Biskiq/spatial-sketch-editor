/** G4 · the scene worker's turn at the one GPU slot of a Canvas. */
import type { OpticalCoordinator, OpticalRequestDescriptor } from './coordinator';

/** Until work is offered again to a Canvas that takes none. */
const REST_MS = 100;

/**
 * Runs `submit` in the slot, and resolves once it ran. The slot stays taken until the GPU confirms that the
 * work retired. An edit does not drop it: the worker counts on the order of what it wrote, and stops by
 * itself. False when this Canvas takes no more work.
 */
export async function inGpuSlot(
	coordinator: OpticalCoordinator,
	/** Of the World as it is then. */
	descriptorNow: () => OpticalRequestDescriptor,
	disposed: () => boolean,
	submit: () => void,
): Promise<boolean> {
	while (!disposed()) {
		const descriptor = descriptorNow();
		coordinator.setDependency(descriptor.producer, descriptor.dependencySignature);
		const token = coordinator.open(descriptor);
		const refused = await new Promise<string | null>((resolve) => {
			void coordinator
				.submit(token, {
					kind: 'gpu',
					producer: descriptor.producer,
					run: () => {
						submit();
						resolve(null);
					},
				})
				.then((outcome) => resolve(outcome.status === 'completed' ? null : outcome.reason));
		});
		if (refused === null) return true;
		if (refused === 'disposed' || refused.startsWith('gpu-')) return false;
		// Hidden or at rest it waits; after an edit it asks again, but never without a pause.
		const rests = refused === 'hidden' || refused === 'suspended';
		await new Promise((resolve) => setTimeout(resolve, rests ? REST_MS : 0));
	}
	return false;
}
