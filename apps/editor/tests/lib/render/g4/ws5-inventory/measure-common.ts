/**
 * G4 Stage 6b · WS5-inventory shared heap measurement helpers.
 *
 * Physical heap deltas are forced-GC observations around named allocations.
 * They are not RSS or V8 heap peaks.
 */
import { createHash } from 'node:crypto';

export type Gc = () => void;

export function requireGc(): Gc {
	const gc = (globalThis as { gc?: Gc }).gc;
	if (!gc) throw new Error('Run with NODE_OPTIONS=--expose-gc');
	return gc;
}

export function settleHeap(gc: Gc = requireGc()): number {
	for (let i = 0; i < 6; i++) gc();
	return process.memoryUsage().heapUsed;
}

export function heapUsed(): number {
	return process.memoryUsage().heapUsed;
}

export function memoryBreakdown(): {
	heapUsed: number;
	arrayBuffers: number;
	external: number;
	rss: number;
} {
	const usage = process.memoryUsage();
	return {
		heapUsed: usage.heapUsed,
		arrayBuffers: usage.arrayBuffers,
		external: usage.external,
		rss: usage.rss,
	};
}

export const MIB = 1024 * 1024;
export const mib = (bytes: number): number => +(bytes / MIB).toFixed(3);

export function sha256(data: string): string {
	return createHash('sha256').update(data).digest('hex');
}

export function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

export function timeMedian(fn: () => void, runs = 5): number {
	const times: number[] = [];
	for (let i = 0; i < runs; i++) {
		const t0 = performance.now();
		fn();
		times.push(performance.now() - t0);
	}
	return median(times);
}
