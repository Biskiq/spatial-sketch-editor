/**
 * Stage facade — adapter lifecycle, ownership and output identity.
 *
 * Adapters register, bind in order on the first read and dispose exactly once; an
 * unknown required capability refuses at mount. There is one selection owner, one
 * task home, one gesture lease, and one inspection ticket protocol. Stage-local
 * CSS is translated once at the facade boundary, and settled outputs retain
 * identity until one of their inputs changes.
 */
import { describe, expect, it } from 'vitest';
import { VIEWPORT_READING_TRANSITION_SECONDS } from '@portfolio/camera-core/viewport';
import { HOST_STAGE_CAPABILITIES } from '$lib/authoring/stage/stage-facade';
import { STARTER_ENCLOSURE_POINTS } from '$lib/authoring/stage/starter-gallery';
import { evaluate, mount, RECT } from './stage-facade-fixtures';

describe('Stage facade adapter lifecycle', () => {
	it('binds pending registrations in order on the first read and disposes exactly once', async () => {
		const { facade } = await mount(undefined, false);
		const events: string[] = [];
		facade.onAdaptersChanged(() => events.push('changed'));

		const register = (id: string) =>
			facade.registerStageAdapter({
				id,
				bind: () => {
					events.push(`bind:${id}`);
					return {
						overlay: () => [{ id, css: [12, 18], label: id }],
						dispose: () => events.push(`binding-end:${id}`)
					};
				},
				dispose: () => events.push(`registration-end:${id}`)
			});
		const first = register('z-first');
		const second = register('a-second');
		if (first.kind !== 'registered' || second.kind !== 'registered') {
			throw new Error('adapter refused');
		}
		expect(events).toEqual(['changed', 'changed']);
		expect(facade.overlays()).toEqual([]);
		evaluate(facade);

		const overlays = facade.overlays();
		expect(overlays.map((overlay) => overlay.id)).toEqual(['z-first', 'a-second']);
		expect(facade.overlays()).toBe(overlays);
		expect(events).toEqual(['changed', 'changed', 'bind:z-first', 'bind:a-second']);
		await Promise.resolve();
		expect(events).toEqual([
			'changed',
			'changed',
			'bind:z-first',
			'bind:a-second',
			'changed'
		]);

		events.length = 0;
		first.dispose();
		first.dispose();
		facade.dispose();
		expect(events).toEqual([
			'binding-end:z-first',
			'registration-end:z-first',
			'changed',
			'binding-end:a-second',
			'registration-end:a-second',
			'changed'
		]);
	});

	it('refuses an adapter that requires a capability the host does not provide', async () => {
		const { facade } = await mount(undefined, false);
		const refused = facade.registerStageAdapter({
			id: 'probe-unknown-capability',
			requiredCapabilities: ['experience-renderer-v1'],
			overlay: () => [{ id: 'never', css: [0, 0], label: 'never' }]
		});
		expect(refused.kind).toBe('refused');
		if (refused.kind !== 'refused') return;
		expect(refused.code).toBe('unknown-required-capability');
		expect(refused.missing).toEqual(['experience-renderer-v1']);
		expect(facade.adapters()).toEqual([]);

		const registered = facade.registerStageAdapter({
			id: 'probe-adapter',
			requiredCapabilities: [HOST_STAGE_CAPABILITIES[0]!],
			overlay: () => [{ id: 'probe-marker', css: [12, 24], label: 'probe' }]
		});
		expect(registered.kind).toBe('registered');
		if (registered.kind !== 'registered') return;
		expect(facade.adapters().map((adapter) => adapter.id)).toEqual(['probe-adapter']);

		// One registration per id, and an explicit end rather than a silent one.
		expect(facade.registerStageAdapter({ id: 'probe-adapter' }).kind).toBe('refused');
		evaluate(facade);
		expect(facade.overlays().map((overlay) => overlay.id)).toEqual(['probe-marker']);
		registered.dispose();
		expect(facade.overlays()).toEqual([]);
	});
});

describe('Stage facade ownership and inspection', () => {
	it('keeps one selection owner and one task home', async () => {
		const { facade, session, snapshot } = await mount();
		const fragment = facade.eligibleFragments()[0];
		expect(fragment).toBeDefined();
		if (fragment === undefined) return;
		facade.select({
			sourceId: fragment.ref.sourceId,
			sourceKind: fragment.ref.sourceKind,
			generationId: fragment.ref.generationId,
			ref: fragment.ref
		});
		expect(session.selection()?.sourceId).toBe(fragment.ref.sourceId);
		expect(facade.selection()?.generationId).toBe(snapshot.compileGeneration);
		facade.select(null);
		expect(facade.selection()).toBeNull();

		// One task home: opening replaces, closing reports whether anything closed.
		expect(
			facade.openTask({
				kind: 'subject-membership',
				label: 'Plan membership',
				targetRef: fragment.ref
			})
		).toBe(true);
		expect(facade.closeTask()).toBe(true);
		expect(facade.closeTask()).toBe(false);
	});

	it('grants one gesture lease at a time, releases it once, and notifies no adapter listener', async () => {
		const { facade } = await mount();
		const id = evaluate(facade);
		let notifications = 0;
		const unsubscribe = facade.onAdaptersChanged(() => {
			notifications += 1;
		});

		const first = facade.acquireGesture({
			owner: 'stage-pointer',
			evaluationId: id,
			policy: 'continue-after-revalidation'
		});
		expect(first.kind).toBe('granted');
		if (first.kind !== 'granted') return;
		expect(
			facade.acquireGesture({
				owner: 'navigation',
				evaluationId: id,
				policy: 'suspend-proposal'
			})
		).toEqual({ kind: 'refused', code: 'gesture-held', owner: 'stage-pointer' });
		expect(notifications).toBe(0);
		first.lease.release();
		const second = facade.acquireGesture({
			owner: 'navigation',
			evaluationId: id,
			policy: 'suspend-proposal'
		});
		expect(second.kind).toBe('granted');
		expect(notifications).toBe(0);
		if (second.kind === 'granted') second.lease.release();
		unsubscribe();
	});

	it('treats a viewing intent without the live claim as superseded, never as applied', async () => {
		const { facade } = await mount();
		const before = facade.camera.state().pose;

		const unowned = facade.requestViewingIntent({ kind: 'zoom', scale: 2 }, null, 1);
		expect(unowned.kind).toBe('superseded');
		expect(facade.camera.state().pose).toEqual(before);

		const acquired = facade.acquireInspection('exclusive');
		expect(acquired.kind).toBe('acquired');
		const ticket = facade.inspectionTicket();
		expect(ticket).not.toBeNull();
		expect(facade.inspectionClaim()?.ticket.runEpoch).toBe(ticket?.runEpoch);

		const accepted = facade.requestViewingIntent({ kind: 'zoom', scale: 2 }, ticket, 1);
		expect(accepted.kind).toBe('accepted');

		// A ticket for another output is refused by the protocol.
		const foreign = facade.requestViewingIntent(
			{ kind: 'zoom', scale: 2 },
			{ ...ticket!, outputId: 'another-output' },
			1
		);
		expect(foreign.kind).toBe('superseded');

		// A spent run epoch cannot request again once the output moved on.
		const refreshed = facade.acquireInspection('ordered-replacement');
		expect(refreshed.kind).toBe('acquired');
		expect(facade.inspectionTicket()?.runEpoch).toBeGreaterThan(ticket!.runEpoch);
		expect(facade.requestViewingIntent({ kind: 'zoom', scale: 2 }, ticket, 1).kind).toBe(
			'superseded'
		);
	});

	it('runs the live gesture policy once when a reading change is accepted', async () => {
		const { facade, session } = await mount();
		const id = evaluate(facade);
		facade.acquireInspection('exclusive');
		const ticket = facade.inspectionTicket();
		expect(ticket).not.toBeNull();
		if (ticket === null) return;

		const cancelling = facade.acquireGesture({
			owner: 'stage-pointer',
			evaluationId: id,
			policy: 'cancel-on-reading-change'
		});
		expect(cancelling.kind).toBe('granted');
		const flip = facade.requestViewingIntent({ kind: 'set-reading', reading: 'plan' }, ticket, 1);
		expect(flip.kind).toBe('accepted');
		expect(session.gesture()).toBeNull();
		expect(facade.evaluation()?.settledReading).toBe('3d');

		const settled = facade.camera.evaluate(RECT, 1 + VIEWPORT_READING_TRANSITION_SECONDS + 0.5);
		expect(settled.kind).toBe('evaluated');
		if (settled.kind !== 'evaluated') return;
		expect(settled.evaluation.settledReading).toBe('plan');

		// `continue-after-revalidation` keeps the same lease across the same flip.
		const continuing = facade.acquireGesture({
			owner: 'stage-pointer',
			evaluationId: facade.evaluationId() ?? '',
			policy: 'continue-after-revalidation'
		});
		expect(continuing.kind).toBe('granted');
		const back = facade.requestViewingIntent({ kind: 'set-reading', reading: '3d' }, ticket, 10);
		expect(back.kind).toBe('accepted');
		expect(session.gesture()).toBe(continuing.kind === 'granted' ? continuing.lease : null);

		// A refused reading request changes no projection, so the policy must not run.
		const again = facade.camera.evaluate(RECT, 10 + VIEWPORT_READING_TRANSITION_SECONDS + 0.5);
		expect(again.kind).toBe('evaluated');
		const refused = facade.requestViewingIntent({ kind: 'set-reading', reading: '3d' }, ticket, 40);
		expect(refused.kind).toBe('rejected');
		expect(session.gesture()).not.toBeNull();
	});

	it('resolves Stage-local candidates and paints markers in Stage-local CSS when the Stage is offset', async () => {
		const OFFSET_RECT = { left: 352, top: 119, width: 928, height: 458, devicePixelRatio: 1 };
		const { facade } = await mount();
		expect(facade.camera.evaluate(OFFSET_RECT, 1).kind).toBe('evaluated');
		const id = facade.evaluationId() ?? '';
		const planResult = facade.plan();
		expect(planResult.kind).toBe('evaluated');
		if (planResult.kind !== 'evaluated') return;
		const floor = planResult.plan.membership.find((row) => row.sourceKind === 'room-floor');
		expect(floor).toBeDefined();
		if (floor === undefined) return;

		const interior: [number, number, number] = [
			STARTER_ENCLOSURE_POINTS.reduce((sum, point) => sum + point[0], 0) /
				STARTER_ENCLOSURE_POINTS.length,
			0,
			STARTER_ENCLOSURE_POINTS.reduce((sum, point) => sum + point[1], 0) /
				STARTER_ENCLOSURE_POINTS.length
		];
		const projected = facade.projectWorld(interior, id);
		expect(projected.kind).toBe('projected');
		if (projected.kind !== 'projected') return;
		const local: [number, number] = [
			projected.css[0] - OFFSET_RECT.left,
			projected.css[1] - OFFSET_RECT.top
		];
		const hit = facade.resolveSourceHit({ evaluationId: id, css: local });
		expect(hit.kind === 'resolved' ? hit.hit.sourceId : null).toBe(floor.sourceId);

		facade.registerStageAdapter({
			id: 'probe-offset-marker',
			requiredCapabilities: [HOST_STAGE_CAPABILITIES[0]!],
			overlay: (context) => {
				const css = context.project(interior);
				return css === null ? [] : [{ id: 'probe-offset-marker', css, label: 'probe' }];
			}
		});
		const marker = facade
			.overlays()
			.find((contribution) => contribution.id === 'probe-offset-marker');
		expect(marker?.css).toEqual(local);
		// Inside the surface box the overlay actually paints in.
		expect(marker!.css[0]).toBeGreaterThanOrEqual(0);
		expect(marker!.css[0]).toBeLessThanOrEqual(OFFSET_RECT.width);
	});
});

describe('Stage facade output identity', () => {
	it('returns the identical Camera evaluation until an input changes', async () => {
		const { facade } = await mount();
		const first = facade.camera.evaluate(RECT, 0);
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;
		const retained = first.evaluation;

		const repeated = facade.camera.evaluate(RECT, 0.5);
		expect(repeated.kind).toBe('evaluated');
		if (repeated.kind !== 'evaluated') return;
		expect(repeated.evaluation).toBe(retained);

		facade.camera.applyIntent({ kind: 'pan', deltaCss: [10, 0], rect: RECT }, 0.5);
		const panned = facade.camera.evaluate(RECT, 0.5);
		expect(panned.kind).toBe('evaluated');
		if (panned.kind !== 'evaluated') return;
		expect(panned.evaluation).not.toBe(retained);

		const resized = facade.camera.evaluate({ ...RECT, width: RECT.width - 100 }, 0.5);
		expect(resized.kind).toBe('evaluated');
		if (resized.kind !== 'evaluated') return;
		expect(resized.evaluation).not.toBe(panned.evaluation);

		facade.camera.rebaseSource('source-next');
		expect(facade.camera.evaluation()).toBeNull();
		const rebased = facade.camera.evaluate(RECT, 0.5);
		expect(rebased.kind).toBe('evaluated');
		if (rebased.kind !== 'evaluated') return;
		expect(rebased.evaluation).not.toBe(resized.evaluation);
	});

	it('retains contributed output arrays until an input changes', async () => {
		const { facade } = await mount();
		facade.camera.evaluate(RECT, 0);
		facade.registerStageAdapter({
			id: 'e3-identity-probe',
			overlay: () => [{ id: 'probe-marker', css: [12, 18], label: 'probe' }],
			guides: () => [{ id: 'probe-guide', role: 'selection', segments: [] }],
			candidatePreview: () => [
				{ id: 'probe-candidate', role: 'subject', polygons: [], segments: [], labels: [] }
			],
			ghosts: () => []
		});

		const overlays = facade.overlays();
		const guides = facade.guides();
		const candidates = facade.candidatePreviews();
		const ghosts = facade.ghosts();
		expect(facade.overlays()).toBe(overlays);
		expect(facade.guides()).toBe(guides);
		expect(facade.candidatePreviews()).toBe(candidates);
		expect(facade.ghosts()).toBe(ghosts);

		// An adapter's own surface change is explicit; the read then rebuilds once.
		facade.notifySurfaceChange();
		const changed = facade.overlays();
		expect(changed).not.toBe(overlays);
		expect(facade.overlays()).toBe(changed);

		// A selection change is a new input even when the contributed content is
		// textually the same.
		const fragment = facade.eligibleFragments()[0];
		expect(fragment).toBeDefined();
		if (fragment === undefined) return;
		facade.select({
			sourceId: fragment.ref.sourceId,
			sourceKind: fragment.ref.sourceKind,
			generationId: fragment.ref.generationId,
			ref: fragment.ref
		});
		const selected = facade.overlays();
		expect(selected).not.toBe(changed);
		expect(facade.overlays()).toBe(selected);
	});
});
