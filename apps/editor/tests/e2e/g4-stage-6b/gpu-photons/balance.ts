/**
 * How the diffuse exchange of the gallery balances, by a proof that owes nothing to the sweeps:
 *
 *   node ../../node_modules/vite-node/vite-node.mjs --config vitest.config.ts tests/e2e/g4-stage-6b/gpu-photons/balance.ts
 *
 * The budgets of a part can be met on its links just when a flow from its rows to its columns takes
 * all of them. The smallest cut names the rows that cannot. Prints one line of JSON per channel.
 *
 * `short` is what the greatest flow leaves over, `missing` what the scaled and guarded exchange does.
 * They are not the same: the second is never less, and nothing here says that scaling attains the
 * first. `room` is what the flow may have overlooked, since it stops at links with less left than that,
 * and `gap` how far the flow and the cut that bounds it are apart: a proof is good to the greater one.
 */
import { balanceComponents, balanceSteps, exchanged, type BalanceInput } from '$lib/render/diffuse/balance';
import { DiffuseEngine, type DiffuseSolve } from '$lib/render/diffuse/engine';
import { chordModeWeight, hasChromaticChords, type RayRow } from '$lib/render/diffuse/exchange';
import { coveredArea } from '$lib/render/diffuse/operator';
import { Pacer } from '$lib/render/diffuse/pacer';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildExhibitionFull } from '../../../lib/render/g4/ws5-inventory/fixtures';
import { gallerySources, matteRows } from '../gpu-parity/gallery-sources';

/** The paired areas of one channel, added up from the rays themselves. */
function pairedAreas(solve: DiffuseSolve, channel: 0 | 1 | 2): BalanceInput {
	const { set, rows } = solve.state;
	const n = rows.length;
	const area = coveredArea(set, rows);
	const pairs = Array.from({ length: n }, () => new Map<number, number>());
	const available = new Float64Array(n);
	const weigh = (row: RayRow, k: number) => row.weight[k]! * chordModeWeight(row, k, channel, 'rgb');
	for (const [i, row] of rows.entries()) {
		const seen = new Map<number, number>();
		for (let k = 0; k < row.cast; k++) {
			const j = row.target[k]!;
			if (j >= 0) seen.set(j, (seen.get(j) ?? 0) + weigh(row, k));
		}
		let hits = 0;
		for (const [j, w] of seen) {
			hits += w;
			const half = (0.5 * area[i]! * w) / row.accepted;
			pairs[i]!.set(j, (pairs[i]!.get(j) ?? 0) + half);
			pairs[j]!.set(i, (pairs[j]!.get(i) ?? 0) + half);
		}
		available[i] = row.accepted ? (area[i]! * hits) / row.accepted : 0;
	}
	const rowPtr = new Int32Array(n + 1);
	const col: number[] = [];
	const mean: number[] = [];
	for (let i = 0; i < n; i++) {
		for (const [j, v] of [...pairs[i]!].sort(([a], [b]) => a - b)) {
			col.push(j);
			mean.push(v);
		}
		rowPtr[i + 1] = col.length;
	}
	return { n, rowPtr, col: Int32Array.from(col), mean: Float64Array.from(mean), available };
}

/** Most that a part can give over on its links, and the rows on the near side of the smallest cut. */
function most({ rowPtr, col, mean, available }: BalanceInput, group: readonly number[]) {
	const m = group.length;
	const place = new Map(group.map((i, k) => [i, k]));
	const [source, sink] = [2 * m, 2 * m + 1];
	const to: number[] = [];
	const left: number[] = [];
	const out: number[][] = Array.from({ length: 2 * m + 2 }, () => []);
	const link = (a: number, b: number, room: number) => {
		out[a]!.push(to.length);
		to.push(b);
		left.push(room);
		out[b]!.push(to.length);
		to.push(a);
		left.push(0);
	};
	let total = 0;
	for (const [k, i] of group.entries()) {
		link(source, k, available[i]!);
		link(m + k, sink, available[i]!);
		total += available[i]!;
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
			if (mean[e]! > 0 && available[col[e]!]! > 0) link(k, m + place.get(col[e]!)!, Infinity);
	}
	const least = total * 1e-13;
	let flow = 0;
	/** Links of the network, none of which may hold more than `least / m` unseen. */
	const room = (least / m) * (to.length / 2);
	const level = new Int32Array(2 * m + 2);
	for (;;) {
		level.fill(-1);
		level[source] = 0;
		const queue = [source];
		for (let at = 0; at < queue.length; at++)
			for (const e of out[queue[at]!]!)
				if (left[e]! > least / m && level[to[e]!]! < 0) {
					level[to[e]!] = level[queue[at]!]! + 1;
					queue.push(to[e]!);
				}
		if (level[sink]! < 0) break;
		const next = new Int32Array(2 * m + 2);
		const push = (v: number, room: number): number => {
			if (v === sink) return room;
			for (; next[v]! < out[v]!.length; next[v]!++) {
				const e = out[v]![next[v]!]!;
				if (!(left[e]! > least / m) || level[to[e]!] !== level[v]! + 1) continue;
				const sent = push(to[e]!, Math.min(room, left[e]!));
				if (sent > 0) {
					left[e]! -= sent;
					left[e ^ 1]! += sent;
					return sent;
				}
			}
			return 0;
		};
		for (let sent = push(source, Infinity); sent > 0; sent = push(source, Infinity)) flow += sent;
	}
	const over = group.filter((_, k) => level[k]! >= 0);
	const near = new Set<number>();
	for (const i of over)
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
			if (mean[e]! > 0 && available[col[e]!]! > 0) near.add(col[e]!);
	const sum = (rows: Iterable<number>) => [...rows].reduce((a, i) => a + available[i]!, 0);
	const excess = sum(over) - sum(near);
	return { total, short: total - flow, room, gap: Math.abs(total - flow - excess), over: over.length, near: near.size, excess, all: new Set([...over, ...near]).size };
}

/** The scales after so many sweeps of all rows, and the greatest change in the last. */
function swept({ n, rowPtr, col, mean, available }: BalanceInput, sweeps: number) {
	const scale = new Float64Array(n).fill(1);
	const moved = new Float64Array(n);
	for (let sweep = 0; sweep < sweeps; sweep++)
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) sum += mean[e]! * scale[col[e]!]!;
			if (!(sum > 0)) continue;
			const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
			moved[i] = Math.abs(factor - 1);
			scale[i]! *= factor;
		}
	return { scale, moved };
}

const { host, epoch, d1Job, ...tables } = await buildExhibitionFull(true);
let solve: DiffuseSolve | null = null;
const update = DiffuseEngine.prototype.update;
DiffuseEngine.prototype.update = async function (...input) {
	const result = await update.apply(this, input);
	solve = this.solve();
	return result;
};
const reflectance = matteRows(tables.shading)(tables.reflectance);
const solved = await host.run(1, epoch(), { ...d1Job(), reflectance, sources: await gallerySources() });
if (solved.status !== 'published' || !solve) throw new Error(JSON.stringify(solved).slice(0, 2000));
const { state } = solve as DiffuseSolve;
const chromatic = hasChromaticChords(state.rows);
for (const channel of chromatic ? ([0, 1, 2] as const) : ([0] as const)) {
	const input = pairedAreas(solve, channel);
	const from = performance.now();
	const balance = drainSteps(balanceSteps(input, new Pacer()));
	const { report } = balance;
	const ms = performance.now() - from;
	const { groups, closed } = balanceComponents(input);
	const old = swept(input, 500);
	let apart = 0;
	let peak = 0;
	for (let i = 0; i < input.n; i++)
		for (let e = input.rowPtr[i]!; e < input.rowPtr[i + 1]!; e++) {
			const j = input.col[e]!;
			const was = input.mean[e]! * old.scale[i]! * old.scale[j]!;
			apart = Math.max(apart, Math.abs(exchanged(balance, input.mean[e]!, i, j) - was));
			peak = Math.max(peak, was);
		}
	const parts = groups.map((group, g) => {
		const { outcome, entries, sweeps, witness, missing } = report.components[g]!;
		const unsettled = group.filter((i) => old.moved[i]! >= 1e-12).length;
		return { rows: group.length, entries, outcome, sweeps, witness, missing, unsettledBefore: unsettled, proof: most(input, group) };
	});
	const apartFrom = parts.filter(({ outcome, proof }) => (outcome === 'infeasible') !== proof.over > 0);
	if (apartFrom.length) process.exitCode = 1;
	const kinds: Record<string, { parts: number; rows: number; entries: number; short: number; missing: number; room: number; gap: number }> = {};
	for (const [g, { outcome, rows, entries, proof }] of parts.entries()) {
		const sum = (kinds[outcome] ??= { parts: 0, rows: 0, entries: 0, short: 0, missing: 0, room: 0, gap: 0 });
		sum.parts++;
		sum.rows += rows;
		sum.entries += entries;
		sum.short += proof.short;
		sum.room += proof.room;
		sum.gap += proof.gap;
		sum.missing += state.operator.balance[channel]!.components[g]!.missing;
	}
	const rays = state.rows.reduce((sum, row) => sum + row.cast, 0);
	const unsettledBefore = parts.reduce((sum, part) => sum + part.unsettledBefore, 0);
	console.log(JSON.stringify({ channel, rows: input.n, entries: input.col.length, rays, closed, sweeps: parts.map((part) => part.sweeps), ms: Math.round(ms), apart: apart / peak, unsettledBefore, kinds, proofApart: apartFrom.length }));
	if (process.env.VERBOSE) console.log(JSON.stringify(parts, null, 1));
}
