/**
 * #453 finding 2 — a Library import applied to a selected object is checked
 * against the Stage's own target analysis. Without it every targeted import was
 * refused as "still being analysed", whatever the object.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProjectApi } from '$lib/platform/project-persistence';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { importAcceptHost } from '$lib/authoring/look/appearance/import-session.svelte';

describe('importAcceptHost', () => {
	it('carries the Stage target analysis into the material-set accept host', () => {
		const targetAnalysis = vi.fn(() => null);
		const services = { targetAnalysis } as unknown as StageAdapterServices;
		const host = importAcceptHost(services, {} as ProjectApi, 'project:p');

		expect(host.targetAnalysis).toBe(targetAnalysis);
		expect(host.projectId).toBe('project:p');
	});
});
