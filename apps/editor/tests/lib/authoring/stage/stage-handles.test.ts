/**
 * R217.S07 — the shared Stage mark layer.
 *
 * The slice's claims that are host facts, not Layout facts:
 *
 * 1. admission is one rule: an editing grip must name a registered planner, and
 *    a disclosure may reveal only admitted grips of its own binding;
 * 2. disclosure is view state: it reveals grips, opens no gesture, writes no
 *    source and survives a reading flip;
 * 3. projection and hit testing share the admitted descriptor order, with a
 *    22 px fine / 44 px coarse area that does not change the drawing.
 */
import { BoxGeometry, Group, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { createScenePickSource, hasVisibleAncestor } from '$lib/authoring/scene/scene-pick-source';
import {
	STAGE_MARK_GLYPH_CSS,
	admitStageHandles,
	hitStageMark,
	projectStageHandles,
	stageMarkHitRadiusCss,
	type StageHandleDescriptor
} from '$lib/authoring/stage/stage-handles';
import {
	STAGE_ARROW_GLYPH,
	STAGE_SCALE_GLYPH,
	stageResizeCursorCss
} from '$lib/authoring/stage/stage-glyphs';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { admitSource, type StageReadSnapshot } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };

const GRIP: StageHandleDescriptor = {
	id: 'probe-grip',
	kind: 'point',
	role: 'edit',
	anchor: [0, 0, 0],
	label: 'Size',
	fact: 'size',
	verb: 'Size',
	planner: 'probe-size',
	disclosedBy: 'probe-more'
};

const DISCLOSURE: StageHandleDescriptor = {
	id: 'probe-more',
	kind: 'point',
	role: 'disclose',
	anchor: [0, 0, 0],
	label: 'More',
	reveals: ['probe-grip']
};

describe('mark admission', () => {
	it('refuses a grip whose planner the binding never registered', () => {
		const admission = admitStageHandles({
			adapterId: 'layout',
			descriptors: [{ ...GRIP, disclosedBy: undefined }],
			plannerKinds: []
		});
		expect(admission.admitted).toEqual([]);
		expect(admission.diagnostics).toEqual([
			expect.objectContaining({ handleId: 'probe-grip', code: 'unknown-planner' })
		]);
	});

	it('admits a disclosure with no planner when it reveals an admitted grip', () => {
		const admission = admitStageHandles({
			adapterId: 'layout',
			descriptors: [DISCLOSURE, GRIP],
			plannerKinds: ['probe-size']
		});
		expect(admission.diagnostics).toEqual([]);
		expect(admission.admitted.map((descriptor) => descriptor.id)).toEqual(expect.arrayContaining(['probe-grip', 'probe-more']));
	});

	it('refuses a disclosure that reveals nothing or a foreign id', () => {
		const empty = admitStageHandles({
			adapterId: 'layout',
			descriptors: [{ ...DISCLOSURE, reveals: [] }],
			plannerKinds: ['probe-size']
		});
		expect(empty.admitted).toEqual([]);
		expect(empty.diagnostics[0]).toMatchObject({ handleId: 'probe-more', code: 'empty-reveal' });

		const foreign = admitStageHandles({
			adapterId: 'layout',
			descriptors: [{ ...DISCLOSURE, reveals: ['not-this-binding'] }],
			plannerKinds: ['probe-size']
		});
		expect(foreign.admitted).toEqual([]);
		expect(foreign.diagnostics[0]).toMatchObject({ handleId: 'probe-more', code: 'foreign-reveal' });
	});

	it('keeps a disclosed grip hidden until its disclosure is open', () => {
		const descriptors = [DISCLOSURE, GRIP];
		const closed = projectStageHandles({
			adapterId: 'layout',
			descriptors,
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project: (point) => [640 + point[0] * 100, 360 + point[2] * 100],
			offset: [0, 0]
		});
		expect(closed.map((mark) => mark.id)).toEqual(['probe-more']);
		expect(closed[0]?.open).toBe(false);

		const open = projectStageHandles({
			adapterId: 'layout',
			descriptors,
			openDisclosures: new Set(['probe-more']),
			hoveredId: null,
			activeId: null,
			project: (point) => [640 + point[0] * 100, 360 + point[2] * 100],
			offset: [0, 0]
		});
		expect(open.map((mark) => mark.id)).toEqual(expect.arrayContaining(['probe-grip', 'probe-more']));
		expect(open.find((mark) => mark.id === 'probe-more')?.open).toBe(true);
	});
});

describe('mark projection and hit areas', () => {
	const project = (point: readonly [number, number, number]): readonly [number, number] => [
		640 + point[0] * 100,
		360 + point[2] * 100
	];

	it('uses a 22 px fine area and a 44 px coarse area without changing the drawing', () => {
		expect(stageMarkHitRadiusCss(false)).toBe(11);
		expect(stageMarkHitRadiusCss(true)).toBe(22);
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [{ ...GRIP, disclosedBy: undefined }],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(hitStageMark(marks, { css: [652, 360], coarse: false })).toBeNull();
		expect(hitStageMark(marks, { css: [652, 360], coarse: true })?.id).toBe('probe-grip');
	});

	it('lets the domain descriptor order win an overlap', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [
				{ ...GRIP, id: 'first', disclosedBy: undefined },
				{ ...GRIP, id: 'second', disclosedBy: undefined }
			],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(hitStageMark(marks, { css: [640, 360], coarse: false })?.id).toBe('first');
	});

	it('arbitrates a resize group by nearest hit and keeps descriptor order for ties', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [
				{ ...GRIP, id: 'left-edge', disclosedBy: undefined, anchor: [0, 0, 0], hitRadiusCss: 22, hitGroup: 'opening-controls' },
				{ ...GRIP, id: 'center-move', disclosedBy: undefined, anchor: [0.3, 0, 0], hitRadiusCss: 22, hitGroup: 'opening-controls' }
			],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(hitStageMark(marks, { css: [659, 360], coarse: false })?.id).toBe('center-move');
		expect(hitStageMark(marks, { css: [655, 360], coarse: false })?.id).toBe('left-edge');
	});

	it('keeps a hidden resize target at its exact 22 CSS-pixel hit radius', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [{
				...GRIP,
				disclosedBy: undefined,
				draw: { hidden: true, resizeCursor: 'opening-edge' },
				axis: [1, 0, 0],
				hitSegments: [[[-1, 0, 0], [1, 0, 0]]],
				hitRadiusCss: 22
			}],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(marks[0]).toMatchObject({ hidden: true, resizeCursor: 'opening-edge', hitRadiusCss: 22 });
		expect(hitStageMark(marks, { css: [640, 382], coarse: false })?.id).toBe('probe-grip');
		expect(hitStageMark(marks, { css: [640, 382.01], coarse: false })).toBeNull();
	});
});

describe('Opening resize cursor stickers', () => {
	function cursorSvg(value: string | null): string {
		const encoded = value?.match(/url\("data:image\/svg\+xml,([^"]+)"\)/)?.[1];
		if (encoded === undefined) throw new Error('the Stage resize cursor is missing its SVG');
		return decodeURIComponent(encoded);
	}

	it('reuses the directional sticker arrow for an edge and the unboxed white scale glyph for corners', () => {
		const edge = cursorSvg(stageResizeCursorCss('opening-edge', [1, 0]));
		expect(edge).toContain(STAGE_ARROW_GLYPH);
		const corner = cursorSvg(stageResizeCursorCss('opening-corner', [1, 0]));
		expect(corner).toContain(STAGE_SCALE_GLYPH);
		expect(corner).toContain('stroke="white" stroke-width="1.5"');
		expect(corner).not.toContain('<rect');
		expect(stageResizeCursorCss('opening-edge', null)).toBeNull();
	});
});

describe('calibrated mark glyphs', () => {
	// 40 px per metre, so a 12 m ray would otherwise be 480 px long.
	const project = (point: readonly [number, number, number]): readonly [number, number] => [
		640 + point[0] * 40,
		360 + point[2] * 40
	];

	it('draws a long ray at the shared screen glyph, not at its world reach', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [
				{
					id: 'far-ray',
					kind: 'ray',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [1, 0, 0],
					extent: 12,
					label: 'Length',
					fact: 'length',
					verb: 'Length',
					planner: 'probe-size'
				}
			],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(marks[0]?.anchor).toEqual([640, 360]);
		expect(marks[0]?.tip).toEqual([640 + STAGE_MARK_GLYPH_CSS.ray, 360]);
	});

	it('calibrates a ring radius to the shared screen size in its own plane', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [
				{
					id: 'wide-ring',
					kind: 'ring',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [0, 1, 0],
					extent: 3,
					label: 'Angle',
					fact: 'angle',
					verb: 'Angle',
					planner: 'probe-size'
				}
			],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		const ring = marks[0]?.ring;
		expect(ring).not.toBeNull();
		const radii = ring!.map(([x, y]) => Math.hypot(x - 640, y - 360));
		expect(Math.max(...radii)).toBeGreaterThanOrEqual(STAGE_MARK_GLYPH_CSS.ringRadius);
		expect(Math.min(...radii)).toBeGreaterThanOrEqual(STAGE_MARK_GLYPH_CSS.ringRadius);
	});

	it('draws and hits both sides of a two-way base ray', () => {
		const marks = projectStageHandles({
			adapterId: 'layout',
			descriptors: [
				{
					id: 'two-way',
					kind: 'track',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [0, 0, 1],
					extent: 0.6,
					bothWays: true,
					label: 'Position',
					fact: 'position',
					verb: 'Position',
					planner: 'probe-size'
				}
			],
			openDisclosures: new Set(),
			hoveredId: null,
			activeId: null,
			project,
			offset: [0, 0]
		});
		expect(marks[0]?.tip?.[1]).toBeCloseTo(360 + STAGE_MARK_GLYPH_CSS.twoWayHalf, 6);
		expect(marks[0]?.tail?.[1]).toBeCloseTo(360 - STAGE_MARK_GLYPH_CSS.twoWayHalf, 6);
		expect(hitStageMark(marks, { css: [640, 346], coarse: false })?.id).toBe('two-way');
		expect(hitStageMark(marks, { css: [640, 374], coarse: false })?.id).toBe('two-way');
	});

	it('withholds an edge-on ray and an edge-on ring instead of drawing a line', () => {
		const edgeOn = (point: readonly [number, number, number]): readonly [number, number] => [
			640,
			360 + point[2] * 40
		];
		const base = {
			adapterId: 'layout',
			openDisclosures: new Set<string>(),
			hoveredId: null,
			activeId: null,
			project: edgeOn,
			offset: [0, 0] as const
		};
		const ray = projectStageHandles({
			...base,
			descriptors: [
				{
					id: 'edge-ray',
					kind: 'ray',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [1, 0, 0],
					extent: 1,
					label: 'Length',
					fact: 'length',
					verb: 'Length',
					planner: 'probe-size'
				}
			]
		});
		expect(ray).toEqual([]);
		// A near-edge-on axis is withheld too: a one-metre step below three
		// pixels would let a 30 px arrow flip under pointer or Camera jitter.
		const nearlyEdgeOn = projectStageHandles({
			...base,
			project: (point) => [640 + point[0], 360 + point[2] * 40],
			descriptors: [
				{
					id: 'nearly-edge-ray',
					kind: 'ray',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [1, 0, 0],
					extent: 1,
					label: 'Length',
					fact: 'length',
					verb: 'Length',
					planner: 'probe-size'
				}
			]
		});
		expect(nearlyEdgeOn).toEqual([]);
		const ring = projectStageHandles({
			...base,
			descriptors: [
				{
					id: 'edge-ring',
					kind: 'ring',
					role: 'edit',
					anchor: [0, 0, 0],
					axis: [0, 1, 0],
					extent: 1,
					label: 'Angle',
					fact: 'angle',
					verb: 'Angle',
					planner: 'probe-size'
				}
			]
		});
		expect(ring).toEqual([]);
	});
});

describe('screen fallback for an edge-on mark', () => {
	// Plan looks down world Y: a vertical step moves zero CSS pixels.
	const planLike = (point: readonly [number, number, number]): readonly [number, number] => [
		640 + point[0] * 100,
		360 + point[2] * 100
	];
	const heightRay: StageHandleDescriptor = {
		id: 'probe-height',
		kind: 'ray',
		role: 'edit',
		anchor: [0, 0, 0],
		axis: [0, 1, 0],
		extent: 1,
		label: 'Height',
		fact: 'scale[1]',
		verb: 'Height',
		planner: 'probe-size'
	};
	const base = {
		adapterId: 'scene',
		openDisclosures: new Set<string>(),
		hoveredId: null,
		activeId: null,
		project: planLike,
		offset: [0, 0] as const
	};

	it('withholds the edge-on ray without a screen hint', () => {
		expect(projectStageHandles({ ...base, descriptors: [heightRay] })).toEqual([]);
	});

	it('draws and hits the ray along the CSS axis, and applies the CSS offset', () => {
		const marks = projectStageHandles({
			...base,
			descriptors: [{ ...heightRay, screen: { offset: [0, -40], axis: [0, -1] } }]
		});
		expect(marks).toHaveLength(1);
		expect(marks[0]?.anchor).toEqual([640, 320]);
		expect(marks[0]?.tip).toEqual([640, 320 - STAGE_MARK_GLYPH_CSS.ray]);
		expect(hitStageMark(marks, { css: [640, 300], coarse: false })?.id).toBe('probe-height');
	});

	it('still withholds a zero or non-finite screen axis', () => {
		for (const axis of [
			[0, 0],
			[Number.NaN, -1],
			[Number.POSITIVE_INFINITY, -1]
		] as const) {
			expect(
				projectStageHandles({
					...base,
					descriptors: [{ ...heightRay, screen: { axis } }]
				})
			).toEqual([]);
		}
	});
});

describe('disclosure through the Stage host', () => {
	type Mounted = {
		readonly facade: StageFacade;
		readonly snapshot: StageReadSnapshot;
		readonly project: ProjectEnvelope;
		readonly wallId: string;
	};

	async function mountProbe(): Promise<Mounted> {
		const base = createEmptyWallFirstLayoutDocument();
		base.levels[0]!.elevation = 0.5;
		const chained = planWallChain({
			baseline: base,
			points: [
				[0, 0],
				[6, 0],
				[6, 4],
				[0, 4]
			],
			close: true,
			capture: freshCapture(),
			levelId: base.levels[0]!.id
		});
		if (chained.kind !== 'success') throw new Error('the probe enclosure was refused');
		const project = await createUnitProject({
			id: 'project-stage-handles',
			name: 'S07 marks',
			layout: chained.document
		});
		const admitted = await admitSource(project, {
			sessionEpoch: 'session-stage-handles',
			acceptedRevision: { projectId: project.id, revisionId: 'revision-boot' }
		});
		if (admitted.kind !== 'admitted') throw new Error(`the probe source was not admitted: ${admitted.kind}`);
		const session = createStageSession({ sessionEpoch: admitted.snapshot.sessionEpoch });
		session.replace(admitted.snapshot);
		const facade = createStageFacade({ snapshot: admitted.snapshot, session });
		facade.acquireInspection('exclusive');
		facade.camera.evaluate(RECT, 1);
		const bounds = admitted.snapshot.domain.geometry.bounds;
		if (bounds === null) throw new Error('the probe geometry has no bounds');
		const centre: [number, number, number] = [
			(bounds.min[0] + bounds.max[0]) / 2,
			(bounds.min[1] + bounds.max[1]) / 2,
			(bounds.min[2] + bounds.max[2]) / 2
		];
		const descriptors: readonly StageHandleDescriptor[] = [
			{ ...DISCLOSURE, anchor: centre },
			{ ...GRIP, anchor: [centre[0] + 0.4, centre[1], centre[2]] }
		];
		facade.registerStageAdapter({
			id: 'layout',
			plannerKinds: ['probe-size'],
			handles: () => descriptors
		});
		const wallId = chained.document.walls[0]!.id;
		return { facade, snapshot: admitted.snapshot, project, wallId };
	}

	function selectWall(mounted: Mounted, wallId: string): void {
		const revision = mounted.snapshot.domain.unitRevisions.layout;
		const reference = {
			version: 1 as const,
			domain: 'layout' as const,
			revision: { kind: 'exact' as const, contentRevision: revision },
			subject: { kind: 'wall' as const, id: wallId },
			instancePath: [],
			location: {
				kind: 'layout-location' as const,
				levelId: mounted.snapshot.domain.layoutLevelId,
				structureInstancePath: []
			},
			componentId: null,
			capabilityId: null
		};
		expect(mounted.facade.setSelection({ ordered: [{ reference }], primary: reference }).kind).toBe('selected');
	}

	it('reveals a grip without opening a gesture, task or proposal', async () => {
		const mounted = await mountProbe();
		selectWall(mounted, mounted.wallId);
		const before = mounted.facade.snapshot().canonicalJson;
		expect(mounted.facade.marks().map((mark) => mark.id)).toEqual(['probe-more']);
		expect(mounted.facade.activateDisclosure('probe-more')).toBe(true);
		expect(mounted.facade.marks().map((mark) => mark.id)).toEqual(expect.arrayContaining(['probe-grip', 'probe-more']));
		expect(mounted.facade.session.gesture()).toBeNull();
		expect(mounted.facade.session.task()).toBeNull();
		expect(mounted.facade.snapshot().canonicalJson).toBe(before);
		expect(mounted.facade.handleDiagnostics()).toEqual([]);
	});

	it('keeps disclosure across a reading flip and closes it on a selection change', async () => {
		const mounted = await mountProbe();
		selectWall(mounted, mounted.wallId);
		mounted.facade.activateDisclosure('probe-more');

		// A 2D ↔ 3D flip is reading continuity: the open disclosure survives.
		expect(mounted.facade.camera.evaluate(RECT, 2).kind).toBe('evaluated');
		expect(mounted.facade.marks().map((mark) => mark.id)).toContain('probe-grip');

		selectWall(mounted, mounted.project.units.layout.data.walls[1]!.id);
		expect(mounted.facade.marks().map((mark) => mark.id)).toEqual(['probe-more']);
	});

	it('closes the open disclosure before the host unwinds selection', async () => {
		const mounted = await mountProbe();
		selectWall(mounted, mounted.wallId);
		mounted.facade.activateDisclosure('probe-more');
		expect(mounted.facade.closeDisclosure()).toBe(true);
		expect(mounted.facade.selectionState().primary).not.toBeNull();
		expect(mounted.facade.closeDisclosure()).toBe(false);
	});
});

describe('lazy render ink', () => {
	it('treats a hidden child as ineligible ink geometry', () => {
		const root = new Group();
		const hidden = new Group();
		const mesh = new Mesh(new BoxGeometry(1, 1, 1));
		hidden.add(mesh);
		root.add(hidden);
		expect(hasVisibleAncestor(mesh)).toBe(true);
		hidden.visible = false;
		expect(hasVisibleAncestor(mesh)).toBe(false);
	});

	it('notifies the render observers after a late child mounts', async () => {
		const pick = createScenePickSource();
		const root = new Group();
		pick.register('entity-a', root);
		// The registration's own microtask is not this assertion's subject.
		await new Promise((resolve) => setTimeout(resolve, 0));
		let notifications = 0;
		const stop = pick.onRenderRootsChanged(() => { notifications += 1; });
		root.add(new Mesh(new BoxGeometry(1, 1, 1)));
		pick.refresh();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(notifications).toBeGreaterThan(0);
		stop();
	});
});
