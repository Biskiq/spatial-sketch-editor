import type { SceneSkySource } from '@portfolio/project-model/units';

/** Content identity of a sky source: equal republished sky objects share one key. */
export function skyContentIdentity(sky: SceneSkySource | null): string | null {
	return sky === null ? null : JSON.stringify(sky);
}

export function probePhaseOf(
	controller: AbortController | null,
	timer: ReturnType<typeof setTimeout> | null,
	failureSignature: string | null,
): 'running' | 'scheduled' | 'failed' | 'idle' {
	if (controller !== null) return 'running';
	if (timer !== null) return 'scheduled';
	return failureSignature !== null ? 'failed' : 'idle';
}
