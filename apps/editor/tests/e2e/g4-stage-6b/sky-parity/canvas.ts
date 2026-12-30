import { openDevice } from '$lib/render/gpu-view/device';
import { serveDevice } from '$lib/render/optics/device-service';
import { offerDevice } from '$lib/render/optics/lent-device';

/** Stands in for a Canvas: this page has none, and the app solves on the device of one. */
const canvas = openDevice();
offerDevice((port) => {
	let end = () => port.close();
	void canvas.then((device) => {
		const service = serveDevice({
			port,
			device,
			group: async (submit) => {
				submit();
				return { error: null, retired: device!.queue.onSubmittedWorkDone().then(() => null) };
			},
		});
		end = () => void service.close('returned');
	});
	return () => end();
});
