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
 * One device for all that ask, until it is lost. That there is none for now is no answer to keep: the
 * owner may name another at any time, and whoever asks then must be given that one.
 */
export function keepDevice(
	open: () => Promise<GpuDevice | null>,
): (() => Promise<GpuDevice | null>) & {
	/** What was asked for and not lost since, without asking. */
	opened(): Promise<GpuDevice | null> | null;
} {
	let opened: Promise<GpuDevice | null> | null = null;
	const ask = () => {
		if (opened) return opened;
		const own = open();
		opened = own;
		const forget = () => {
			if (opened === own) opened = null;
		};
		own.then((made) => (made ? void made.lost.then(forget, forget) : forget()), forget);
		return own;
	};
	return Object.assign(ask, { opened: () => opened });
}

/**
 * The device that whoever made this worker names for it. After that one is lost there is none until
 * another is named, as when its World moves to another Canvas. Must listen before anyone else does.
 */
export function deviceFromOwner(
	scope: WorkerScope,
	/** Told of every device after it is named. */
	onNamed?: () => void,
): (() => Promise<GpuDevice | null>) & {
	/** Whether the last device that was named is lost, and no other is named yet. */
	lost(): boolean;
} {
	let lost = false;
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
		lost = false;
		const gone = () => {
			if (current !== named) return;
			current = Promise.resolve(null);
			lost = true;
		};
		named.then((device) => device?.lost.then(gone), gone);
		arrived();
		onNamed?.();
	});
	const named = async () => {
		if (!current) await arrival;
		return current;
	};
	return Object.assign(named, { lost: () => lost });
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
	void device()
		.catch(() => null)
		.then((own) => {
			if (ended) return;
			service = serveDevice({
				port: port1 as unknown as RelayPort,
				device: own,
				group: async (submit) => {
					submit();
					// Preserve CP3A's confirmed-retirement contract across relayed devices:
					// never report a group retired until `onSubmittedWorkDone()` actually settles,
					// so buffers and planner reservations stay charged until confirmed retirement
					// or actual device loss.
					const retired = own!.queue.onSubmittedWorkDone().then(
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
			return;
		}
		port1.close();
	};
}
