/**
 * G4 C1e · whether what the device solve proves holds, asked of made-up exchanges that it is free to
 * get wrong: far weak links, dark rows, light of both signs, rows that see nothing, rows that lose
 * almost nothing. The reference owes nothing to any solver of the renderer: elimination in 64 bits of
 * the operator in 64 bits, whose areas the device holds rounded to 32, with what patches pass on and
 * what comes to them not rounded either.
 */
import { openDevice, USAGE, type GpuBuffer, type GpuDevice } from '$lib/render/gpu-view/device';
import {
	openOperatorKernels,
	solveLinks,
	SOLVE_VECTORS,
	type OperatorScope,
} from '$lib/render/gpu-photons/resident-operator';

type Exchange = {
	readonly n: number;
	/** Areas that two patches exchange, the lower first. */
	readonly links: readonly (readonly [number, number, number])[];
	/** What a patch passes on over its area, and what comes to it, three colours each. */
	readonly passes: Float64Array;
	readonly b: Float64Array;
};
export type Certified = {
	readonly name: string;
	/** `null` where no weight shrinks, which a lossless exchange must come to. */
	readonly solved: null | {
		readonly settled: boolean;
		readonly steps: number;
		readonly q: number;
		readonly bound: number;
		/** Greatest error against the reference, and that where the reference is not greatest. */
		readonly error: number;
		readonly peak: number;
		/** Greatest error of a row over what the tolerance allows its own light, or the dim floor. */
		readonly worstRow: number;
		/** Over the rows that the source does not see: greatest error and greatest light. */
		readonly remoteError: number;
		readonly remotePeak: number;
	};
};

let seed = 1;
const random = () => (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647) / 2147483647;

/** Rows along a chain, each tied to its neighbours and to a few others; `give` is what a row gives. */
function chain(n: number, degree: number, give: (i: number) => number, reach: number) {
	const links: [number, number, number][] = [];
	const seen = new Set<number>();
	for (let i = 0; i < n; i++)
		for (let k = 0; k < degree; k++) {
			const j = Math.min(n - 1, i + 1 + Math.floor(random() * reach));
			if (j === i || seen.has(i * n + j)) continue;
			seen.add(i * n + j);
			links.push([i, j, 0.1 + random()]);
		}
	// What a patch gives over must not exceed its area, which here is what `give` says it gives.
	const sum = new Float64Array(n);
	for (const [i, j, a] of links) {
		sum[i]! += a;
		sum[j]! += a;
	}
	const scale = Array.from({ length: n }, (_, i) => (sum[i]! > 0 ? Math.min(1, give(i) / sum[i]!) : 1));
	return links.map(([i, j, a]) => [i, j, a * Math.min(scale[i]!, scale[j]!)] as const);
}
function exchange(
	n: number,
	degree: number,
	{
		send = () => 0.6,
		source = () => 1,
		reach = 8,
	}: {
		send?: (i: number, c: number) => number;
		source?: (i: number, c: number) => number;
		reach?: number;
	},
): Exchange {
	const links = chain(n, degree, () => 1, reach);
	return {
		n,
		links,
		passes: Float64Array.from({ length: 3 * n }, (_, k) => send(Math.floor(k / 3), k % 3)),
		b: Float64Array.from({ length: 3 * n }, (_, k) => source(Math.floor(k / 3), k % 3)),
	};
}

const EXCHANGES: Record<string, () => Exchange> = {
	'a source at one end': () => exchange(300, 2, { source: (i) => (i < 3 ? 1e5 : 0), reach: 3 }),
	'dark but for one patch': () => exchange(200, 3, { source: (i) => (i === 7 ? 1 : 0) }),
	'light of both signs': () =>
		exchange(200, 4, { source: (i, c) => (i % 11 === 3 ? [1, 0.4, -0.2][c]! * 100 : 0) }),
	'both signs that all but cancel': () =>
		exchange(64, 6, { source: (i) => (i % 2 ? -1 : 1) * 1e4 + 1e-2 }),
	'rows that see nothing': () => {
		const made = exchange(120, 3, {});
		return { ...made, links: made.links.filter(([i, j]) => i % 5 && j % 5) };
	},
	'rows of many links': () => exchange(400, 300, { reach: 399 }),
	'ten orders of light': () => exchange(200, 3, { source: (i) => 10 ** (i % 11) * 1e-5 }),
	'loses very little': () => exchange(100, 4, { send: () => 0.995 }),
	// Two rooms with a slit between: the far one is dim by what the slit lets by.
	'a dim room behind a slit': () => {
		const made = exchange(200, 4, { source: (i) => (i < 5 ? 1e4 : 0) });
		const links = made.links.filter(([i, j]) => i < 100 === j < 100);
		return { ...made, links: [...links, [99, 100, 1e-4] as const] };
	},
	// A ring in which every row gives all it has to two others, and passes all of it on.
	'loses nothing': () => ({
		n: 100,
		links: Array.from({ length: 100 }, (_, i) => [i, (i + 1) % 100, 0.5] as const).map(
			([i, j, gives]) => [Math.min(i, j), Math.max(i, j), gives] as const,
		),
		passes: new Float64Array(300).fill(1),
		b: new Float64Array(300).fill(1),
	}),
};

/** Elimination with partial pivots, one colour. */
function exactly({ n, links, passes, b }: Exchange, c: number): Float64Array {
	const a = Array.from({ length: n }, (_, i) => {
		const row = new Float64Array(n + 1);
		row[i] = 1;
		row[n] = b[3 * i + c]!;
		return row;
	});
	for (const [i, j, gives] of links) {
		a[i]![j]! -= passes[3 * i + c]! * gives;
		a[j]![i]! -= passes[3 * j + c]! * gives;
	}
	for (let col = 0; col < n; col++) {
		let pivot = col;
		for (let r = col + 1; r < n; r++)
			if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
		[a[col], a[pivot]] = [a[pivot]!, a[col]!];
		const top = a[col]!;
		for (let r = col + 1; r < n; r++) {
			const by = a[r]![col]! / top[col]!;
			if (by) for (let k = col; k <= n; k++) a[r]![k]! -= by * top[k]!;
		}
	}
	const x = new Float64Array(n);
	for (let i = n - 1; i >= 0; i--) {
		let left = a[i]![n]!;
		for (let k = i + 1; k < n; k++) left -= a[i]![k]! * x[k]!;
		x[i] = left / a[i]![i]!;
	}
	return x;
}

function scope(device: GpuDevice, made: GpuBuffer[]): OperatorScope {
	const make = async (sizes: readonly number[], usage = USAGE.storage | USAGE.from | USAGE.to) =>
		sizes.map((size) => {
			const buffer = device.createBuffer({ size: Math.max(16, size), usage });
			made.push(buffer);
			return buffer;
		});
	return {
		objects: [],
		make,
		async filled(...data) {
			const buffers = await make(data.map((one) => one.byteLength));
			for (const [i, one] of data.entries()) device.queue.writeBuffer(buffers[i]!, 0, one);
			return buffers;
		},
		async read(from, bytes, at = 0) {
			const [to] = await make([bytes], USAGE.read | USAGE.to);
			const encoder = device.createCommandEncoder();
			encoder.copyBufferToBuffer(from, at, to!, 0, bytes);
			device.queue.submit([encoder.finish()]);
			await to!.mapAsync(1, 0, bytes);
			const read = to!.getMappedRange(0, bytes).slice(0);
			to!.unmap();
			return read;
		},
	};
}

export async function certified(tolerance: number): Promise<Certified[]> {
	const device = (await openDevice())!;
	const kernels = await openOperatorKernels(device);
	const out: Certified[] = [];
	for (const [name, make] of Object.entries(EXCHANGES)) {
		seed = 1;
		const asked = make();
		const { n, passes, b } = asked;
		const both = asked.links
			.flatMap(([i, j, gives]) => [
				[i, j, gives],
				[j, i, gives],
			])
			.sort((a, c) => a[0]! - c[0]! || a[1]! - c[1]!);
		const rows = new Uint32Array(n + 1);
		const pairs = new Uint32Array(2 * both.length);
		const gives = new Float32Array(4 * both.length);
		for (const [e, [i, j, area]] of both.entries()) {
			rows[i! + 1]!++;
			pairs.set([i!, j!], 2 * e);
			gives.set([area!, area!, area!], 4 * e);
		}
		for (let i = 0; i < n; i++) rows[i + 1]! += rows[i]!;
		const made: GpuBuffer[] = [];
		const own = scope(device, made);
		const [rowsB, pairsB, givesB] = await own.filled(rows, pairs, gives);
		const [v, stats] = await own.make([16 * SOLVE_VECTORS * n, 32]);
		const found = await solveLinks(
			device,
			kernels,
			own,
			{ patches: n, count: both.length, rows: rowsB!, pairs: pairsB!, gives: givesB! },
			{ v: v!, stats: stats!, weighed: null, last: null },
			{ passes, b, x0: null, grey: false, tolerance, checkpoint: async () => {} },
		);
		let solved: Certified['solved'] = null;
		if (found) {
			const near = new Uint8Array(n);
			for (const [i, j] of both)
				if (b[3 * j!] || b[3 * j! + 1] || b[3 * j! + 2]) near[i!] = 1;
			let [error, peak, remoteError, remotePeak, worstRow] = [0, 0, 0, 0, 0];
			const solutions = [0, 1, 2].map((c) => exactly(asked, c));
			const floor = 1e-6 * Math.max(...solutions.flatMap((one) => Array.from(one, Math.abs)));
			for (let c = 0; c < 3; c++) {
				const exact = solutions[c]!;
				for (let i = 0; i < n; i++) {
					const off = Math.abs(found.x[3 * i + c]! - exact[i]!);
					error = Math.max(error, off);
					peak = Math.max(peak, Math.abs(exact[i]!));
					worstRow = Math.max(worstRow, off / (tolerance * Math.max(Math.abs(exact[i]!), floor)));
					if (near[i]) continue;
					remoteError = Math.max(remoteError, off);
					remotePeak = Math.max(remotePeak, Math.abs(exact[i]!));
				}
			}
			const { settled, steps, q, bound } = found;
			solved = { settled, steps, q, bound, error, peak, worstRow, remoteError, remotePeak };
		}
		for (const buffer of made) buffer.destroy();
		out.push({ name, solved });
	}
	device.destroy?.();
	return out;
}
