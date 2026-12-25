import { it, vi } from 'vitest';
vi.mock('$lib/render/diffuse/operator', async (orig) => {
	const real: any = await orig();
	return { ...real, operatorSteps: (...a: any[]) => { (globalThis as any).__d1state = { set: a[0], rows: a[1] }; return real.operatorSteps(...a); } };
});
import * as F from './ws5-inventory/zz-fixtures';
import * as oldOp from '$lib/render/diffuse/zz-operator-old';
import * as newOp from '$lib/render/diffuse/operator';
import { hasChromaticChords } from '$lib/render/diffuse/exchange';
it('parity', async () => {
	for (const build of [F.buildHall, F.buildExhibitionFull, F.buildCabinet]) {
		const fx = await build();
		const spy: any = {};
		const engine: any = (fx.host as any).engine ?? null;
		await fx.host.run(1, fx.epoch(), fx.d1Job(), () => false);
		const st = (globalThis as any).__d1state ;
		if (!st) throw new Error('no state');
		for (const mode of ['clamp', 'balance'] as const) {
			const t0 = performance.now(); const a = oldOp.buildOperator(st.set, st.rows, 1, mode);
			const t1 = performance.now(); const b = newOp.buildOperator(st.set, st.rows, 1, mode); const t2 = performance.now();
			let worst = 0;
			const max = Math.max(...Array.from(a.rowSum));
			const at = new Map<number, number>(); for (let i = 0; i < a.n; i++) for (let e = a.rowPtr[i]!; e < a.rowPtr[i + 1]!; e++) at.set(i * a.n + a.col[e]!, e);
			let extra = 0;
			for (let i = 0; i < b.n; i++) for (let e = b.rowPtr[i]!; e < b.rowPtr[i + 1]!; e++) { const o = at.get(i * b.n + b.col[e]!); if (o === undefined) { extra++; continue; } for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(oldOp.operatorValue(a, o, c) - newOp.operatorValue(b, e, c)) / max); at.delete(i * b.n + b.col[e]!); }
			let lost = 0; for (const e of at.values()) lost = Math.max(lost, a.value[e]!);
			console.log('PARITY', fx.name, mode, 'chroma', hasChromaticChords(st.rows), 'n', a.n, 'nnz', a.col.length, b.col.length, 'extra', extra, 'lost', at.size, lost, 'worst', worst, 'sweeps', a.balanceSweeps, b.balanceSweeps, 'mass', a.projectionMass, b.projectionMass, a.rawMass, b.rawMass, 'ms', (t1 - t0).toFixed(0), (t2 - t1).toFixed(0));
		}
	}
}, 300000);
