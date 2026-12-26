import { it } from 'vitest';
import * as F from './ws5-inventory/zz-fixtures';
import { buildV1ReceiverGeometry as now } from '$lib/render/g4/receiver-v1-geometry';
import { buildV1ReceiverGeometry as old } from '$lib/render/g4/zz-v1-old';
import { refineReceiverMesh as refineNow } from '$lib/render/g4/receiver-coverage';
import { refineReceiverMesh as refineOld } from '$lib/render/g4/zz-coverage-old';
it('parity', async () => {
	const fx = await F.buildExhibitionFull();
	const o = { scene: fx.scene, partitionGeneration: 'p', coverageRevision: 'c', contactRevision: 'k', patchSizeM: 0.5, cellSizeM: 0.25 } as any;
	const time = (f: any) => { const t = performance.now(); const v = f(); return [v, Math.round(performance.now() - t)]; };
	const [a, ta] = time(() => now(o)), [b, tb] = time(() => old(o));
	const diff = (x: any, y: any) => {
		const out: any = {};
		for (const k of ['cells', 'leafIds', 'components', 'neighbors', 'areaErrorM2', 'maxDepth', 'leafCount']) out[k] = JSON.stringify(x[k]) === JSON.stringify(y[k]);
		const p = x.faceLinks, q = y.faceLinks; let mid = 0;
		const strip = (l: any) => JSON.stringify({ ...l, fragments: l.fragments.map((f: any) => [f.lengthM, f.startChart, f.endChart]) });
		out.links = [p.length, q.length, p.filter((l: any, i: number) => strip(l) !== strip(q[i])).length];
		p.forEach((l: any, i: number) => l.fragments.forEach((f: any, j: number) => { const m = q[i].fragments[j].midpointChart; mid = Math.max(mid, Math.abs(f.midpointChart[0] - m[0]), Math.abs(f.midpointChart[1] - m[1])); }));
		out.mid = mid; out.mb = [x.estimatedBytes / 2 ** 20, y.estimatedBytes / 2 ** 20];
		return out;
	};
	console.log('PARITY', ta, tb, JSON.stringify(diff((a as any).mesh, (b as any).mesh)));
	const ids = (a as any).mesh.leafIds.filter((_: any, i: number) => i % 97 === 0).map((cellId: string) => ({ cellId }));
	console.log('PARITY refined', JSON.stringify(diff((refineNow((a as any).mesh, ids) as any).mesh, (refineOld((b as any).mesh, ids) as any).mesh)));
}, 200000);
