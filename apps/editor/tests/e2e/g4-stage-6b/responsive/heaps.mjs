// What the threads of a page hold on their JavaScript heaps, and where that was allocated. They share
// one space of 4 GB, so that one may be the end of all of them.

/** Follows every thread of the browser that listens at `port`; `kept` tells where what lives now comes from. */
export async function watchHeaps(port, { every = 1000 } = {}) {
	const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
	const socket = new WebSocket(webSocketDebuggerUrl);
	await new Promise((open, fail) => ((socket.onopen = open), (socket.onerror = fail)));
	const [threads, waiting] = [new Map(), new Map()];
	let serial = 0;
	const ask = (sessionId, method, params = {}) =>
		new Promise((answer) => {
			waiting.set(++serial, answer);
			socket.send(JSON.stringify({ id: serial, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
	const follow = (sessionId) => ask(sessionId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
	socket.onmessage = ({ data }) => {
		const { id, result, method, params } = JSON.parse(data);
		if (id) {
			waiting.get(id)?.(result ?? null);
			waiting.delete(id);
		} else if (method === 'Target.attachedToTarget') {
			const { sessionId, targetInfo } = params;
			if (!['page', 'worker'].includes(targetInfo.type)) return;
			const name = targetInfo.type === 'page' ? 'page' : targetInfo.url.split('?')[0].split('/').at(-1);
			threads.set(sessionId, { name: `${name}#${threads.size}`, used: 0, peak: 0, outside: 0, asked: false });
			void follow(sessionId);
			void ask(sessionId, 'HeapProfiler.startSampling', { samplingInterval: 2 ** 18 });
		} else if (method === 'Target.detachedFromTarget') threads.delete(params.sessionId);
	};
	await follow();
	const [began, log] = [performance.now(), []];
	const timer = setInterval(() => {
		for (const [sessionId, thread] of threads) {
			// A thread at work answers once it is done: what it said last stands until then.
			if (thread.asked) continue;
			thread.asked = true;
			void ask(sessionId, 'Runtime.getHeapUsage').then((heap) => {
				thread.asked = false;
				if (!heap) return;
				thread.used = Math.round(heap.usedSize / 2 ** 20);
				thread.outside = Math.round((heap.backingStorageSize ?? 0) / 2 ** 20);
				thread.peak = Math.max(thread.peak, thread.used);
			});
		}
		log.push([Math.round((performance.now() - began) / 1000), [...threads.values()].reduce((sum, { used }) => sum + used, 0), Object.fromEntries([...threads.values()].filter(({ used }) => used > 20).map(({ name, used, outside }) => [name, [used, outside]]))]);
	}, every);
	return {
		log,
		/** In MB, of each thread that holds more than `least`: by the function that allocated, and who called it. */
		async kept(least = 100, rows = 25) {
			const told = {};
			for (const [sessionId, { name, used }] of threads) {
				if (used < least) continue;
				await ask(sessionId, 'HeapProfiler.collectGarbage');
				const sampled = await ask(sessionId, 'HeapProfiler.getSamplingProfile');
				if (!sampled) continue;
				const sums = new Map();
				const walk = ({ callFrame, selfSize, children }, above) => {
					const at = `${callFrame.functionName || '·'}@${callFrame.url.split('?')[0].split('/').at(-1)}:${callFrame.lineNumber + 1}`;
					const path = [at, ...above];
					const key = path.slice(0, 7).join(' < ');
					if (selfSize) sums.set(key, (sums.get(key) ?? 0) + selfSize);
					for (const child of children) walk(child, path);
				};
				walk(sampled.profile.head, []);
				told[name] = [...sums].sort((a, b) => b[1] - a[1]).slice(0, rows).map(([path, bytes]) => [+(bytes / 2 ** 20).toFixed(1), path]);
			}
			return told;
		},
		close() {
			clearInterval(timer);
			socket.close();
		},
	};
}
