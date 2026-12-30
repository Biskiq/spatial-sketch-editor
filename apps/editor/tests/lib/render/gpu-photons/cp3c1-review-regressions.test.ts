import { describe, expect, it } from 'vitest';
import { drainSteps } from '$lib/render/optics/cooperative';
import { balanceSteps, exchanged, type BalanceInput } from '$lib/render/diffuse/balance';
import { Pacer } from '$lib/render/diffuse/pacer';
import { solve } from '$lib/render/diffuse/solve';
import { keepLinks, keptArrays, type LinkRows } from '$lib/render/diffuse/kept-links';
import { operatorRows, shared, type HeldOperator } from '$lib/render/diffuse/operator';
import {
	ANEW,
	DARK,
	DIGEST,
	SAME,
	sameParts,
	statesOf,
	type PartLight,
} from '$lib/render/gpu-photons/kept-field';
import {
	createGpuNeumannReconstructor,
	packWs6LaneShapeForGpu,
} from '$lib/render/gpu-photons/resident-reconstruct-gpu';
import { undecidedRoundingUniform } from '$lib/render/gpu-photons/resident-photons';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

describe('CP3C.1 review regressions', () => {
	describe('B1 · balance FP64 target consistency & solve uncertainty', () => {
		it('refines slow near-bipartite weak-link components to exact FP64 equilibrium', () => {
			// Two near-bipartite 40-row sides joined by a weak link (slow under plain 500-sweep Sinkhorn).
			const n = 40;
			const half = n >> 1;
			const adj = Array.from({ length: n }, () => new Map<number, number>());
			const add = (i: number, j: number, w: number) => {
				if (i === j || !(w > 0)) return;
				adj[i]!.set(j, (adj[i]!.get(j) ?? 0) + w);
				adj[j]!.set(i, (adj[j]!.get(i) ?? 0) + w);
			};
			for (let i = 0; i < half; i++) {
				for (let k = 0; k < 4; k++) add(i, half + ((i + k) % half), 1 + ((i * 7 + k) % 5) * 0.1);
			}
			// Tiny intra-side links so the component is non-bipartite but extremely slow under Sinkhorn.
			for (let i = 0; i < half; i++) {
				add(i, (i + 1) % half, 3e-6);
				add(half + i, half + ((i + 1) % half), 3e-6);
			}
			const rowPtr = new Int32Array(n + 1);
			const col: number[] = [];
			const mean: number[] = [];
			const available = new Float64Array(n);
			for (let i = 0; i < n; i++) {
				const entries = [...adj[i]!.entries()].sort((a, b) => a[0] - b[0]);
				let sum = 0;
				for (const [j, w] of entries) {
					col.push(j);
					mean.push(w);
					sum += w;
				}
				rowPtr[i + 1] = col.length;
				available[i] = sum * (i < half ? 1.05 : 0.95);
			}
			const input: BalanceInput = {
				n,
				rowPtr,
				col: Int32Array.from(col),
				mean: Float64Array.from(mean),
				available,
			};
			const bal = drainSteps(balanceSteps(input, new Pacer()));
			expect(bal.report.components).toHaveLength(1);
			expect(bal.report.components[0]!.outcome).toBe('settled');
			let maxMisfit = 0;
			for (let i = 0; i < n; i++) {
				let sum = 0;
				for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
					sum += exchanged(bal, mean[e]!, i, col[e]!);
				maxMisfit = Math.max(maxMisfit, Math.abs(available[i]! / sum - 1));
			}
			expect(maxMisfit).toBeLessThan(1e-12);
		});

		it('refines scaled weak-link components identically from 2^0 down to 2^-32 and yields cooperatively', () => {
			const n = 40;
			const half = n >> 1;
			const adj = Array.from({ length: n }, () => new Map<number, number>());
			const add = (i: number, j: number, w: number) => {
				if (i === j || !(w > 0)) return;
				adj[i]!.set(j, (adj[i]!.get(j) ?? 0) + w);
				adj[j]!.set(i, (adj[j]!.get(i) ?? 0) + w);
			};
			for (let i = 0; i < half; i++) {
				for (let k = 0; k < 4; k++) add(i, half + ((i + k) % half), 1 + ((i * 7 + k) % 5) * 0.1);
			}
			for (let i = 0; i < half; i++) {
				add(i, (i + 1) % half, 3e-6);
				add(half + i, half + ((i + 1) % half), 3e-6);
			}
			const rowPtr = new Int32Array(n + 1);
			const col: number[] = [];
			const baseMean: number[] = [];
			const baseAvail = new Float64Array(n);
			for (let i = 0; i < n; i++) {
				const entries = [...adj[i]!.entries()].sort((a, b) => a[0] - b[0]);
				let sum = 0;
				for (const [j, w] of entries) {
					col.push(j);
					baseMean.push(w);
					sum += w;
				}
				rowPtr[i + 1] = col.length;
				baseAvail[i] = sum * (i < half ? 1.05 : 0.95);
			}
			for (const exp of [0, -12, -24, -32]) {
				const factor = 2 ** exp;
				const input: BalanceInput = {
					n,
					rowPtr,
					col: Int32Array.from(col),
					mean: Float64Array.from(baseMean, (v) => v * factor),
					available: Float64Array.from(baseAvail, (v) => v * factor),
				};
				let yields = 0;
				const gen = balanceSteps(input, new Pacer());
				let step = gen.next();
				while (!step.done) {
					yields++;
					step = gen.next();
				}
				const bal = step.value;
				expect(yields).toBeGreaterThan(0);
				expect(bal.report.components).toHaveLength(1);
				expect(bal.report.components[0]!.outcome).toBe('settled');
				let maxMisfit = 0;
				for (let i = 0; i < n; i++) {
					let sum = 0;
					for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
						sum += exchanged(bal, input.mean[e]!, i, col[e]!);
					maxMisfit = Math.max(maxMisfit, Math.abs(input.available[i]! / sum - 1));
				}
				expect(maxMisfit).toBeLessThan(1e-12);
			}
		});

		it('exposes perturbed q and propagates op.off uncertainty into settledLocally', () => {
			const op = {
				n: 2,
				rowPtr: Int32Array.of(0, 1, 2),
				col: Int32Array.of(1, 0),
				value: Float64Array.of(0.5, 0.5),
				area: Float64Array.of(1, 1),
				rowSum: Float64Array.of(0.5, 0.5),
				observed: Float64Array.of(0.5, 0.5),
				off: Float64Array.of(0.05, 0.05, 0.05, 0.05, 0.05, 0.05),
				projectionMass: 0,
				rawMass: 1,
				projection: 'balance' as const,
				balanceSweeps: 1,
				balance: [],
				generation: 1,
				bytes: 0,
			};
			const rho = new Float64Array(6).fill(0.8);
			const h0 = new Float64Array(6).fill(1);
			const sol = solve(op, rho, h0, null, { tolerance: 1e-3, maxSweeps: 50, solver: 'sweep' });
			// Unperturbed q is 0.4; perturbed qUsed must be strictly greater than 0.4.
			expect(sol.q).toBeGreaterThan(0.4);
			// Because op.off = 0.05 produces stray >> 1e-3 * |x|, settledLocally must be false.
			expect(sol.settledLocally).toBe(false);
		});
	});

	describe('B2 · retained solve recertification after bright patch removal', () => {
		it('rejects stale cached solve when removing a bright patch lowers the active peak', async () => {
			const empty = {
				accepted: 1,
				uncertain: 0,
				lost: 0,
				seats: new Uint32Array(0),
				hits: new Uint32Array(0),
				through: new Uint32Array(0),
				open: new Uint32Array(0),
				dimmed: [],
			};
			const saw = (to: number) => ({
				...empty,
				seats: Uint32Array.of(to),
				hits: Uint32Array.of(4),
				through: Uint32Array.of(4),
			});
			const makeRows = (withBright: boolean): LinkRows => {
				const names = withBright ? ['bright', 'p0', 'p1'] : ['p0', 'p1'];
				const patchAt = Int32Array.of(withBright ? 0 : -1, withBright ? 1 : 0, withBright ? 2 : 1);
				const sums = withBright ? [[empty], [saw(2)], [saw(1)]] : [[saw(2)], [saw(1)]];
				return {
					names,
					covered: new Float64Array(names.length).fill(1),
					shares: new Float64Array(names.length).fill(0.5),
					sums,
					patchAt,
					fog: undefined,
				};
			};
			let solveCalls = 0;
			const assemble = async (only: Uint32Array) => {
				const n = only.length;
				return {
					count: n,
					steps: 1,
					off: 0,
					components: [],
					parts: new Uint32Array(4 * n),
					proof: { walks: 0, bytes: 0, milliseconds: 0 },
					host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
					rows: Float32Array.from({ length: 12 * n }, (_, k) => (k % 12 === 3 ? 1 : 1)),
					held: {
						there: () => true,
						join: () => {},
						rows: async () => ({
							ends: new Uint32Array(0),
							gives: new Float32Array(0),
							off: new Float32Array(4 * n),
						}),
						solve: async (asked: { readonly b: Float64Array }) => {
							solveCalls++;
							const peak = Math.max(...asked.b.map(Math.abs));
							// Simulate a loose solve certified at 1e-3 * peak (e.g. bound = 3840 when peak = 1e9).
							const bound = peak > 1e6 ? 3840 : 1e-5;
							return {
								x: asked.b.map((v: number) => (peak > 1e6 && v < 10 ? v : 2 * v)),
								residual: bound * 0.1,
								bound,
								q: 0.5,
								steps: 10,
								solved: n,
								settled: true,
								floorPeak: peak,
							};
						},
					},
				};
			};
			const first = (await keepLinks(makeRows(true), [], assemble))!;
			const bBefore = Float64Array.of(1e9, 1e9, 1e9, 1, 1, 1, 0, 0, 0);
			const passesBefore = new Float64Array(9).fill(0.5);
			const sol1 = (await first.links.held.solve({
				passes: passesBefore,
				b: bBefore,
				x0: null,
				grey: false,
				tolerance: 1e-3,
				checkpoint: async () => {},
			}))!;
			expect(sol1.settled).toBe(true);
			expect(solveCalls).toBe(1);

			// Remove the bright patch; surviving p0/p1 must NOT reuse the stale bound=3840 solve.
			const second = (await keepLinks(makeRows(false), [first], assemble))!;
			const bAfter = Float64Array.of(1, 1, 1, 0, 0, 0);
			const passesAfter = new Float64Array(6).fill(0.5);
			const sol2 = (await second.links.held.solve({
				passes: passesAfter,
				b: bAfter,
				x0: null,
				grey: false,
				tolerance: 1e-3,
				checkpoint: async () => {},
			}))!;
			expect(solveCalls).toBe(2);
			expect(sol2.bound).toBeLessThan(1e-3);
			expect(sol2.x[0]).toBe(2);
		});
	});

	describe('B3 · closed-row support, mapping-sensitive memo, exact field & operator identity', () => {
		it('counts only emitted links to closed patches and validates operatorRows structure', async () => {
			const one = {
				accepted: 1,
				uncertain: 0,
				lost: 0,
				seats: new Uint32Array(0),
				hits: new Uint32Array(0),
				through: new Uint32Array(0),
				open: new Uint32Array(0),
				dimmed: [],
			};
			const row = { ...one, dimmed: [{ k: 0, seat: 1, left: [1e-7, 1e-7, 1e-7] as [number, number, number], distance: 1 }] };
			expect(shared(1, 1e-7)).toBe(0);
			const r = (await keepLinks(
				{
					names: ['a', 'b'],
					covered: Float64Array.of(1, 1),
					shares: Float64Array.of(1, 1),
					sums: [[row], [one]],
					patchAt: Int32Array.of(0, 1),
					fog: undefined,
				},
				[],
				async () => ({
					count: 0,
					steps: 0,
					off: 0,
					proof: { walks: 0, bytes: 0, milliseconds: 0 },
					host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
					rows: new Float32Array(24),
					parts: new Uint32Array(8),
					components: [],
					held: {
						join() {},
						there() {
							return true;
						},
						rows: async () => ({
							ends: new Uint32Array(0),
							gives: new Float32Array(0),
							off: new Float32Array(8),
						}),
						solve: async () => null,
					},
				}),
			))!;
			expect(r.links.count).toBe(0);
			expect((await r.links.held.rows())!.ends.length / 2).toBe(0);

			// Mixed closed destinations: one real closed destination + one dimmed 1e-7 destination that rounds to 0.
			const mixedRow = {
				...one,
				seats: Uint32Array.of(1),
				hits: Uint32Array.of(1),
				through: Uint32Array.of(1),
				dimmed: [{ k: 0, seat: 2, left: [1e-7, 1e-7, 1e-7] as [number, number, number], distance: 1 }],
			};
			const mixedRows = new Float32Array(36);
			mixedRows[3] = 1;
			mixedRows[15] = 1;
			const mixed = (await keepLinks(
				{
					names: ['a', 'b', 'c'],
					covered: Float64Array.of(1, 1, 1),
					shares: Float64Array.of(1, 1, 1),
					sums: [[mixedRow], [one], [one]],
					patchAt: Int32Array.of(0, 1, 2),
					fog: undefined,
				},
				[],
				async () => ({
					count: 2,
					steps: 1,
					off: 0,
					proof: { walks: 0, bytes: 0, milliseconds: 0 },
					host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
					rows: mixedRows,
					parts: new Uint32Array(12),
					components: [],
					held: {
						join() {},
						there: () => true,
						rows: async () => ({
							ends: Uint32Array.of(0, 1, 1, 0),
							gives: new Float32Array(8),
							off: new Float32Array(12),
						}),
						solve: async () => null,
					},
				}),
			))!;
			expect(mixed.links.count).toBe(2);
			expect((await mixed.links.held.rows())!.ends.length / 2).toBe(2);

			// Corrupt held operator (out-of-range endpoint) must return null from operatorRows.
			const badOp = {
				n: 2,
				nonzeros: 1,
				area: Float64Array.of(1, 1),
				rowSum: Float64Array.of(0, 0),
				observed: Float64Array.of(0, 0),
				parts: new Uint32Array(8),
				projectionMass: 0,
				rawMass: 0,
				projection: 'balance' as const,
				balanceSweeps: 0,
				balance: [],
				bytes: 0,
				links: {
					there: () => true,
					join: () => {},
					rows: async () => ({
						ends: Uint32Array.of(0, 99),
						gives: Float32Array.of(1, 1, 1, 0),
						off: new Float32Array(8),
					}),
					solve: async () => null,
				},
			} as unknown as HeldOperator;
			expect(await operatorRows(badOp)).toBeNull();
		});

		it('keys sameParts by mapping and confirms field identity beyond 4 hash words', () => {
			const shape = {
				areas: Float64Array.of(1, 1),
				components: [0, 1].map((i) => ({
					globalIndices: [i],
					pcg: { invalid: false, a: [], b: [], quarter: [] },
				})),
			} as unknown as Parameters<typeof packWs6LaneShapeForGpu>[0];
			const op = packWs6LaneShapeForGpu(shape);
			const next = packWs6LaneShapeForGpu(shape);
			expect([...sameParts(op, next, Uint32Array.of(0, 1))]).toEqual([0, 1]);
			expect([...sameParts(op, next, Uint32Array.of(1, 0))]).toEqual([1, 0]);

			// All-zero 4 hash words with nonzero flag = 1 must NOT be treated as DARK.
			const collidingNonzero: PartLight = {
				key: 'k',
				digests: Uint32Array.of(0, 0, 0, 0, 1, 0, 0, 0, 0, 0),
				extra: null,
			};
			expect(DIGEST).toBe(5);
			expect([...statesOf(op, collidingNonzero, null)]).toEqual([ANEW, DARK]);

			// Equal digests with unequal canonical data must miss (ANEW), not hit (SAME).
			const a: PartLight = {
				key: 'k',
				digests: Uint32Array.of(7, 8, 9, 10, 1, 0, 0, 0, 0, 0),
				extra: null,
				canonical: [Uint32Array.of(1, 2), Uint32Array.of(0)],
			};
			const b: PartLight = {
				key: 'k',
				digests: Uint32Array.of(7, 8, 9, 10, 1, 0, 0, 0, 0, 0),
				extra: null,
				canonical: [Uint32Array.of(1, 3), Uint32Array.of(0)],
			};
			const cellThen = Uint32Array.of(0, 1);
			const same = sameParts(op, op, cellThen);
			expect([...statesOf(op, b, { operator: op, light: a, same, cellThen })]).toEqual([ANEW, SAME]);
			expect([
				...statesOf(op, a, { operator: op, light: a, same, cellThen, confirm: () => false }),
			]).toEqual([ANEW, SAME]);
		});
	});

	describe('B4 · reconstructor memory admission, exception safety, and teardown fencing', () => {
		it('charges exact peak GPU bytes and leaks zero buffers or leases under faults and pending release', async () => {
			const shape = {
				areas: Float64Array.of(1, 1),
				components: [0, 1].map((i) => ({
					globalIndices: [i],
					pcg: { invalid: false, a: [], b: [], quarter: [] },
				})),
			} as unknown as Parameters<typeof packWs6LaneShapeForGpu>[0];
			const operator = packWs6LaneShapeForGpu(shape);

			for (const mode of ['none', 'throw-2', 'write', 'throw-5', 'release-pending'] as const) {
				const { device, alive } = fakeDevice();
				const cap = createOpticalCapacity({ gpu: 1e7, cpu: 1e7 });
				const rec = await createGpuNeumannReconstructor(device, cap);
				expect(rec).not.toBeNull();
				let n = 0;
				let createdBytes = 0;
				const create = device.createBuffer;
				device.createBuffer = (a) => {
					if (mode === `throw-${++n}`) throw new Error('inject-throw');
					createdBytes += a.size;
					return create(a);
				};
				if (mode === 'write') {
					device.queue.writeBuffer = () => {
						throw new Error('inject-write');
					};
				}
				const run = rec!.reconstructLanes({
					operator,
					gpuLightDf: { size: 384 } as never,
					laneCount: 24,
					nonnegative: [],
					readback: false,
					keepOnGpu: true,
					told: 3,
				});
				if (mode === 'release-pending') rec!.release();
				const solved = await run.catch(() => null);
				if (mode === 'none') {
					expect(cap.stats().peak.gpu).toBe(createdBytes);
				}
				if (mode === 'release-pending') {
					expect(cap.stats().cacheCount).toBe(0);
					expect(alive.size).toBe(0);
				}
				if (mode !== 'release-pending') rec!.release();
				solved?.gpuSolvedDf?.destroy();
				solved?.gpuLease?.release();
				await new Promise((r) => setTimeout(r, 10));
				expect(cap.held()).toEqual({ gpu: 0, cpu: 0 });
				expect(alive.size).toBe(0);
				expect(cap.stats().cacheCount).toBe(0);
			}
		});

		it('delays operator buffer destruction until pinned warm-cache readers finish', async () => {
			const shape = {
				areas: Float64Array.of(1, 1),
				components: [0, 1].map((i) => ({
					globalIndices: [i],
					pcg: { invalid: false, a: [], b: [], quarter: [] },
				})),
			} as unknown as Parameters<typeof packWs6LaneShapeForGpu>[0];
			const operator = packWs6LaneShapeForGpu(shape);
			const { device, alive } = fakeDevice();
			const cap = createOpticalCapacity({ gpu: 1e7, cpu: 1e7 });
			const rec = (await createGpuNeumannReconstructor(device, cap))!;
			const run = () =>
				rec.reconstructLanes({
					operator,
					gpuLightDf: { name: 'caller', size: 384 } as never,
					laneCount: 24,
					nonnegative: [],
					readback: false,
					keepOnGpu: true,
					told: 3,
				});
			const first = (await run())!;
			first.gpuSolvedDf?.destroy();
			first.gpuLease?.release();

			const bind = device.createBindGroup;
			const destroyedBound: string[] = [];
			device.createBindGroup = (a) => {
				for (const entry of (a as { entries: readonly { resource: { buffer?: { name?: string } } }[] }).entries) {
					const buf = entry.resource?.buffer;
					if (buf?.name?.startsWith('buffer') && !alive.has(buf.name))
						destroyedBound.push(buf.name);
				}
				return bind(a);
			};
			const second = run();
			rec.release();
			const solved = await second;
			expect(destroyedBound).toEqual([]);
			expect(solved?.ok).toBe(true);
			solved?.gpuSolvedDf?.destroy();
			solved?.gpuLease?.release();
			await new Promise((r) => setTimeout(r, 10));
			expect(alive.size).toBe(0);
			expect(cap.held()).toEqual({ gpu: 0, cpu: 0 });
		});

		it('includes asked.passes in keptArrays memory accounting', async () => {
			const empty = {
				accepted: 1,
				uncertain: 0,
				lost: 0,
				seats: new Uint32Array(0),
				hits: new Uint32Array(0),
				through: new Uint32Array(0),
				open: new Uint32Array(0),
				dimmed: [],
			};
			const r = (await keepLinks(
				{
					names: ['a'],
					covered: Float64Array.of(1),
					shares: Float64Array.of(1),
					sums: [[empty]],
					patchAt: Int32Array.of(0),
					fog: undefined,
				},
				[],
				async () => ({
					count: 0,
					steps: 0,
					off: 0,
					proof: { walks: 0, bytes: 0, milliseconds: 0 },
					host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
					rows: new Float32Array(12),
					parts: new Uint32Array(4),
					components: [],
					held: {
						join() {},
						there: () => true,
						rows: async () => ({
							ends: new Uint32Array(0),
							gives: new Float32Array(0),
							off: new Float32Array(4),
						}),
						solve: async (asked) => ({
							x: asked.b.slice(),
							residual: 0,
							bound: 0,
							q: 0,
							steps: 1,
							solved: 1,
							settled: true,
						}),
					},
				}),
			))!;
			const beforeBytes = [...keptArrays(r)].reduce((s, a) => s + a.byteLength, 0);
			await r.links.held.solve({
				passes: Float64Array.of(0.5, 0.5, 0.5),
				b: Float64Array.of(1, 1, 1),
				x0: null,
				grey: false,
				tolerance: 1e-3,
				checkpoint: async () => {},
			});
			const afterBytes = [...keptArrays(r)].reduce((s, a) => s + a.byteLength, 0);
			// passes (24 B) + b (24 B) + x (24 B) = 72 B
			expect(afterBytes - beforeBytes).toBe(72);
		});
	});

	describe('B5 · CPU undecided rounding unbiasedness across run seeds', () => {
		it('varies across independent run seeds and sources at (0, 0, lane=0) with mean ~0.5', () => {
			const uA = undecidedRoundingUniform('seed-A', 'sun', 0, 0, 0);
			const uB = undecidedRoundingUniform('seed-B', 'sun', 0, 0, 0);
			const uSrc = undecidedRoundingUniform('seed-A', 'lamp-1', 0, 0, 0);
			expect(uA).toBeGreaterThanOrEqual(0);
			expect(uA).toBeLessThan(1);
			expect(uA).not.toBe(0);
			expect(uA).not.toBe(uB);
			expect(uA).not.toBe(uSrc);
			// Deterministic on replay:
			expect(undecidedRoundingUniform('seed-A', 'sun', 0, 0, 0)).toBe(uA);
			// Empirical unbiasedness across 4000 independent run seeds at (0, 0, 0):
			let sum = 0;
			const N = 4000;
			for (let s = 0; s < N; s++) sum += undecidedRoundingUniform(`run-${s}`, 'sun', 0, 0, 0);
			const mean = sum / N;
			expect(Math.abs(mean - 0.5)).toBeLessThan(0.02);
		});
	});
});
