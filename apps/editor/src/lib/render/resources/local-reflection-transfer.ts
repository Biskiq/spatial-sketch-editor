/**
 * LF3 · The inspection transfer port.
 *
 * A This World inspection owns another renderer generation, so it cannot sample
 * the Stage's GPU texture. It receives the six completed scene-linear faces, the
 * cube convention, the capture origin, the box and the content key as an
 * in-memory payload, once per active inspected key, and builds its own PMREM.
 *
 * The port forwards the **producer's** payload; it holds no optical state of its
 * own and never creates a second capture. Only the editor Stage activates it, and
 * only for the inspected subject that lies in the qualified Room. Ordinary
 * navigation never asks for the CPU copy.
 */
import type {
	LocalBounds3,
	LocalReflectionBox,
	LocalVec3,
} from '../reflection/local-reflection-geometry';
import type { ReflectionFaces } from './reflection-store';

export type LocalReflectionTransfer = {
	/** The accepted selection key currently installed. */
	readonly key: string;
	/** Whether a receiver at this point (or wholly inside this bound) belongs here. */
	contains(point: LocalVec3, bounds?: LocalBounds3): boolean;
	/**
	 * Lease and read the exact product named by `key`. The signal cancels a
	 * read between faces; a reply whose product key changed is discarded.
	 */
	faces(key: string, signal: AbortSignal): Promise<ReflectionFaces | null>;
	/** The accepted box, for diagnostics and the inspection's own projection. */
	readonly box: LocalReflectionBox | null;
	readonly origin: LocalVec3 | null;
};

type Active = { readonly owner: symbol; readonly transfer: LocalReflectionTransfer };

let active: Active | null = null;

/** Publish the Stage's current transfer. Returns an idempotent release. */
export function activateLocalReflectionTransfer(
	owner: symbol,
	transfer: LocalReflectionTransfer,
): () => void {
	active = { owner, transfer };
	let released = false;
	return () => {
		if (released) return;
		released = true;
		if (active?.owner === owner) active = null;
	};
}

/** The active editor Stage's transfer, or null for an ordinary Canvas. */
export function activeLocalReflectionTransfer(): LocalReflectionTransfer | null {
	return active?.transfer ?? null;
}

/** DEV-only observation: the LF3 evidence reads the last published counters. */
export type LocalReflectionDiagnostics = {
	readonly store: {
		readonly builds: number;
		readonly failures: number;
		readonly ready: number;
		readonly peakReady: number;
		readonly staleResults: number;
		readonly superseded: number;
	};
	readonly local: {
		readonly captures: number;
		readonly faces: number;
		readonly filterRuns: number;
		readonly filterMs: number;
		readonly cancelledFaces: number;
		readonly staleCaptures: number;
		readonly installs: number;
		readonly peakLiveBytes: number;
		readonly liveBytes: number;
		readonly liveTargets: number;
		readonly pendingRetirements: number;
		readonly lastOriginChoice: string | null;
		readonly lastFar: number | null;
		readonly resources: {
			readonly activeBytes: number;
			readonly stagingBytes: number;
			readonly pooledBytes: number;
			readonly pendingRetirementBytes: number;
			readonly scratchBytes: number;
			readonly activeTargets: number;
			readonly stagingTargets: number;
			readonly pooledTargets: number;
			readonly pendingRetirementTargets: number;
			readonly scratchTargets: number;
			readonly totalBytes: number;
			readonly totalTargets: number;
			readonly peakTotalBytes: number;
			readonly peakTotalTargets: number;
			readonly peakStagingTargets: number;
		};
	};
	readonly selection: {
		readonly key: string | null;
		readonly roomId: string | null;
		readonly originChoice: string | null;
		readonly phase: 'fallback' | 'local' | 'none';
	};
};

export function publishLocalReflectionDiagnostics(diagnostics: LocalReflectionDiagnostics): void {
	if (typeof window === 'undefined') return;
	(
		window as Window & { __biskiqLocalReflections?: LocalReflectionDiagnostics }
	).__biskiqLocalReflections = diagnostics;
}

export function awaitWithAbort(promise: Promise<void>, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted) return Promise.resolve(false);
	return new Promise<boolean>((resolve, reject) => {
		const done = (value: boolean) => {
			signal.removeEventListener('abort', onAbort);
			resolve(value);
		};
		const onAbort = () => done(false);
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			() => done(!signal.aborted),
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}
