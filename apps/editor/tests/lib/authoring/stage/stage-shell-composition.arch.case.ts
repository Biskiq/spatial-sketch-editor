/**
 * The Stage shell's **composition boundary** (T1.P01.S02).
 *
 * Three architecture invariants live here, and none of them is observable from a
 * lane report, a build or a type check:
 *
 * 1. **One Canvas and no second spatial authority.** The Stage renders canonical
 *    Layout and the existing Scene through the visitor's own renderers, so editor
 *    and visitor geometry cannot drift apart; a second renderer, a second compiler
 *    or a second scene graph would be a silent duplication of spatial truth.
 * 2. **The shadow-map type is explicit.** The landed r186 upgrade removed the
 *    PCFSoft filtering path, so a boolean `shadows` would resolve to the removed
 *    behaviour; the new Canvas must name `PCFShadowMap`.
 * 3. **No camera authority outside the realizer.** Every realized matrix comes from
 *    an evaluated `ViewportEvaluation`; an `OrbitControls` object, a shell tween or
 *    an `fov` authored at a call site would be a second controller writing pose,
 *    and overlays or rays drawn from a different camera would then disagree with
 *    the meshes.
 *
 * Source inspection is the right proof because these are composition facts: nothing
 * imports an `OrbitControls`, no test fails when a second renderer appears, and the
 * shell is mountable only in a browser. It belongs to the arch lane for the same
 * reason `wall-mesh-shell-boundary` does — it guards a boundary, not a behaviour.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { createViewportCameraState, evaluateViewport } from '@portfolio/camera-core/viewport';

import {
	EDITOR_SRC,
	REPO_ROOT,
	composedSpatialHost,
	constructsImportedOwner,
	importClosure,
	listSourceFiles,
	parseModuleSpecifiers,
	resolveSpecifier,
	relativeToRepo,
	stripComments
} from '../../../helpers/import-closure';

const STAGE_DIR = join(EDITOR_SRC, 'lib', 'authoring', 'stage');
const SHELL_DIR = join(STAGE_DIR, 'shell');
const ROUTE = join(EDITOR_SRC, 'lib', 'authoring', 'workspace', 'host', 'workspace-host.svelte.ts');
const ROUTE_COMPONENT = join(EDITOR_SRC, 'lib', 'authoring', 'workspace', 'host', 'WorkspaceHost.svelte');
const WIRING = join(EDITOR_SRC, 'lib', 'authoring', 'workspace', 'host', 'wiring');
const PROJECT_SESSION_DIR = join(EDITOR_SRC, 'lib', 'authoring', 'project-session');
const EXPERIENCE_LENS = join(EDITOR_SRC, 'lib', 'authoring', 'experience', 'experience-lens.svelte.ts');
const EXPERIENCE_VIEW_EDIT_SESSION = join(EDITOR_SRC, 'lib', 'authoring', 'experience', 'experience-view-edit-session.svelte.ts');
const EXPERIENCE_BINDING = join(STAGE_DIR, 'route', 'stage-experience-binding.svelte.ts');
const CORE_REGION_VIEWS = join(STAGE_DIR, 'route', 'core-region-views.ts');
const STAGE_VIEWING = join(STAGE_DIR, 'route', 'stage-viewing.ts');
const SHELL_STATE = join(STAGE_DIR, 'route', 'stage-shell-state.svelte.ts');
const SHELL_STATUS = join(STAGE_DIR, 'route', 'stage-shell-status.svelte.ts');
const ROUTE_VIEWPORT = join(SHELL_DIR, 'StageViewportRegion.svelte');
const ROUTE_PANELS = join(SHELL_DIR, 'StagePanels.svelte');
const ROUTE_TOOLBARS = join(SHELL_DIR, 'StageToolbars.svelte');
const X2_INPUT_FILE = join(STAGE_DIR, 'route', 'stage-input.svelte.ts');
const READINGS_ENTRY = join(STAGE_DIR, 'readings', 'layout-readings-feature.svelte.ts');
const UNFOLD_OWNER = join(STAGE_DIR, 'readings', 'unfold-host.svelte.ts');
const X2_UNFOLD_FILE = join(STAGE_DIR, 'route', 'stage-unfold-gestures.svelte.ts');
const ARTWORK_ENTRY = join(EDITOR_SRC, 'lib', 'authoring', 'artwork', 'artwork-feature.svelte.ts');
const ARTWORK_HOST = join(EDITOR_SRC, 'lib', 'authoring', 'artwork', 'artwork-host.svelte.ts');
const X2_ARTWORK_FILE = join(STAGE_DIR, 'route', 'stage-artwork-interaction.svelte.ts');
const X2_INPUT = relativeToRepo(X2_INPUT_FILE);
const X2_ARTWORK = relativeToRepo(X2_ARTWORK_FILE);
// R217.S28's offscreen snapshot host (fixed capture rect, not a viewport measurement).
const SNAPSHOT_HOST = 'apps/editor/src/lib/authoring/stage/shell/StageSnapshotRenderer.svelte';

function readSource(relative: string): string {
	return readFileSync(join(REPO_ROOT, relative), 'utf8');
}

/**
 * The same source with comments blanked: the modules name the very things they
 * forbid in prose ("`tween`, OrbitControls and a second camera state do not exist
 * here"), and a comment is not a call, an import or an attribute.
 */
function codeOf(relative: string): string {
	return stripComments(readSource(relative));
}

/** Every module of the stage host: the shell components plus the host half beside them. */
const STAGE_FILES = listSourceFiles(STAGE_DIR)
	.filter((file) => file.endsWith('.svelte') || file.endsWith('.ts'))
	.map(relativeToRepo);

const CANVAS_FILE = 'apps/editor/src/lib/authoring/stage/shell/StageCanvas.svelte';

/**
 * The Height Sheet is a control, not the Stage surface. Pointer travel on its
 * rail is mapped to a height against the rail's own rect; that rect is never
 * used as, or compared with, the evaluation rect, so it cannot put the drawn
 * image, the pointer ray and the overlays in different coordinate spaces. Its
 * two rail reads are sanitized below and nothing else in the file may measure:
 * another API or call site is a composition decision, not a test fix.
 */
const HEIGHT_SHEET = relativeToRepo(join(SHELL_DIR, 'StageHeightSheet.svelte'));
// E3 — the route's extracted viewport controller is the Stage's one measurer.
const STAGE_VIEWPORT = relativeToRepo(join(STAGE_DIR, 'route', 'stage-viewport.svelte.ts'));
const HEIGHT_SHEET_RAIL_READ = 'track?.getBoundingClientRect()';

/** The route and the controllers it constructs, never all dependencies. */
function postureSources(): { file: string; code: string }[] {
	const route = readFileSync(ROUTE, 'utf8');
	expect(composedSpatialHost().some(({ file }) => file === STAGE_VIEWING)).toBe(true);
	const files = [ROUTE, SHELL_STATE, SHELL_STATUS, STAGE_VIEWING, join(STAGE_DIR, 'route/stage-viewport.svelte.ts')];
	if (importClosure([ROUTE]).has(EXPERIENCE_LENS)) {
		expect(route).toContain('createStageExperienceBinding({');
		expect(readFileSync(EXPERIENCE_BINDING, 'utf8')).toContain('createExperienceLens({');
		files.push(EXPERIENCE_BINDING, EXPERIENCE_LENS);
	}
	// The route composes one input arbiter and the Artwork feature owns its controller.
	expect([route, ...readdirSync(WIRING).filter((file) => file.endsWith('.ts')).map((file) => readFileSync(join(WIRING, file), 'utf8'))].join('\n'))
		.toContain('createStageInputArbiter({');
	expect(route).toContain('createArtworkFeature({');
	expect(readFileSync(ARTWORK_ENTRY, 'utf8')).toContain('createStageArtworkInteraction({');
	files.push(X2_INPUT_FILE, ARTWORK_ENTRY, ARTWORK_HOST, X2_ARTWORK_FILE);
	expect(route).toContain('createLayoutReadingsFeature({');
	expect(readFileSync(READINGS_ENTRY, 'utf8')).toContain('createUnfoldHost(deps.unfold)');
	expect(readFileSync(UNFOLD_OWNER, 'utf8')).toContain('createStageUnfoldGestures({');
	files.push(READINGS_ENTRY, UNFOLD_OWNER, X2_UNFOLD_FILE);
	return files.map((file) => ({ file, code: stripComments(readFileSync(file, 'utf8')) }));
}

describe('Stage shell composition', () => {

	it('lets adapters reach Stage modules only through the adapter host', () => {
		const adapters = join(EDITOR_SRC, 'lib', 'authoring', 'adapters');
		const host = join(STAGE_DIR, 'stage-adapter-host.ts');
		const imports = (file: string, source: string) => parseModuleSpecifiers(source)
			.map((specifier) => ({ specifier, target: resolveSpecifier(file, specifier) }))
			.filter(({ target }) => target !== null && target.startsWith(`${STAGE_DIR}/`) && target !== host)
			.map(({ specifier }) => specifier);
		const probe = join(adapters, 'scene.adapter.ts');
		expect(imports(probe, "import { createStageFacade } from '$lib/authoring/stage/stage-facade';")).toEqual(['$lib/authoring/stage/stage-facade']);
		expect(imports(probe, "export { evaluationIdOf } from '../stage/camera-session';")).toEqual(['../stage/camera-session']);
		expect(imports(probe, "import('../stage/stage-session');")).toEqual(['../stage/stage-session']);
		expect(imports(probe, "import type { StageAdapterServices } from '../stage/stage-adapter-host';")).toEqual([]);
		const files = listSourceFiles(adapters).filter((file) => /\.(ts|svelte)$/.test(file));
		for (const name of ['layout.adapter.ts', 'scene.adapter.ts', 'experience.adapter.ts']) {
			expect(files).toContain(join(adapters, name));
		}
		// Studio and extension modules will be held to the same boundary when added.
		const futureConsumers = ['studio', 'extensions'].flatMap((name) =>
			listSourceFiles(join(EDITOR_SRC, 'lib', 'authoring', name)).filter((file) => /\.(ts|svelte)$/.test(file))
		);
		// This Studio-owned bridge is the Stage consumer of these ports. The
		// copy journey still crosses the adapter seam at exactly this site.
		const studioBridge = join(EDITOR_SRC, 'lib/authoring/studio/studio-stage-ports.ts');
		const reviewedStudioStageImports = new Set([
			'../stage/route/stage-content-bounds.svelte',
			'../stage/route/stage-shell-commands',
			'../stage/route/stage-shell-state.svelte',
			'../stage/route/stage-viewing',
			'../stage/semantic-selection',
			'../stage/stage-facade',
			'../stage/stage-input',
			'../stage/subject-scope'
		]);
		const offenders = [...files, ...futureConsumers].flatMap((file) => imports(file, readFileSync(file, 'utf8'))
			.filter((specifier) => file !== studioBridge || !reviewedStudioStageImports.has(specifier))
			.map((specifier) => `${relativeToRepo(file)}: ${specifier}`));
		expect(offenders).toEqual([]);
	});

	it('requires an actual call to the specifically imported controller', () => {
		const owner = join(EDITOR_SRC, 'lib', 'authoring', 'experience', 'playback.svelte.ts');
		const source = (script: string) => `<script lang="ts">${script}</script>`;
		const specifier = '$lib/authoring/experience/playback.svelte';
		const check = (script: string) => constructsImportedOwner(ROUTE_COMPONENT, source(script), owner, 'createExperiencePlayback');
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); playback.play();`)).toBe(true);
		expect(check(`import { createExperiencePlayback as make } from '${specifier}'; const playback = make(); playback.play();`)).toBe(true);
		expect(check(`import { createExperiencePlayback } from '${specifier}';`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; createExperiencePlayback();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); other.playback;`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); function unused() { playback.play(); }`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); function unused(playback: any) { playback.play(); }`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); if (false) playback.play();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); false && playback.play();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); playback.play;`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); playback.play?.();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; playback.play(); const playback = createExperiencePlayback();`)).toBe(false);
		expect(constructsImportedOwner(ROUTE_COMPONENT, `<script module lang="ts">import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); playback.play();</script>`, owner, 'createExperiencePlayback')).toBe(false);
		expect(constructsImportedOwner(ROUTE_COMPONENT, `<script context="module" lang="ts">import { createExperiencePlayback } from '${specifier}'; const playback = createExperiencePlayback(); playback.play();</script>`, owner, 'createExperiencePlayback')).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; // createExperiencePlayback();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; function unused() { createExperiencePlayback(); }`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; if (false) createExperiencePlayback();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '${specifier}'; const value = false && createExperiencePlayback();`)).toBe(false);
		expect(check(`import type { createExperiencePlayback } from '${specifier}'; createExperiencePlayback();`)).toBe(false);
		expect(check(`import { createExperiencePlayback } from '$lib/authoring/experience/experience-homes'; createExperiencePlayback();`)).toBe(false);
	});

	it('preserves Camera pose and vertical extent when the viewport height changes', () => {
		const camera = createViewportCameraState({
			outputId: 'output', sessionEpoch: 'session', sourceRevision: 'source',
			pose: { target: [0, 2, 0], azimuthRadians: 0, elevationRadians: 0.35, targetPlaneHeightMeters: 8 },
			sceneRadiusMeters: 6
		});
		const rect = { left: 0, top: 0, width: 1024, height: 768, devicePixelRatio: 1 };
		const before = evaluateViewport(camera, rect, 0, 1);
		const after = evaluateViewport(camera, { ...rect, height: 1024 }, 0, 2);
		expect(before.kind).toBe('evaluated');
		expect(after.kind).toBe('evaluated');
		if (before.kind !== 'evaluated' || after.kind !== 'evaluated') throw new Error('viewport unavailable');
		expect(after.evaluation.target).toEqual(before.evaluation.target);
		expect(after.evaluation.pose.azimuthRadians).toBe(before.evaluation.pose.azimuthRadians);
		expect(after.evaluation.pose.elevationRadians).toBe(before.evaluation.pose.elevationRadians);
		expect(after.evaluation.pose.targetPlaneHeightMeters).toBe(before.evaluation.pose.targetPlaneHeightMeters);
		expect(before.evaluation.targetPlaneMetersPerCssPixel).toBe(8 / 768);
		expect(after.evaluation.targetPlaneMetersPerCssPixel).toBe(8 / 1024);
	});
	it('mounts exactly one Canvas, through the visitor’s own renderers', () => {
		// Positive control: the walk is real and non-trivial.
		expect(STAGE_FILES.length).toBeGreaterThan(4);
		expect(STAGE_FILES).toContain(CANVAS_FILE);

		// StageCanvas mounts the shared host, which owns the one stock Canvas.
		const canvases = STAGE_FILES.filter((file) => /<Canvas[\s>]/.test(codeOf(file)));
		expect(canvases).toEqual([]);
		expect(readSource(CANVAS_FILE)).toContain('<CanvasHost');

		// That one Canvas renders the visitor's own wall and entity renderers — the
		// shared compile is what makes editor and visitor geometry agree, and a local
		// renderer beside them would be a second authority.
		const canvas = codeOf(CANVAS_FILE);
		expect(canvas).toContain("from '$lib/visitor/VisitorLayoutShell.svelte'");
		// Entities keep the visitor's one grouping/material renderer; only the model
		// chunk is deferred, and only here.
		expect(canvas).toContain("from './StageEntities.svelte'");
		const stageEntities = codeOf('apps/editor/src/lib/authoring/stage/shell/StageEntities.svelte');
		expect(stageEntities).toContain("from '$lib/visitor/VisitorEntityGroups.svelte'");
		expect(stageEntities).toContain("import('$lib/render/models/scene-model-support')");
		// Explicit shadow-map type; never the boolean that resolves to the removed
		// PCFSoft filtering path. The host owns the Canvas and therefore the prop.
		const host = codeOf('apps/editor/src/lib/render/CanvasHost.svelte');
		expect(host).toContain('<Canvas');
		expect(host).toContain('shadows={PCFShadowMap}');
		expect(host).not.toMatch(/shadows(\s*=\s*\{?\s*(true|false)|\s[^=])/);
		// Exactly one camera is mounted on it, and it is the realizer.
		expect((canvas.match(/<StageCamera/g) ?? []).length).toBe(1);
	});

	it('mounts no control object and no second camera outside the realizer', () => {
		const offenders = STAGE_FILES.filter((file) =>
			/OrbitControls|MapControls|TrackballControls|TransformControls/.test(codeOf(file))
		);
		expect(offenders).toEqual([]);

		// The renderer boundary is explicit: the Canvas, the Camera that copies the
		// evaluated pose, Paper's drawing scene, its selection re-stroke/buffer batching, and the
		// selection-ink realizer that builds outlines and tint clones from the
		// already-rendered meshes, and R217.S19's mat ground with its per-pixel grid
		// material. None of them owns a camera or a pick root; they
		// are listed here so another Three importer cannot appear unnoticed.
		const threeImporters = STAGE_FILES.filter((file) =>
			parseModuleSpecifiers(readSource(file)).some(
				(specifier) => specifier === 'three' || specifier.startsWith('three/')
			)
		);
		expect(threeImporters.sort()).toEqual([
			// X2's cap layer draws the stub caps, seam faces and edge ink; it owns
			// no camera, control object or second renderer.
			'apps/editor/src/lib/authoring/stage/cutaway/StageCutawayLayer.svelte',
			// X2's picking composes the cutaway predicate from Three intersections.
			'apps/editor/src/lib/authoring/stage/cutaway/cutaway-pick.ts',
			// X2 extended SL1's pick provider with the cutaway union; pure Three reads.
			'apps/editor/src/lib/authoring/stage/slice/stage-slice-pick.ts',
			'apps/editor/src/lib/authoring/stage/shell/stage-grid-scene.ts',
			// T1 X1's Lift ink: dashed outlines and the selected ghost. It owns no
			// camera, control object or second renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageLiftLayer.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StageOpenSideLayer.svelte',
			// T1 SL1's Slice ink: the yellow cut plane, its depth outline and the
			// section caps. It owns no camera, control object or second renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageSliceLayer.svelte',
			// T1 SL3c's Section sheet: vellum, Paper ink and marks on the presented
			// cut. It owns no camera, control object or second renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageSectionSheet.svelte',
			'apps/editor/src/lib/authoring/stage/section/section-sheet-scene.ts',
			'apps/editor/src/lib/authoring/stage/slice/stage-clip.ts',
			'apps/editor/src/lib/authoring/stage/shell/StageCelestialDial.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StageRepairLayer.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StageSelectionLayer.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StagePrimitiveGhost.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StageGrid.svelte',
			'apps/editor/src/lib/authoring/stage/shell/StageMatGround.svelte',
			// T5.1: Object Studio's mute — per-mesh cloned transparent materials on the
			// already-rendered bodies. No camera, control object, pick root or renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageStudioMute.svelte',
			'apps/editor/src/lib/authoring/stage/shell/stage-mat-grid.ts',
			// T1 SL1: the shared resolver of "which meshes draw this subject", used by the
			// selection ink and the ghost. Pure Three reads, no camera, control object or
			// second renderer.
			'apps/editor/src/lib/authoring/stage/shell/stage-selection-source.ts',
			// The Stage snapshot's scene seam. Three supplies only the Scene/Camera
			// types; the host owns the camera, draw and renderer.
			'apps/editor/src/lib/authoring/stage/shell/stage-snapshot-scene.ts',
			'apps/editor/src/lib/authoring/stage/shell/StageFormGhost.svelte',
			// C3 checkpoint 5 — the unfolded Wall sheet. It draws the checkpoint-4
			// developed mesh on the existing Canvas and owns no camera or pick root.
			'apps/editor/src/lib/authoring/stage/shell/StageWallDevelopment.svelte',
			// T1 R — the Room strip: one developed band drawn on the existing Canvas;
			// it owns no camera, control object, pick root or second renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageRoomUnroll.svelte',
			// The one Wall-unroll pin material. It is a shared marker, not a camera,
			// control object or second renderer.
			'apps/editor/src/lib/authoring/stage/shell/StageWallPin.svelte',
			CANVAS_FILE,
			'apps/editor/src/lib/authoring/stage/shell/StageCamera.svelte',
			// R217.S28's snapshot host: an offscreen render target on the existing
			// renderer. It owns no camera authority and opens no second context.
			'apps/editor/src/lib/authoring/stage/shell/StageSnapshotRenderer.svelte',
			'apps/editor/src/lib/authoring/stage/paper-scene.ts',
			'apps/editor/src/lib/authoring/stage/paper-marks.ts',
			'apps/editor/src/lib/authoring/stage/paper-fill-geometry.ts',
			// X2's Artwork gesture owner uses vector math for artwork placement and
			// movement. It mounts no control object, camera or renderer.
			X2_ARTWORK
		].sort());

		// The pose math lives in exactly one place: the realizer copies the
		// evaluation's own matrices instead of composing its own camera.
		const camera = codeOf('apps/editor/src/lib/authoring/stage/shell/StageCamera.svelte');
		// The realization owns the matrix copy and the backend's clip convention;
		// the Camera component only hands it the evaluation.
		expect(camera).toContain('realizeEvaluatedCamera(camera, evaluation');
		expect(camera).not.toContain('camera.matrix.fromArray');
		const realization = codeOf('apps/editor/src/lib/render/camera-realization.ts');
		expect(realization).toContain('camera.matrix.fromArray(evaluation.inverseViewMatrix');
		expect(realization).toContain('camera.projectionMatrix.fromArray(evaluation.projectionMatrix');
		// One `fov` literal, and it is the construction default Threlte needs before
		// the first evaluated frame; the realizer overwrites the projection from the
		// evaluation rather than letting that default shape what is drawn.
		expect((camera.match(/fov=\{/g) ?? []).length).toBe(1);
		expect(realization).toContain('camera.near = evaluation.near');
		expect(realization).toContain('camera.far = evaluation.far');
		// T1.P02.S06 D.6 (H9) — the realizer must not ask for a frame just because
		// it ran: a task's default invalidates, which is what kept the Stage
		// rendering at rest (Bench 1: 120 of 120 idle frames). A new evaluation asks
		// for exactly one frame instead.
		expect(camera).toContain('autoInvalidate: false');
		expect(camera).toContain('stage: renderStage');
		expect(camera).toContain('before: autoRenderTask');
		expect(camera).toContain('if (!shouldRender()) return;');
		expect(camera).toContain('invalidate();');

		// The snapshot target owns its viewport in target pixels; the renderer's
		// setViewport would apply the screen DPR even with a target bound.
		const snapshot = codeOf(SNAPSHOT_HOST);
		expect(snapshot).toContain('target.viewport.set(0, 0, SNAPSHOT_WIDTH, height)');
		expect(snapshot).toContain('target.scissor.set(0, 0, SNAPSHOT_WIDTH, height)');
		expect(snapshot).toContain('target.scissorTest = false');
		expect(snapshot).not.toContain('renderer.setViewport(0, 0, SNAPSHOT_WIDTH, height)');
	});

	it('drives pose only through the host’s own inspection claim', () => {
		const sources = postureSources();
		const owners = sources.filter(({ code }) => code.includes('stage.requestViewingIntent(intent, stage.inspectionTicket()'));
		expect(owners).toHaveLength(1);
		expect(owners[0]!.code).toContain('stage.requestViewingIntent(intent, stage.inspectionTicket()');
		expect(owners[0]!.code).toContain('stage.acquireInspection(');
		// No direct pose write in the route or its posture layer: every viewing
		// intent stays owned by a claim after the layer is extracted.
		for (const { file, code } of composedSpatialHost()) expect(stripComments(code), file).not.toMatch(/\.applyIntent\s*\(/);
	});

	it('captures every pointer through a guarded helper, so a failed capture cannot strand a claim', () => {
		// `setPointerCapture` throws for a pointer that has already ended. Each press
		// claims a lease, a press or a session first; a throwing capture then left that
		// claim held and every later gesture refused. Only the helper and the pinch's
		// own try may call it.
		const sources = postureSources();
		const matches = (pattern: RegExp) => sources.filter(({ code }) => pattern.test(code));
		// ExperiencePaths already owns its own guarded path-point capture; include
		// every other composed component so extracting route markup cannot hide a
		// new, unguarded Stage capture in the lens layer.
		const pathsFile = join(EDITOR_SRC, 'lib', 'authoring', 'experience', 'ExperiencePaths.svelte');
		const guideFile = join(EDITOR_SRC, 'lib', 'authoring', 'experience', 'ExperienceGuideTrack.svelte');
		const host = composedSpatialHost().map(({ file, code }) => ({ file, code: stripComments(code) }));
		const paths = host.filter(({ file }) => file === pathsFile);
		expect(paths).toHaveLength(1);
		expect(paths[0]!.code.match(/\.setPointerCapture(?:\?\.)?\(/g) ?? []).toHaveLength(1);
		// The Guide timeline already uses an optional capture of its own; it is
		// not a Stage gesture capture. Count it separately, without overlooking
		// additional optional captures in extracted host code.
		const guide = host.filter(({ file }) => file === guideFile);
		expect(guide).toHaveLength(1);
		expect(guide[0]!.code.match(/\.setPointerCapture(?:\?\.)?\(/g) ?? []).toHaveLength(1);
		expect(guide[0]!.code).toContain('(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)');
		const raw = host.filter(({ file }) => file !== pathsFile && file !== guideFile)
			.flatMap(({ code }) => code.match(/\.setPointerCapture(?:\?\.)?\(/g) ?? []);
		expect(raw).toHaveLength(1);
		expect(matches(/function capturePointer\([^)]*\): boolean \{\s*try \{\s*target\.setPointerCapture\(pointerId\);/)).toHaveLength(1);
		expect(matches(/try \{\s*surface\.setPointerCapture\(event\.pointerId\);\s*\} catch/)).toHaveLength(1);
		const guarded = [EXPERIENCE_LENS, EXPERIENCE_VIEW_EDIT_SESSION]
			.map((file) => stripComments(readFileSync(file, 'utf8')))
			.filter((source) => /capture === null \|\| !(?:ports\.)?host\.capturePointer\(capture, event\.pointerId\)/.test(source));
		expect(guarded).toHaveLength(1);
	});

	it('renders one geometry set and takes Plan eligibility from the representation, not a second renderer', () => {
		// The Plan representation (`evaluateLayoutPlan`) is Layout-owned **data**: cut,
		// projected, hidden and symbol streams with membership and Reveal. The Stage's
		// Plan *reading* is the same canonical geometry under the exact orthographic
		// endpoint, so the representation must reach the host as eligibility and
		// membership, never as a second renderer, a clipped geometry copy or a 2D
		// transform of the same mesh. A defect here is invisible in a lane report: the
		// drawing would simply disagree with what the hit path calls selectable.
		const region = stripComments(readFileSync(CORE_REGION_VIEWS, 'utf8'));
		const canvas = codeOf(CANVAS_FILE);

		// One geometry set: the Canvas takes the compiled domain geometry and the
		// renderer components take that and nothing else. The retained Plan reaches it
		// as one typed value for the Paper layer; the Canvas itself never interprets a
		// fragment, groups streams or builds plan geometry.
		expect(canvas).toContain('geometry: CompiledLayoutGeometry');
		expect(readSource(relativeToRepo(ROUTE_VIEWPORT))).toContain('<StageCanvas');
		expect(region).toContain('geometry: snapshot.domain.geometry');
		expect(canvas).toContain('plan?: PlanEvaluation | null');
		expect(canvas).toContain("from './StagePaper.svelte'");
		expect(canvas).not.toMatch(/PlanFragment|planParameters|buildPaperPlan/);
		// Paper is the one consumer of the Plan as a drawing, and it reads the same
		// evaluation the hit path uses.
		const paper = codeOf('apps/editor/src/lib/authoring/stage/shell/StagePaper.svelte');
		expect(paper).toContain("from '../paper-plan'");
		expect(paper).toContain('buildPaperPlan(clipPlanRegionFragments(plan, resolvedSlice), compiled, footprints');

		// The representation drives eligibility and the Index, through the facade's
		// own evaluation — the same call the hit path makes.
		const viewport = codeOf(STAGE_VIEWPORT);
		expect(viewport).toContain('stage.setPlanParameters(parameters)');
		expect(viewport).toContain('stage.plan()');
		const input = codeOf(X2_INPUT);
		expect(input).toContain('planView.membership');
		expect(input).toContain('stage.resolveSourceHit(');
	});

	it('binds the project read to the session, so a stale load cannot install', () => {
		// The route used to hold a private `AbortController` nobody cancelled: an
		// older GET or admission completing after a replacement (or after teardown)
		// installed itself over the newer source and mounted a stage no one would
		// dispose. The mechanism is the session's own cancellation registry, so the
		// call site — not the helper's unit test — is what proves the host uses it.
		const composed = [...importClosure([ROUTE])]
			.filter((file) => file === ROUTE || file.startsWith(`${PROJECT_SESSION_DIR}/`))
			.filter((file) => /\.(svelte|ts)$/.test(file))
			.map((file) => ({ file, code: stripComments(readFileSync(file, 'utf8')) }));
		// Model resolution has its own bound load; identify the project read rather
		// than confusing it with that independent, route-owned operation.
		const owners = composed.filter(({ code }) => code.replace(/\s+/g, ' ').includes('runBoundLoad(session, (signal) => fetchOutcome('));
		expect(owners).toHaveLength(1);
		const owner = owners[0]!.code;
		if (owners[0]!.file !== ROUTE) {
			const layer = [ROUTE, ...readdirSync(WIRING).filter((file) => file.endsWith('.ts')).map((file) => join(WIRING, file))];
			expect(layer.some((file) =>
				constructsImportedOwner(file, readFileSync(file, 'utf8'), owners[0]!.file, 'createProjectSession')
			)).toBe(true);
		}
		expect(owner).toContain('runBoundLoad(session,');
		expect(owner).toContain('session.isCurrent(token)');
		// Project actions have their own request cancellation and register it with
		// the session writer registry. The project read itself must continue to use
		// `runBoundLoad`, not a private controller the session cannot cancel.
		expect(owner.replace(/\s+/g, '')).toContain("session.writers().register('project-action',token,()=>controller.abort())");
		for (const { file, code } of composed) expect(code, file).not.toMatch(/loadProject\([^)]*controller\.signal/);
	});

	it('holds the gesture contract at the route: refusals and every ending release once', () => {
		// `acquireGesture` and the transition policies were tested at the session while
		// the route ignored both: a refused acquisition still started the drag, a
		// browser-cancelled pointer left the lease held, and a reading flip left a
		// cancelled gesture's samples panning. The policy run itself is the facade's
		// (behavioural in `stage-facade`); what only the route can prove is that it
		// acts on the answer and ends the gesture at every ending.
		const route = stripComments(readFileSync(ROUTE, 'utf8'));
		const input = stripComments(readFileSync(join(REPO_ROOT, X2_INPUT), 'utf8'));
		expect(input).toContain("acquisition.kind !== 'granted'");
		const viewport = stripComments(readFileSync(ROUTE_VIEWPORT, 'utf8'));
		expect(viewport).toContain('onpointercancel={(event) => input.pointerCancel(event)}');
		expect(viewport).toContain('onlostpointercapture={(event) => input.lostPointerCapture(event)}');
		// A reading change must end the route press after the lease policy runs.
		// The mounted spatial-route-gesture suite also proves the adapter receives
		// the interruption first and preserves its exact Resume/Discard proposal.
		const viewing = stripComments(readFileSync(STAGE_VIEWING, 'utf8'));
		const reading = viewing.slice(viewing.indexOf('function endPressForReading('), viewing.indexOf('function patchDrafting('));
		expect(reading).toMatch(/if \(stageInput\.drag !== null && session\.gesture\(\) === null\) \{[\s\S]*stageInput\.interrupt\('reading-change'\);/);
		// One ending, used by every path, so a policy-released lease is not released
		// twice and no ending is forgotten.
		expect((input.match(/function endGesture\(\)/g) ?? []).length).toBe(1);

		// The click that follows pointerup still has to know how far the pointer travelled,
		// so a normal ending **ends** the press decision while an interruption aborts it.
		// Collapsing the two is how every drag came to select what it was dropped on.
		const pointerUpBody = input.slice(input.indexOf('function pointerUp('), input.indexOf('function pointerCancel('));
		expect(pointerUpBody).toContain('input.press.end(event.pointerId)');
		expect(pointerUpBody).not.toContain('input.press.abort(');

		// Every environmental ending reaches the same interruption path, which
		// delivers cancel to the adapter before dropping the lease and capture.
		const interruption = input.slice(input.indexOf('function interrupt('), input.indexOf('function pointerDown('));
		expect(interruption).toContain("phase: 'cancel'");
		expect(interruption).toContain('abortGesture()');
		const pointerCancel = input.slice(input.indexOf('function pointerCancel('), input.indexOf('function lostPointerCapture('));
		const lostCapture = input.slice(input.indexOf('function lostPointerCapture('), input.indexOf('function pointerIdOf('));
		expect(pointerCancel).toContain("interrupt('pointercancel')");
		expect(lostCapture).toContain("interrupt('lostpointercapture')");
		expect(input).toContain('input.press.decide(');
		expect(route).toContain('createStagePressTracker()');

		// Pointer ownership: a refused second pointer cannot end the holder's press, and its
		// own click is marked so it cannot select either.
		expect(input).toContain('input.press.refuse(event.pointerId)');
		expect(input).toContain("interrupt('second-pointer')");

		// …and its **movement** is refused too, before any sample is consumed. Movement is
		// the one event a refused pointer keeps producing, and the owner's drag origin is
		// not where that pointer is, so taking its coordinates pans by the distance between
		// two fingers.
		const pointerMove = input.slice(input.indexOf('function pointerMove('), input.indexOf('function pointerUp('));
		expect(pointerMove).toContain('if (!input.press.ownsPointer(event.pointerId)) return;');
		const singlePointerMove = pointerMove.slice(pointerMove.lastIndexOf('if (!input.press.ownsPointer(event.pointerId)) return;'));
		expect(singlePointerMove.indexOf('input.press.ownsPointer(event.pointerId)')).toBeLessThan(singlePointerMove.indexOf('input.pan('));
	});

	it('measures the viewport in one place and never scales the stage with CSS', () => {
		// The CSS rect a pointer is reported in and the rect the evaluation was
		// computed for must be the same rectangle. A second measurement (a
		// `getBoundingClientRect` at a call site, a `clientWidth` read somewhere else)
		// or a CSS `scale` on the surface would make the drawn image, the ray the
		// pointer casts and every overlay land in different coordinate spaces — and
		// none of the three would look wrong on its own.
		const route = stripComments(readFileSync(ROUTE, 'utf8'));
		const heightSheet = codeOf(HEIGHT_SHEET);
		// Blank only the two sanctioned rail reads, not the whole file: any other
		// measurement in the Sheet still has to fail the single-measurer rule.
		const sanctionedHeightSheet = heightSheet.replaceAll(HEIGHT_SHEET_RAIL_READ, '');
		// The extracted lower column measures its own dock span for the layout lane
		// variables; that is chrome layout, never the Stage surface rectangle.
		const toolbars = codeOf(relativeToRepo(ROUTE_TOOLBARS));
		const sanctionedToolbars = toolbars.replaceAll('column.getBoundingClientRect().height', '');
		// The Sheet lane measures its own width to publish a chrome inset.
		const viewportRegion = codeOf(relativeToRepo(ROUTE_VIEWPORT));
		const sanctionedViewportRegion = viewportRegion.replaceAll('lane.getBoundingClientRect().width', '');
		// R217.S28's snapshot host composes a fixed offscreen capture rect; its
		// `devicePixelRatio: 1` is a target definition, not a viewport measurement.
		// Blank exactly that one literal and prove it remains the only occurrence.
		const snapshotHost = codeOf(SNAPSHOT_HOST);
		const sanctionedSnapshotHost = snapshotHost.replace('devicePixelRatio: 1', '');
		// Existing Experience homes measure their own Guide/View rails and scale
		// their glyph artwork, not the Stage. Blank only those exact known reads and
		// transforms, and verify their counts; scan every reachable Experience
		// component so moving the lens markup cannot hide a new Stage measurement.
		const experienceDir = join(EDITOR_SRC, 'lib', 'authoring', 'experience');
		const allowed: Record<string, readonly (readonly [string, number])[]> = {
			'ExperienceGuide.svelte': [],
			'ExperienceGuideCards.svelte': [
				['barEl.getBoundingClientRect()', 1],
				['els[index]!.getBoundingClientRect()', 1],
				['scroller.getBoundingClientRect()', 1],
				['scroller.clientWidth', 5],
				[' scale(.9)', 1]
			],
			'ExperienceGuideTrack.svelte': [
				['element.getBoundingClientRect()', 1],
				['(row ?? barEl).getBoundingClientRect()', 1],
				['barEl.getBoundingClientRect()', 1]
			],
			'ExperienceViewRail.svelte': [['(event.currentTarget as HTMLElement).getBoundingClientRect()', 1]],
			'ExperienceMarks.svelte': [[' scale(${scale})', 1]]
		};
		const hostLayers = composedSpatialHost()
			.filter(({ file }) => file.startsWith(`${experienceDir}/`) || file.startsWith(`${PROJECT_SESSION_DIR}/`))
			.map(({ file, code }) => {
				let checked = stripComments(code);
				for (const [literal, count] of allowed[file.slice(experienceDir.length + 1)] ?? []) {
					expect(checked.split(literal).length - 1, `${file}: ${literal}`).toBe(count);
					checked = checked.replaceAll(literal, '');
				}
				return { file, code: checked };
			});
		const sources: readonly (readonly [string, string])[] = [
			[ROUTE, route],
			...hostLayers.map(({ file, code }) => [file, stripComments(code)] as const),
			...STAGE_FILES.map(
				(file) =>
					[
						file,
						file === HEIGHT_SHEET
							? sanctionedHeightSheet
							: file === relativeToRepo(ROUTE_TOOLBARS)
								? sanctionedToolbars
								: file === relativeToRepo(ROUTE_VIEWPORT)
									? sanctionedViewportRegion
							: file === SNAPSHOT_HOST
								? sanctionedSnapshotHost
								: codeOf(file)
					] as const
			)
		];
		// These elements measure chrome for collision clearance. They never supply projection or pointer coordinates.
		const chromeReads: Record<string, readonly string[]> = {
			'StageEnvironmentControl.svelte': [
				'stage.getBoundingClientRect()', 'dock?.getBoundingClientRect()', 'item.getBoundingClientRect()'
			],
			'StagePopover.svelte': ['node.getBoundingClientRect()'],
			// U5: the floating Paint colour picker anchors above Custom colour inside its lane.
			'StagePaintTray.svelte': ['parent.getBoundingClientRect()', 'trigger.getBoundingClientRect()'],
			'EditorCard.svelte': ['cardNode.getBoundingClientRect()']
		};
		const measurers = sources
			.map(([file, source]) => [file, (chromeReads[file.split('/').at(-1)!] ?? [])
				.reduce((code, literal) => code.replace(literal, ''), source)] as const)
			.filter(([, source]) =>
				/getBoundingClientRect\(|\.clientWidth\b|\.clientHeight\b/.test(source)
			)
			.map(([file]) => file);
		expect(measurers).toEqual([STAGE_VIEWPORT]);
		expect((snapshotHost.match(/devicePixelRatio/g) ?? []).length).toBe(1);
		expect(snapshotHost).not.toMatch(/getBoundingClientRect|clientWidth|clientHeight/);
		expect((heightSheet.match(/getBoundingClientRect/g) ?? []).length).toBe(2);
		expect((toolbars.match(/column\.getBoundingClientRect\(\)\.height/g) ?? []).length).toBe(2);
		expect(sanctionedToolbars).not.toMatch(/getBoundingClientRect|clientWidth|clientHeight/);
		expect((viewportRegion.match(/lane\.getBoundingClientRect\(\)\.width/g) ?? []).length).toBe(1);
		expect(sanctionedViewportRegion).not.toMatch(/getBoundingClientRect|clientWidth|clientHeight/);
		expect(sanctionedHeightSheet).not.toMatch(
			/getBoundingClientRect|clientWidth|clientHeight|devicePixelRatio/
		);
		// The route composes the controller and never measures the surface itself.
		expect(route).not.toMatch(/getBoundingClientRect|clientWidth|clientHeight|devicePixelRatio/);
		expect(route).toContain('stageViewport.measure()');
		// One function reads the element — one `clientWidth`/`clientHeight` pair and
		// one left/top pair — and both the mount and the per-frame refresh call it.
		const viewport = codeOf(STAGE_VIEWPORT);
		expect((viewport.match(/getBoundingClientRect\(\)/g) ?? []).length).toBe(2);
		expect((viewport.match(/clientWidth/g) ?? []).length).toBe(1);
		expect((viewport.match(/clientHeight/g) ?? []).length).toBe(1);
		expect((viewport.match(/function measure\(\)/g) ?? []).length).toBe(1);
		expect(viewport).toContain('scheduler.request(tick)');
		expect(route).not.toContain('requestAnimationFrame(tick)');

		// Chrome may translate (that is layout of the chrome itself); nothing in the
		// Stage may scale or matrix-transform the surface. Comments are blanked
		// upstream, so this reads declarations only.
		// The cursor glyph source transforms only its embedded SVG artwork to orient
		// the pointer preview; it does not transform the Stage surface.
		const surfaceSources = sources.filter(([file]) =>
			file !== 'apps/editor/src/lib/authoring/stage/stage-glyphs.ts'
		);
		const scaling = surfaceSources
			.filter(([, source]) => /(?:^|[\s;{])(?:scale|scale3d|matrix|matrix3d)\s*\(/m.test(source))
			.map(([file]) => file);
		expect(scaling).toEqual([]);
	});
});

/**
 * R217.S22 — the lanes beside the Stage, the Card during a gesture and the Card's fold.
 * Source inspection is the proof here: the route is mounted only in a browser for the
 * Camera and layout facts, and the rules below are composition decisions, not behaviour a
 * jsdom layout could observe. The mounted route suite proves the behaviour they enable.
 */
describe('Stage shell lanes and the Card (R217.S22)', () => {
	it('never submits a Camera intent, fit or Plan change from a lane measurement', () => {
		// A lane observer changes placement only. Its effect bodies name no intent, no
		// framing, no Plan parameter and no Camera: layout never moves the Camera.
		const toolbars = stripComments(readFileSync(ROUTE_TOOLBARS, 'utf8'));
		const start = toolbars.indexOf('const column = lowerColumn;');
		const end = toolbars.indexOf('function checked(');
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const lanes = toolbars.slice(start, end);
		expect(lanes.match(/new ResizeObserver/g) ?? []).toHaveLength(1);
		expect(lanes).not.toMatch(/submit\(|requestViewingIntent|acquireInspection|\bfit\(|bringIntoView|setPlanParameters|camera\./);
	});

	it('fades the Card and takes no pointer events while an authored gesture is live, never for navigation or a camera edit', () => {
		const card = codeOf('apps/editor/src/lib/authoring/stage/shell/EditorCard.svelte');
		expect(card).toMatch(/\.card\.gesturing \{[^}]*pointer-events: none;/);
		expect(card).toMatch(/\.card\.gesturing \{[^}]*opacity: 0\.2;/);
		const route = stripComments(readFileSync(ROUTE, 'utf8'));
		// The flag is the live lease the session holds; a navigation press is excluded, and
		// review round 3 (sheet §24, Card only) keeps the Card clear while a camera is edited.
		const owners = postureSources().filter(({ code }) => code.includes('const cameraEdit ='));
		expect(owners).toHaveLength(1);
		expect(owners[0]!.code).toMatch(/const cameraEdit =\s*lease !== null &&\s*\(lease\.owner === 'experience-view-edit' \|\| lease\.owner === 'experience-path-point'\);/);
		expect(owners[0]!.code).toContain('const gesturing = lease !== null && lease.navigation !== true && !cameraEdit;');
		const regionModels = stripComments(readFileSync(join(EDITOR_SRC, 'lib', 'authoring', 'workspace', 'host', 'wiring', 'stage-region-models.svelte.ts'), 'utf8'));
		expect(regionModels).toContain('gesturing: input.shell.cardGesturing');
	});

	it('states no plain "Nothing selectable there." for an ordinary empty click, but keeps the excluded-subjects reason', () => {
		const sources = postureSources();
		for (const { file, code } of composedSpatialHost()) expect(stripComments(code), file).not.toContain("'Nothing selectable there.'");
		expect(sources.filter(({ code }) => code.includes('Nothing selectable there — some subjects are excluded from this Plan; Reveal one from the Index.'))).toHaveLength(1);
	});

	it('keeps pin creation and jumps while leaving pin removal unexposed', () => {
		const route = stripComments(readFileSync(ROUTE, 'utf8'));
		expect(route).not.toContain('pinHintSeen');
		const region = stripComments(readFileSync(CORE_REGION_VIEWS, 'utf8'));
		expect(region).toContain('shell.addHeightPin');
		expect(region).toContain('onAddPin: shell.addHeightPin');
		expect(route + region).not.toContain('removeHeightPin');
		expect(route + region).not.toContain('onRemovePin');
		const sheet = codeOf(HEIGHT_SHEET);
		expect(sheet).not.toContain('PIN_HINT_MS');
		expect(sheet).not.toContain('pin-context');
		expect(sheet).not.toContain('numeric');
		expect(sheet).not.toContain('Remove pin');
		expect(sheet).toContain('onAddPin');
		expect(sheet).toContain("onSetHorizon({ levelId, heightMeters: pin }, 'tick')");
	});
});

/**
 * R217.S23 — the Ink row, the constrained-width Index and its scrim. The row and the scrim
 * are composition decisions (a z-order, a bounded span, a material), so source inspection
 * is the proof. The mounted route suite proves the behaviour they enable, and the browser
 * record measures the rectangles and the ground.
 */
const SHELL_ROLES = readSource('apps/editor/src/lib/design/presentation-tokens.css');
const INSTRUMENT_HOST = 'apps/editor/src/lib/authoring/stage/shell/StageInstrumentHost.svelte';
const INK_PALETTE = 'apps/editor/src/lib/authoring/adapters/layout/LayoutInkPalette.svelte';
const OPENING_PALETTE = 'apps/editor/src/lib/authoring/adapters/layout/LayoutOpeningPalette.svelte';
const SCENE_INSTRUMENT = 'apps/editor/src/lib/authoring/adapters/scene/SceneTransformInstrument.svelte';
const CARD = 'apps/editor/src/lib/authoring/stage/shell/EditorCard.svelte';

/** One shell role's colour, read from the shipped map so the test cannot drift from it. */
function shellToken(name: string): string {
	const match = SHELL_ROLES.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`));
	if (match === null) throw new Error(`the shell roles define no --${name}`);
	return match[1]!;
}

/** WCAG 2.x relative luminance of an sRGB hex colour. */
function relativeLuminance(hex: string): number {
	const value = parseInt(hex.slice(1), 16);
	const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
		const srgb = channel / 255;
		return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/** The WCAG contrast ratio between two hex colours. */
function contrastRatio(first: string, second: string): number {
	const [light, dark] = [relativeLuminance(first), relativeLuminance(second)].sort((a, b) => b - a);
	return (light! + 0.05) / (dark! + 0.05);
}

/** `top` at `alpha` composited over `bottom`, as the hex the eye sees. */
function compositeOver(top: string, alpha: number, bottom: string): string {
	const mix = (index: number): string => {
		const a = parseInt(top.slice(1 + index * 2, 3 + index * 2), 16);
		const b = parseInt(bottom.slice(1 + index * 2, 3 + index * 2), 16);
		return Math.round(a * alpha + b * (1 - alpha)).toString(16).padStart(2, '0');
	};
	return `#${mix(0)}${mix(1)}${mix(2)}`;
}

describe('Ink row, constrained Index and scrim (R217.S23)', () => {
	it('draws the instrument as one dock-material row, with no caption or titled panel', () => {
		const host = codeOf(INSTRUMENT_HOST);
		expect(host).not.toContain('World Instrument');
		expect(host).not.toContain('eyebrow');
		expect(host).toContain('background: var(--shell-forest);');
		// The adapter's content is the body; its facts stay on the head's tooltip, not in a block.
		expect(host).not.toContain('contributed-facts');
		expect(host).not.toContain('contributed-summary');
		// A tall instrument scrolls inside its own body rather than growing over the Stage.
		expect(host).toMatch(/max-height: min\(24rem, 60vh\);/);
		expect(host).toMatch(/\.instrument-body \{[^}]*overflow: auto;/);
	});

	it('describes the instrument by its facts and offers an info control, not a hover title', () => {
		const host = codeOf(INSTRUMENT_HOST);
		expect(host).toContain('aria-describedby={facts.length > 0 ? descriptionId : undefined}');
		expect(host).toContain('aria-controls={aboutId}');
		expect(host).toContain('aria-expanded={aboutOpen}');
		expect(host).not.toMatch(/title=\{factsText/);
		// The header's own comment states the facts' reachable routes, as the code does.
		expect(host).toContain('aria-describedby={descriptionId}');
	});

	it('draws the palette, Opening and Objects instruments only from shell roles, with no retired literal', () => {
		for (const file of [INSTRUMENT_HOST, INK_PALETTE, OPENING_PALETTE, SCENE_INSTRUMENT]) {
			expect(codeOf(file), file).not.toMatch(/#8f8a99|#635a6f|#292632|#241f2b/);
		}
	});

	it('keeps the Stage rectangle fixed behind the Index at every width', () => {
		const viewport = stripComments(readFileSync(ROUTE_VIEWPORT, 'utf8'));
		const panels = stripComments(readFileSync(ROUTE_PANELS, 'utf8'));
		expect(viewport).toMatch(/\.stage-frame \{[^}]*position: absolute;[^}]*inset: 0;/);
		expect(panels).toMatch(/:global\(\.plate-index\) \{[^}]*position: absolute;[^}]*inset: 0 auto 0 0;/);
	});

	it('ends the constrained Index above the lower column and drops the viewport-sized shadow', () => {
		const route = stripComments(readFileSync(ROUTE_COMPONENT, 'utf8'));
		const panels = stripComments(readFileSync(ROUTE_PANELS, 'utf8'));
		// Extracted Experience markup cannot reintroduce the viewport-sized shadow.
		for (const { file, code } of composedSpatialHost()) expect(stripComments(code), file).not.toContain('100vmax');
		expect(panels).toContain('bottom: calc(0.75rem + var(--lower-column-height, 0px) + 0.5rem);');
		expect(panels).toMatch(/\.index-scrim \{[^}]*bottom: calc\(0\.75rem \+ var\(--lower-column-height, 0px\)\);/);
		// The lane variables are published on the body that holds the Index and the scrim.
		expect(route).toMatch(/class="editor-body"\s*\n\s*style=\{`--lower-column-height/);
	});

	it('stacks the scrim beneath the dock, the drafting controls and the Card, with the Index above all', () => {
		const route = stripComments(readFileSync(ROUTE, 'utf8'));
		const panels = stripComments(readFileSync(ROUTE_PANELS, 'utf8'));
		const toolbars = stripComments(readFileSync(ROUTE_TOOLBARS, 'utf8'));
		const card = codeOf(CARD);
		const z = (source: string, selector: string): number => {
			const match = source.match(new RegExp(`${selector} \\{[^}]*z-index: (\\d+);`));
			if (match === null) throw new Error(`no z-index on ${selector}`);
			return Number(match[1]);
		};
		const scrim = z(panels, '\\.index-scrim');
		const lower = z(toolbars, '\\.lower-column');
		const cardLayer = z(card, '\\.card');
		const index = z(panels, ':global\\(\\.plate-index\\)');
		expect(scrim).toBeLessThan(lower);
		expect(lower).toBeLessThan(cardLayer);
		expect(cardLayer).toBeLessThan(index);
	});

	it('renders the scrim only for an open constrained Index, as a pointer-only close target', () => {
		const panels = stripComments(readFileSync(ROUTE_PANELS, 'utf8'));
		expect(panels).toContain('{#if !previewing && scrim}');
		expect(panels).toContain('onclick={() => onCloseScrim?.()}');
		expect(panels).toContain('tabindex="-1"');
	});

	it('keeps the Room reading camera-free and ends it on any invalid rebuild', () => {
		const store = stripComments(
			readFileSync(join(STAGE_DIR, '..', 'layout', 'room-unroll-store.svelte.ts'), 'utf8'),
		);
		const host = stripComments(readFileSync(UNFOLD_OWNER, 'utf8'));
		const press = stripComments(readFileSync(join(STAGE_DIR, 'route', 'room-unroll-press.ts'), 'utf8'));

		// Entering the reading and Put back never move the camera: framing stays an
		// explicit action through the Stage's own viewing intents, never a
		// consequence of the reading.
		expect(store).not.toContain('setCameraPort');
		expect(store).not.toContain('requestViewingIntent');
		expect(host).not.toContain('attachRoomCameraPort');

		// The rebuild rule is one pure decision (`roomUnrollRebuild`) applied through
		// one tested function (`applyRoomUnrollRebuild`): a Room that disappears, a
		// thrown read and a build that is no longer a strip all end the session, so
		// the last accepted strip can never stay pickable after the revision
		// invalidated it.
		expect(host).toContain('roomUnrollRebuild({');
		expect(host).toContain('applyRoomUnrollRebuild(rebuilt)');
		expect(store).toContain('export function applyRoomUnrollRebuild');
		expect(store).toContain('roomUnroll.exit();');

		// A live strip behind a Plan frame draws nothing, so it must not take a press.
		expect(press).toContain("current.settledReading === 'plan'");
	});
});
