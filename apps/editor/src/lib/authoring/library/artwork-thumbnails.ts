import { ProjectPersistenceError } from '$lib/platform/project-persistence';
import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import { decodeArtworkBitmap } from '$lib/render/artwork/artwork-decode';
import type { ArtworkBytes } from '$lib/render/artwork/artwork-scope';

export type ArtworkThumbnailLoader = (
	entry: ArtworkLibraryEntry,
	signal: AbortSignal,
) => Promise<ArtworkBytes>;

type Outcome =
	| { kind: 'ready'; canvas: HTMLCanvasElement }
	| { kind: 'unavailable' | 'retry'; reason: string };
type Job = {
	entry: ArtworkLibraryEntry;
	load: ArtworkThumbnailLoader;
	report: (outcome: Outcome) => void;
	abort: AbortController;
	canvas?: HTMLCanvasElement;
};

const EDGE = 128;
const MAX_PENDING = 2;
const MAX_READY = 32;

async function makeThumbnail(job: Job): Promise<HTMLCanvasElement> {
	const signal = job.abort.signal;
	const bytes = await job.load(job.entry, signal);
	signal.throwIfAborted();
	const bitmap = await decodeArtworkBitmap(bytes.bytes, bytes.mime, job.entry);
	try {
		signal.throwIfAborted();
		const scale = Math.min(1, EDGE / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		if (context === null) throw new Error('Artwork thumbnail is unavailable.');
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas;
	} finally {
		bitmap.close();
	}
}

/** One queue per mounted project shelf. Active work retains its slot until it settles. */
export function createArtworkThumbnails() {
	const queued = new Set<Job>();
	const active = new Set<Job>();
	const ready = new Set<Job>();

	function pump() {
		for (const job of queued) {
			if (active.size >= MAX_PENDING || active.size + ready.size >= MAX_READY) break;
			queued.delete(job);
			active.add(job);
			void makeThumbnail(job)
				.then(
					(canvas) => {
						if (job.abort.signal.aborted) {
							canvas.width = canvas.height = 0;
							return;
						}
						job.canvas = canvas;
						ready.add(job);
						job.report({ kind: 'ready', canvas });
					},
					(error: unknown) => {
						if (job.abort.signal.aborted) return;
						const retry =
							error instanceof ProjectPersistenceError &&
							(error.code === 'network' || error.status === 429 || (error.status ?? 0) >= 500);
						job.report({
							kind: retry ? 'retry' : 'unavailable',
							reason: error instanceof Error ? error.message : 'Artwork thumbnail is unavailable.',
						});
					},
				)
				.finally(() => {
					active.delete(job);
					pump();
				});
		}
	}

	return {
		request(entry: ArtworkLibraryEntry, load: ArtworkThumbnailLoader, report: Job['report']) {
			const job = { entry, load, report, abort: new AbortController() } as Job;
			queued.add(job);
			pump();
			return () => {
				job.abort.abort();
				queued.delete(job);
				ready.delete(job);
				if (job.canvas) job.canvas.width = job.canvas.height = 0;
				pump();
			};
		},
	};
}
