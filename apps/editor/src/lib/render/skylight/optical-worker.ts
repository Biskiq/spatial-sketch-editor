export function runOpticalWorker<Request, Result>(
	worker: Worker,
	request: Request,
	signal: AbortSignal,
): Promise<Result> {
	return new Promise((resolve, reject) => {
		function finish() {
			worker.terminate();
			signal.removeEventListener('abort', abort);
		}
		function abort() {
			finish();
			reject(signal.reason);
		}
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) {
			abort();
			return;
		}
		worker.onmessage = (event: MessageEvent<Result>) => {
			finish();
			resolve(event.data);
		};
		worker.onerror = (error) => {
			finish();
			reject(new Error(error.message));
		};
		try {
			worker.postMessage(request);
		} catch (error) {
			finish();
			reject(error);
		}
	});
}
