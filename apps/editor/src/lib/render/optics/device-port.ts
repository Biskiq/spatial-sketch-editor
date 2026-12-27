/** G4 · how the optical scene worker is given the device of the Canvas that shows its World. */
import { openDevice, type GpuDevice } from '../gpu-view/device';
import { openRelayedDevice, type RelayPort } from '../gpu-view/device-relay';
import { serveDevice } from './device-service';

/** `port` is missing where the worker is to open a device of its own. */
export type DeviceMessage = { readonly kind: 'gpu-device'; readonly port: MessagePort | null };

type WorkerScope = {
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
};

/**
 * The device that whoever made this worker names for it. After that one is lost there is none until
 * another is named, as when its World moves to another Canvas. Must listen before anyone else does.
 */
export function deviceFromOwner(
	scope: WorkerScope,
	/** Told of every device after it is named. */
	onNamed?: () => void,
): () => Promise<GpuDevice | null> {
	let current: Promise<GpuDevice | null> | null = null;
	let arrived: () => void = () => {};
	const arrival = new Promise<void>((resolve) => (arrived = resolve));
	scope.addEventListener('message', (event) => {
		const message = event.data as Partial<DeviceMessage> | null;
		if (message?.kind !== 'gpu-device') return;
		event.stopImmediatePropagation();
		const named = message.port
			? openRelayedDevice(message.port as unknown as RelayPort)
			: openDevice();
		current = named;
		const gone = () => {
			if (current === named) current = Promise.resolve(null);
		};
		named.then((device) => device?.lost.then(gone), gone);
		arrived();
		onNamed?.();
	});
	return async () => {
		if (!current) await arrival;
		return current;
	};
}

/**
 * Lets a worker use the device that this one uses, until the returned function is called; its promise tells
 * when the GPU is done with that work and all that was made for it is freed. The work goes through this
 * worker, so the Canvas still sees one user, and one group at a time.
 */
export function lendDevice(
	worker: { postMessage(message: unknown, transfer: Transferable[]): void },
	device: () => Promise<GpuDevice | null>,
): () => Promise<void> {
	const { port1, port2 } = new MessageChannel();
	worker.postMessage({ kind: 'gpu-device', port: port2 } satisfies DeviceMessage, [port2]);
	let service: ReturnType<typeof serveDevice> | null = null;
	let ended = false;
	let ownDevice: GpuDevice | null = null;
	void device()
		.catch(() => null)
		.then((own) => {
			if (ended) return;
			ownDevice = own;
			service = serveDevice({
				port: port1 as unknown as RelayPort,
				device: own,
				group: async (submit) => {
					submit();
					// When `own` is already relayed to the Canvas `serveDevice`, I1 single-group
					// serialization and retirement-safe drops are enforced at the Canvas hop; avoid
					// a redundant double-hop `onSubmittedWorkDone` stall between every 2 submits.
					// Confirmed retirement is still awaited on `close()` and on explicit `settled`.
					const retired = own?.relayed
						? Promise.resolve(null)
						: own!.queue.onSubmittedWorkDone().then(
								() => null,
								(error: unknown) => `gpu-device-lost:${String(error).slice(0, 200)}`,
							);
					return { error: null, retired };
				},
			});
		});
	return async () => {
		ended = true;
		if (service) {
			await service.close('returned');
			if (ownDevice?.relayed) await ownDevice.queue.onSubmittedWorkDone().catch(() => {});
			return;
		}
		port1.close();
	};
}
