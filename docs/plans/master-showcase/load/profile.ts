// Separate diagnostic build, no timing claims. Nearest mapped repository caller per sample.
import { readFileSync } from 'node:fs';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import type { CDPSession } from '@playwright/test';

const maps = new Map<string, TraceMap>();
const base = 'http://127.0.0.1:4626/_app/immutable/';
export async function begin(cdp: CDPSession) {
	await cdp.send('Profiler.enable');
	await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
	await cdp.send('Profiler.start');
}

export async function finish(cdp: CDPSession) {
	const { profile } = await cdp.send('Profiler.stop');
	await cdp.send('Profiler.disable');
	const labels = new Map<number, string>();
	const parents = new Map<number, number>();
	for (const node of profile.nodes) {
		for (const id of node.children ?? []) parents.set(id, node.id);
		const { url, functionName, lineNumber, columnNumber } = node.callFrame;
		if (functionName.startsWith('(')) labels.set(node.id, functionName);
		if (!url.startsWith(base) || lineNumber < 0 || columnNumber < 0) continue;
		const path = new URL(url).pathname;
		const map =
			maps.get(path) ??
			new TraceMap(readFileSync('apps/editor/.svelte-kit/output/client' + path + '.map', 'utf8'));
		maps.set(path, map);
		const source = originalPositionFor(map, { line: lineNumber + 1, column: columnNumber }).source;
		if (!source || source.includes('node_modules')) continue;
		const key = source.replace(/^(\.\.\/)+/, '');
		if (/^(src|packages)\//.test(key)) labels.set(node.id, key);
	}
	const counts: Record<string, number> = {};
	for (let id of profile.samples!) {
		while (!labels.has(id) && parents.has(id)) id = parents.get(id)!;
		const label = labels.get(id) ?? 'unknown';
		counts[label] = (counts[label] ?? 0) + 1;
	}
	return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}
