/**
 * T2 D8d — the Lights shelf's two placement doors.
 *
 * Point and Spot arm the one light task. A curated fixture arms the **same**
 * D8p group-copy session a saved group uses, with the mount's origin: `overhead`
 * for every fixture P7 qualified, `wall` for the generic wall origin while no
 * wall fixture ships. Nothing is written here; the Stage click writes one
 * `place-group-copy`.
 *
 * Choosing either door retires the other placement sources through the shared
 * seam (D8f #447), so a shape, model, My Objects copy or fixture arm can never
 * win a later click. The arm store, the template contacts and the emitter pose
 * are read from their owning modules; this file owns no second copy.
 */
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import type { CuratedFixture } from '$lib/content/fixtures';

import { armGroupCopy } from '$lib/authoring/adapters/scene/group-copy-arm';
import { retireCompetingArms } from '$lib/authoring/adapters/scene/placement-source';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import { armLight, clearArmedLight, type ArmedLightKind } from './light-tool.svelte';

function projectId(services: StageAdapterServices): string {
	return services.stage.snapshot().acceptedRevision.projectId;
}

/** Arm one qualified fixture's template with the origin its mount requires. */
export function armCuratedFixture(services: StageAdapterServices, fixture: CuratedFixture): void {
	const project = projectId(services);
	// A fixture is a no-task tool. Close any contributed task still holding the
	// pointer (Point/Spot's light task, Scene Place or another placement task), so
	// its stale owner cannot intercept the fixture's next press. The arm store
	// owns arms, not tasks, so this is the one place the tool change can end it.
	if (services.stage.session.task() !== null) services.stage.closeTask();
	retireCompetingArms(services, project);
	clearArmedLight();
	// The fixture's measured facts travel with the arm so the session can ask
	// the one support predicate. No wall fixture is requalified yet (E17), so
	// only a ceiling mount currently carries an admitted record.
	const verification = curatedFixtureVerification(fixture.id);
	armGroupCopy(project, {
		template: fixture.template,
		name: fixture.label,
		origin: fixture.mount === 'ceiling' ? 'overhead' : 'wall',
		...(verification === undefined
			? {}
			: {
					fixture: {
						id: fixture.id,
						mount: verification.mount,
						contact: {
							width: verification.contact.width,
							depth: verification.contact.depth,
							outline: verification.contact.outline,
						},
						body: {
							outline: verification.footprint.outline,
							minY: verification.contactMinY,
							maxY: verification.contactMaxY,
						},
					},
				}),
	});
	services.stage.notifySurfaceChange();
}

/** Arm one physical light kind, retiring a fixture or group arm first. */
export function armShelfLight(services: StageAdapterServices, kind: ArmedLightKind): void {
	const project = projectId(services);
	retireCompetingArms(services, project);
	armLight(project, kind);
}
