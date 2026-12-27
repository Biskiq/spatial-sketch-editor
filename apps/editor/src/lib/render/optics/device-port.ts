/** G4 · how the optical scene worker is given the device of the Canvas that shows its World. */
import { openDevice, type GpuDevice } from '../gpu-view/device';
import { openRelayedDevice, type RelayPort } from '../gpu-view/device-relay';

/** `port` is missing where the worker is to open a device of its own. */
export type DeviceMessage = { readonly kind: 'gpu-device'; readonly port: MessagePort | null };

type WorkerScope = {
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
};

/**
 * Waits for the page to name a device, and for the next one after that is lost: a World that moves to
 * another Canvas gets the device there. Must listen before anyone else does.
 */
export function deviceFromPage(scope: WorkerScope): () => Promise<GpuDevice | null> {
	let current: { readonly device: Promise<GpuDevice | null>; lost: boolean } | null = null;
	let arrived: () => void = () => {};
	let arrival = new Promise<void>((resolve) => (arrived = resolve));
	scope.addEventListener('message', (event) => {
		const message = event.data as Partial<DeviceMessage> | null;
		if (message?.kind !== 'gpu-device') return;
		event.stopImmediatePropagation();
		const named = {
			device: message.port ? openRelayedDevice(message.port as unknown as RelayPort) : openDevice(),
			lost: false,
		};
		named.device.then(
			(device) => void device?.lost.then(() => (named.lost = true)),
			() => (named.lost = true),
		);
		current = named;
		arrived();
	});
	return async () => {
		while (!current || current.lost) {
			await arrival;
			if (current && !current.lost) break;
			arrival = new Promise<void>((resolve) => (arrived = resolve));
		}
		return current.device;
	};
}
