/**
 * The retained diffuse solve hosted beside the optical scene in its worker. It owns
 * the engine, accumulates the bounds of every installed delta until a solve commits
 * them, and stops a running solve before any install mutates the scene it reads.
 */
import type { OpticalScene } from '../optics/scene';
import type { Epoch, OccurrenceBoundsChange } from '../optics/types';
import { DiffuseEngine, type DiffuseResult } from './engine';
import type { DiffuseOptions, DiffuseSources, Receiver, ReflectanceTable } from './types';

export type DiffuseJob = {
	options: Partial<DiffuseOptions>;
	/** Effective diffuse reflectance by drawable (Three material uuid, V1 `drawableId`). */
	reflectance: [string, { rho: [number, number, number]; labels?: string[] }][];
	sources: DiffuseSources;
	receivers: Receiver[];
	gatherRays: number;
};

export type DiffuseOutcome =
	| { status: 'published'; epoch: Epoch; result: DiffuseResult }
	| { status: 'cancelled' | 'superseded'; epoch: Epoch; reason: string };

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Every typed array a result owns, for zero-copy posting. */
export function resultTransfers(outcome: DiffuseOutcome): ArrayBuffer[] {
	if (outcome.status !== 'published') return [];
	const { patches, receivers } = outcome.result;
	return [patches.area, patches.rho, patches.h0, patches.b, patches.withheld, receivers.direct, receivers.sky, receivers.bounceOne, receivers.remaining, receivers.uncertain].map(
		(array) => array.buffer as ArrayBuffer,
	);
}

export function createDiffuseHost(scene: OpticalScene) {
	let engine: DiffuseEngine | null = null;
	let optionsKey = '';
	let pending: OccurrenceBoundsChange[] = [];
	let running: { id: number; stopped: boolean } | null = null;

	return {
		/** Called before an install touches the scene. */
		interrupt() {
			if (running) running.stopped = true;
		},
		installed(bounds: readonly OccurrenceBoundsChange[]) {
			pending.push(...bounds);
		},
		/** A failed install leaves no trustworthy retained dependency. */
		reset() {
			engine = null;
			pending = [];
		},
		cancel(id: number) {
			if (running?.id === id) running.stopped = true;
		},
		async run(id: number, epoch: Epoch, job: DiffuseJob): Promise<DiffuseOutcome> {
			if (!scene.current(epoch)) return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
			if (running) running.stopped = true;
			const token = { id, stopped: false };
			running = token;
			const key = JSON.stringify(job.options);
			if (!engine || key !== optionsKey) {
				engine = new DiffuseEngine(job.options);
				optionsKey = key;
			}
			const consumed = pending.length;
			const byDrawable = new Map(job.reflectance);
			const reflectance = new Map<string, ReflectanceTable extends ReadonlyMap<string, infer E> ? E : never>();
			for (const occurrence of scene.occurrences.values())
				for (const material of occurrence.materials) {
					const entry = material?.drawableId ? byDrawable.get(material.drawableId) : undefined;
					if (material && entry) reflectance.set(material.id, entry);
				}
			try {
				const result = await engine.update(scene, {
					reflectance,
					sources: job.sources,
					receivers: job.receivers,
					changes: pending.slice(0, consumed),
					gatherRays: job.gatherRays,
					shouldStop: () => token.stopped || !scene.current(epoch),
					pause: yieldTask,
				});
				if (result === 'cancelled')
					return { status: scene.current(epoch) ? 'cancelled' : 'superseded', epoch, reason: 'cancelled' };
				pending = pending.slice(consumed);
				return { status: 'published', epoch, result };
			} finally {
				if (running === token) running = null;
			}
		},
	};
}
