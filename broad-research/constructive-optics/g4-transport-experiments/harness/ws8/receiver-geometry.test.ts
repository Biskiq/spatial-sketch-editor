import { it } from 'vitest';
import { Session } from 'node:inspector/promises';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as F from './ws5-inventory/zz-fixtures';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { createTraceHost } from '$lib/render/transport/host';
import { buildCausticPublication } from '$lib/render/g4/publication';
import { PerspectiveCamera } from 'three';
import { plainDataAccountedBytes as pb } from '$lib/render/g4/receiver-coverage';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

const E = process.env;
it('eye', async () => {
	const build = { hall: F.buildHall, full: F.buildExhibitionFull, cabinet: F.buildCabinet }[E.SCENE ?? 'hall']!;
	const fx = await build();
	// The fixture passes a metal's base colour as diffuse albedo; production multiplies by (1 - metalness).
	const metal = new Map<string, number>([...fx.shading].map(([id, v]: any) => [id, v.metalness ?? 0]));
	const fixed = (id: string, rho: any) => rho.map((v: number) => v * (1 - (metal.get(id) ?? 0)));
	const shading = [...fx.shading].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	const reflectance = [...fx.reflectance].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	await fx.host.run(1, fx.epoch(), { ...fx.d1Job(), reflectance } as any, () => false);
	const { buildV1ReceiverGeometry } = await import('$lib/render/g4/receiver-v1-geometry');
	for (const cellSizeM of [0.5, 0.25, 0.125, 0.0625, 0.1, 0.07, 0.13, 0.11]) { const g: any = buildV1ReceiverGeometry({ scene: fx.scene, partitionGeneration: 'p', coverageRevision: 'c', contactRevision: 'k', patchSizeM: 0.5, cellSizeM, maxLeaves: 400000, underDielectric: true } as any); console.log('BENCH geo', cellSizeM, g.ok, g.reason, g.message?.slice(0, 120), g.mesh?.cells.length); }
}, 900000);
