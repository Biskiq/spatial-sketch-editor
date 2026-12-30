/**
 * The aerial table takes as long as the sky's field, and neither needs the other. A second worker
 * builds it meanwhile. Whatever goes wrong there, `null` has the caller build it itself.
 */
import type { AerialTable } from './atmosphere/spectral/aerial';
import type { RecipeTables } from './atmosphere/spectral/multiple';
import type { AerialWork } from './atmosphere/spectral/world';
import type { AerialReply, AerialRequest } from './geographic-aerial.worker';

export type AerialWorkerLike = {
	postMessage(message: AerialRequest): void;
	terminate(): void;
	onmessage: ((event: { readonly data: AerialReply }) => void) | null;
	onerror: ((event: never) => void) | null;
};

/** It holds a copy of the recipe's tables, some 20 MB, so it goes when it is not used. */
const IDLE_MS = 5_000;
/** The table takes under a second; a worker that is silent for so long will not answer. */
const REPLY_MS = 10_000;

const spawnWorker = (): AerialWorkerLike | null =>
	typeof Worker === 'undefined'
		? null
		: (new Worker(new URL('./geographic-aerial.worker.ts', import.meta.url), {
				type: 'module',
			}) as unknown as AerialWorkerLike);

export function createAerialBuilder(spawn: () => AerialWorkerLike | null = spawnWorker) {
	let worker: AerialWorkerLike | null = null;
	let broken = false;
	/** The tables it has. */
	let sent: RecipeTables | null = null;
	let serial = 0;
	let waiting: { readonly id: number; give(aerial: AerialTable | null): void } | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const release = (): void => {
		clearTimeout(timer);
		worker?.terminate();
		worker = null;
		sent = null;
		waiting?.give(null);
		waiting = null;
	};
	const fail = (): void => {
		broken = true;
		release();
	};
	const open = (): AerialWorkerLike | null => {
		if (worker || broken) return worker;
		try {
			worker = spawn();
		} catch {
			worker = null;
		}
		if (!worker) {
			broken = true;
			return null;
		}
		worker.onerror = fail;
		worker.onmessage = ({ data }) => {
			if (waiting?.id !== data.id) return;
			clearTimeout(timer);
			timer = setTimeout(release, IDLE_MS);
			const { give } = waiting;
			waiting = null;
			give(data.aerial);
		};
		return worker;
	};

	return {
		/** Starts the worker ahead of its first work. */
		warm(): void {
			if (!open() || waiting) return;
			clearTimeout(timer);
			timer = setTimeout(release, REPLY_MS);
		},
		/** The table of this work, or `null`. One at a time. */
		build({ tables, ...work }: AerialWork): Promise<AerialTable | null> {
			const helper = waiting ? null : open();
			if (!helper) return Promise.resolve(null);
			clearTimeout(timer);
			timer = setTimeout(fail, REPLY_MS);
			const id = ++serial;
			return new Promise((give) => {
				waiting = { id, give };
				helper.postMessage(sameTables(sent, tables) ? { id, work } : { id, tables, work });
				sent = tables;
			});
		},
		release,
	};
}

/** The tables of a recipe are put together anew each time, of the same parts. */
const sameTables = (a: RecipeTables | null, b: RecipeTables): boolean =>
	a !== null &&
	a.medium.recipeKey === b.medium.recipeKey &&
	a.directional === b.directional &&
	a.multiple === b.multiple &&
	a.columns === b.columns;
