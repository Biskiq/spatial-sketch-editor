/**
 * Browser qualification of the worker baseline: the D1 solve runs in the production
 * V1 optical worker through `createWorldOpticalQueries().diffuse`, and must equal the
 * same engine run on the main thread bit for bit. Also measures main-thread frame gaps
 * while the worker solves, the retained warm path, and that an accepted edit
 * supersedes a running solve without installing it.
 */
import type { Material, Mesh, Object3D } from 'three';
import { createWorldOpticalQueries } from '$lib/render/optics/client';
import type { DiffuseJob } from '$lib/render/diffuse/host';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { cardReceivers } from './depth-one';
import { INITIAL, lf6Specimen } from './lf6-specimen';
import { opticalWorld } from './world';

function check(assertion: unknown, message: string): asserts assertion {
	if (!assertion) throw new Error(message);
}

function job(root: Object3D, specimen: ReturnType<typeof lf6Specimen>): DiffuseJob {
	const reflectance = new Map<string, { rho: [number, number, number] }>();
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		for (const material of [mesh.material].flat() as (Material & { color?: { r: number; g: number; b: number } })[])
			if (material.color) reflectance.set(material.uuid, { rho: [material.color.r, material.color.g, material.color.b] });
	});
	return {
		options: { rays: 64, maxRays: 256 },
		reflectance: [...reflectance],
		sources: specimen.sources(),
		receivers: specimen.patches.flatMap(cardReceivers).map(({ position, normal }) => ({ position: [...position], normal: [...normal] })) as DiffuseJob['receivers'],
		gatherRays: 256,
		patches: true,
	};
}

function frameGaps(until: Promise<unknown>) {
	const gaps: number[] = [];
	let last = performance.now();
	let done = false;
	void until.finally(() => (done = true));
	return new Promise<{ frames: number; max: number; p95: number }>((resolve) => {
		const tick = (now: number) => {
			gaps.push(now - last);
			last = now;
			if (!done) requestAnimationFrame(tick);
			else {
				const sorted = [...gaps].sort((a, b) => a - b);
				resolve({ frames: gaps.length, max: sorted.at(-1) ?? 0, p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0 });
			}
		};
		requestAnimationFrame(tick);
	});
}

const identical = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

async function qualify() {
	const specimen = lf6Specimen();
	const optics = createWorldOpticalQueries(() => [specimen.root]);
	const local = opticalWorld([specimen.root]);
	const reference = new DiffuseEngine({ rays: 64, maxRays: 256 });
	const compare = async (outcome: Awaited<ReturnType<typeof optics.diffuse>>) => {
		check(outcome.status === 'published', 'worker did not publish: ' + JSON.stringify(outcome));
		await local.install();
		const j = job(specimen.root, specimen);
		const main = (await reference.update(local.scene, {
			reflectance: local.reflectance(),
			sources: j.sources,
			receivers: j.receivers,
			changes: local.take(),
			gatherRays: j.gatherRays,
		})) as DiffuseResult;
		const r = outcome.result;
		for (const key of ['direct', 'sky', 'bounceOne', 'remaining'] as const)
			check(identical(r.receivers[key], main.receivers[key]), `worker ${key} differs from main thread`);
		check(!!r.patches && identical(r.patches.b, main.patches.b), 'worker B differs');
		return { patches: r.work.patches, exchangeRays: r.work.exchange.rays, recast: r.work.exchange.recast, retainedBytes: r.work.retainedBytes, ms: Math.round(Object.values(r.work.milliseconds).reduce((a, b) => a + b, 0)), status: r.status };
	};

	// Cold publication with main-thread availability measured across it.
	const t0 = performance.now();
	const cold = optics.diffuse(job(specimen.root, specimen));
	const gaps = await frameGaps(cold);
	const coldResult = await compare(await cold);
	const coldElapsed = performance.now() - t0;

	// An accepted edit while a solve runs supersedes it; the next solve publishes once.
	const running = optics.diffuse(job(specimen.root, specimen));
	await new Promise((resolve) => setTimeout(resolve, 30));
	specimen.apply({ ...INITIAL, occluder: 'near' });
	optics.invalidate();
	const superseded = await running;
	check(superseded.status !== 'published', 'stale solve published');
	const t1 = performance.now();
	const warm = await compare(await optics.diffuse(job(specimen.root, specimen)));
	const warmElapsed = performance.now() - t1;
	check(warm.recast > 0 && warm.exchangeRays < coldResult.exchangeRays / 4, 'warm path did not retain exchange work');

	// Repaint only.
	specimen.apply({ ...INITIAL, occluder: 'near', vivid: true });
	optics.invalidate();
	const t2 = performance.now();
	const repaint = await compare(await optics.diffuse(job(specimen.root, specimen)));
	const repaintElapsed = performance.now() - t2;
	check(repaint.exchangeRays === 0, 'repaint recast exchange rays');
	optics.dispose();
	return {
		cold: { ...coldResult, elapsed: Math.round(coldElapsed), frameGaps: gaps },
		supersededStatus: superseded.status,
		warm: { ...warm, elapsed: Math.round(warmElapsed) },
		repaint: { ...repaint, elapsed: Math.round(repaintElapsed) },
		stats: optics.stats().rejectedJobs,
	};
}

(window as unknown as { d1Qualification: typeof qualify }).d1Qualification = qualify;
