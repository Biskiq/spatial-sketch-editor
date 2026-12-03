/**
 * P9 — the project shelf thumbnail queue.
 *
 * Two pending reads at a time, no third while both are in flight, and a
 * released queued job never starts. A transient storage failure is offered as
 * Retry; a terminal one is unavailable. Every settled job frees its slot so the
 * next visible thumbnail starts without a second queue.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import type { ArtworkThumbnailLoader } from '$lib/authoring/library/artwork-thumbnails';
import { createArtworkThumbnails } from '$lib/authoring/library/artwork-thumbnails';
import type { ArtworkBytes } from '$lib/render/artwork/artwork-scope';
import { ProjectPersistenceError } from '$lib/platform/project-persistence';

const entry = (index: number): ArtworkLibraryEntry => ({
	assetId: `00000000-0000-4000-8000-00000000000${index}`,
	name: `Print ${index}`,
	pixelWidth: 130,
	pixelHeight: 90
});

type Pending = {
	readonly signal: AbortSignal;
	readonly resolve: (bytes: ArtworkBytes) => void;
	readonly reject: (error: unknown) => void;
};

function queue() {
	const reads: Pending[] = [];
	const loaded = vi.fn(
		(_entry: ArtworkLibraryEntry, signal: AbortSignal) =>
			new Promise<ArtworkBytes>((resolve, reject) => {
				reads.push({ signal, resolve, reject });
			})
	);
	const load = loaded as unknown as ArtworkThumbnailLoader;
	return { reads, load, loaded };
}

async function settle(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

describe('Project shelf thumbnail queue', () => {
	it('starts two reads and never a third, then frees each settled slot in turn', async () => {
		const thumbs = createArtworkThumbnails();
		const { reads, load, loaded } = queue();
		const outcomes = new Map<number, unknown>();
		const entries = [0, 1, 2, 3, 4].map(entry);
		const releases = entries.map((item, index) =>
			thumbs.request(item, load, (outcome) => outcomes.set(index, outcome))
		);

		expect(loaded).toHaveBeenCalledTimes(2);
		expect(reads).toHaveLength(2);

		releases[2]!();
		expect(loaded).toHaveBeenCalledTimes(2);

		reads[0]!.reject(new ProjectPersistenceError('network', 'Cloud request failed'));
		await settle();
		expect(outcomes.get(0)).toEqual({ kind: 'retry', reason: 'Cloud request failed' });
		// The queued third job was released before it started; the fourth starts.
		expect(loaded).toHaveBeenCalledTimes(3);
		expect(loaded.mock.calls[2]![0]).toEqual(entries[3]);

		reads[1]!.reject(new ProjectPersistenceError('not-found', 'Project not found'));
		await settle();
		expect(outcomes.get(1)).toEqual({ kind: 'unavailable', reason: 'Project not found' });

		reads[2]!.reject(new ProjectPersistenceError('server', 'Slow down', 429));
		await settle();
		expect(outcomes.get(3)).toEqual({ kind: 'retry', reason: 'Slow down' });

		reads[3]!.reject(new ProjectPersistenceError('server', 'Unavailable', 503));
		await settle();
		expect(outcomes.get(4)).toEqual({ kind: 'retry', reason: 'Unavailable' });

		// Every active read aborted on release; no queue keeps a pending job.
		for (const release of releases) release();
		expect(reads.every((read) => read.signal.aborted)).toBe(true);
	});

	it('reports an ordinary decode failure as terminal and a throttled read as retry', async () => {
		const thumbs = createArtworkThumbnails();
		const { reads, load } = queue();
		const report = vi.fn();
		thumbs.request(entry(0), load, report);
		thumbs.request(entry(1), load, report);
		reads[0]!.reject(new Error('Artwork thumbnail is unavailable.'));
		reads[1]!.reject(new ProjectPersistenceError('server', 'Too many requests', 429));
		await settle();
		expect(report).toHaveBeenNthCalledWith(1, {
			kind: 'unavailable',
			reason: 'Artwork thumbnail is unavailable.'
		});
		expect(report).toHaveBeenNthCalledWith(2, { kind: 'retry', reason: 'Too many requests' });
	});

	it('never starts a job released while it was still queued', async () => {
		const thumbs = createArtworkThumbnails();
		const { reads, load, loaded } = queue();
		const report = vi.fn();
		thumbs.request(entry(0), load, report);
		thumbs.request(entry(1), load, report);
		const release = thumbs.request(entry(2), load, report);
		release();
		reads[0]!.reject(new Error('Missing'));
		await settle();
		expect(loaded).toHaveBeenCalledTimes(2);
		expect(loaded.mock.calls.map((call) => call[0])).toEqual([entry(0), entry(1)]);
	});
});
