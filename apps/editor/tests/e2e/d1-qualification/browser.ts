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

/** The worker receives LF4's field as data, as the production stage sends it (`d1Inputs`). */
function cloneable(sources: DiffuseJob['sources']): DiffuseJob['sources'] {
	if (!sources.sky) return sources;
	const { sample: _sample, ...field } = sources.sky.field as typeof sources.sky.field & {
		sample?: unknown;
	};
	return { ...sources, sky: { ...sources.sky, field: field as typeof sources.sky.field } };
}

function job(root: Object3D, specimen: ReturnType<typeof lf6Specimen>): DiffuseJob {
	const reflectance = new Map<string, { rho: [number, number, number] }>();
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		for (const material of [mesh.material].flat() as (Material & {
			color?: { r: number; g: number; b: number };
		})[])
			if (material.color)
				reflectance.set(material.uuid, {
					rho: [material.color.r, material.color.g, material.color.b],
				});
	});
	return {
		options: { rays: 64, maxRays: 256 },
		reflectance: [...reflectance],
		sources: cloneable(specimen.sources()),
		receivers: specimen.patches
			.flatMap(cardReceivers)
			.map(({ position, normal }) => ({
				position: [...position],
				normal: [...normal],
			})) as DiffuseJob['receivers'],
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
				resolve({
					frames: gaps.length,
					max: sorted.at(-1) ?? 0,
					p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
				});
			}
		};
		requestAnimationFrame(tick);
	});
}

const identical = (a: ArrayLike<number>, b: ArrayLike<number>) =>
	a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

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
			check(
				identical(r.receivers[key], main.receivers[key]),
				`worker ${key} differs from main thread`,
			);
		check(!!r.patches && identical(r.patches.b, main.patches.b), 'worker B differs');
		return {
			patches: r.work.patches,
			exchangeRays: r.work.exchange.rays,
			recast: r.work.exchange.recast,
			retainedBytes: r.work.retainedBytes,
			ms: Math.round(Object.values(r.work.milliseconds).reduce((a, b) => a + b, 0)),
			status: r.status,
		};
	};

	// Cold publication with main-thread availability measured across it.
	const t0 = performance.now();
	const cold = optics.diffuse(job(specimen.root, specimen));
	const gaps = await frameGaps(cold);
	const coldResult = await compare(await cold);
	const coldElapsed = performance.now() - t0;

	// An accepted edit while a solve runs supersedes it; the next solve publishes once.
	// The running job has real work (an inserted blocker); a second accepted edit lands before it returns.
	specimen.apply({ ...INITIAL, occluder: 'far' });
	optics.invalidate();
	const running = optics.diffuse(job(specimen.root, specimen));
	await new Promise((resolve) => setTimeout(resolve, 1));
	specimen.apply({ ...INITIAL, occluder: 'near' });
	optics.invalidate();
	const superseded = await running;
	check(superseded.status !== 'published', 'stale solve published');
	const t1 = performance.now();
	const warm = await compare(await optics.diffuse(job(specimen.root, specimen)));
	const warmElapsed = performance.now() - t1;
	check(
		warm.recast > 0 && warm.exchangeRays < coldResult.exchangeRays / 4,
		'warm path did not retain exchange work',
	);

	// Repaint only.
	specimen.apply({ ...INITIAL, occluder: 'near', vivid: true });
	optics.invalidate();
	const t2 = performance.now();
	const repaint = await compare(await optics.diffuse(job(specimen.root, specimen)));
	const repaintElapsed = performance.now() - t2;
	check(repaint.exchangeRays === 0, 'repaint recast exchange rays');

	// A solve cancelled inside the worker commits nothing: the accepted move stays
	// pending there and the next solve equals the main thread taking it once.
	specimen.apply({ ...INITIAL, occluder: 'far', vivid: true });
	optics.invalidate();
	const abort = new AbortController();
	const cancelling = optics.diffuse(job(specimen.root, specimen), abort.signal);
	setTimeout(() => abort.abort('test-cancel'), 40);
	const cancelled = await cancelling;
	check(cancelled.status !== 'published', 'cancelled solve published');
	const resumed = await compare(await optics.diffuse(job(specimen.root, specimen)));

	// LF display receivers through the worker, coarse then fine, equal to the main thread.
	const sites = job(specimen.root, specimen).receivers.map(
		(r) => [...r.position] as [number, number, number],
	);
	const levels: Record<string, unknown> = {};
	for (const level of ['coarse', 'fine'] as const) {
		const display = { level, sites, charts: null, sky: null };
		const outcome = await optics.diffuse({ ...job(specimen.root, specimen), display });
		check(
			outcome.status === 'published' && !!outcome.result.display,
			`${level} display not published`,
		);
		await local.install();
		const j = job(specimen.root, specimen);
		const main = (await reference.update(local.scene, {
			reflectance: local.reflectance(),
			sources: j.sources,
			receivers: j.receivers,
			changes: local.take(),
			gatherRays: j.gatherRays,
			display,
		})) as DiffuseResult;
		const shown = outcome.result.display!;
		check(
			identical(shown.irradiance, main.display!.irradiance) &&
				shown.exponent === main.display!.exponent,
			`${level} display differs`,
		);
		levels[level] = {
			rays: shown.stats.rays,
			retained: shown.stats.retained,
			bytes: shown.stats.bytes,
		};
	}
	optics.dispose();

	// Cold reopen: a new client and worker rebuild from nothing and equal a cold engine.
	const reopened = createWorldOpticalQueries(() => [specimen.root]);
	const fresh = opticalWorld([specimen.root]);
	await fresh.install();
	const j = job(specimen.root, specimen);
	const cold2 = await reopened.diffuse(j);
	check(cold2.status === 'published', 'reopen did not publish');
	const main2 = (await new DiffuseEngine({ rays: 64, maxRays: 256 }).update(fresh.scene, {
		reflectance: fresh.reflectance(),
		sources: j.sources,
		receivers: j.receivers,
		changes: fresh.take(),
		gatherRays: j.gatherRays,
	})) as DiffuseResult;
	check(
		identical(cold2.result.patches!.b, main2.patches.b),
		'reopened worker differs from a cold engine',
	);
	check(cold2.result.work.exchange.retained === 0, 'reopened worker retained a previous epoch');
	reopened.dispose();

	// Geometry that becomes incomplete while the worker solves (a stand-in arrives)
	// makes the reply unfit at the client's final reply boundary.
	let incomplete: string | null = null;
	const guarded = createWorldOpticalQueries(() => [specimen.root], () => false, () => incomplete);
	const pendingReply = guarded.diffuse(job(specimen.root, specimen));
	await new Promise((resolve) => setTimeout(resolve, 50));
	incomplete = 'stand-in';
	const late = await pendingReply;
	check(late.status === 'superseded' && late.reason === 'incomplete-world:stand-in', 'incomplete reply installed: ' + JSON.stringify(late));
	incomplete = null;
	const recovered = await guarded.diffuse(job(specimen.root, specimen));
	check(recovered.status === 'published', 'complete world did not publish after recovery');
	guarded.dispose();
	return {
		incompleteReply: late.reason,
		cancelled: { status: cancelled.status, resumed },
		display: levels,
		cold: { ...coldResult, elapsed: Math.round(coldElapsed), frameGaps: gaps },
		supersededStatus: superseded.status,
		warm: { ...warm, elapsed: Math.round(warmElapsed) },
		repaint: { ...repaint, elapsed: Math.round(repaintElapsed) },
		stats: optics.stats().rejectedJobs,
	};
}

(window as unknown as { d1Qualification: typeof qualify }).d1Qualification = qualify;
