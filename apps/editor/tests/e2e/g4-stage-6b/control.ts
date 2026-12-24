/**
 * G4 Stage 6b WS0 · qualification control and observation helpers.
 *
 * Harness-side orchestration only. Every renderer fact comes from the
 * production DEV hooks: `__biskiqWorldQualification` (read-only per-surface
 * inspector), `__biskiqCanvasQualification` (backend/device/host read),
 * `__biskiqCanvasCapture` / `__biskiqCanvasView` (offscreen readback and view
 * control) and `__biskiqCanvasHosts` (host lifecycle). Nothing here changes a
 * production code path.
 */
import {
	matchComposition,
	type DisplayedPlane,
	type MatchedComposition,
	type MatchedSide,
	type PassPlanes,
} from './matched-composition';

type Vec3 = [number, number, number];

type WorldQualification = {
	snapshot(): Record<string, unknown>;
	sampleIllumination(samples: readonly { position: Vec3; normal?: Vec3 }[]): unknown;
	setPassCapture(enabled: boolean): unknown;
	setCausticEnabled(enabled: boolean): unknown;
	faultInjectStaleDraw(): Record<string, unknown> | null;
	clearInjectedStaleDrawRecord(): Record<string, unknown> | null;
	startTelemetry(limit?: number): unknown;
	stopTelemetry(): void;
	telemetry(): unknown;
	g3Readback(samples?: readonly { name: string; position: Vec3 }[], pixels?: readonly (readonly [number, number])[], withPlanes?: boolean): Record<string, unknown> | null;
};

type CanvasQualification = {
	read(): Promise<Record<string, unknown>>;
};

type G3State = {
	requested: number;
	published: number;
	finals: number;
	cancelled: number;
	superseded: number;
	refused: number;
	shown: boolean;
	shownEpoch: string | null;
	presentationFrames: number;
	wrongEpochPresentations: number;
	lastReason: string | null;
	withheldReason: string | null;
	textureBytes: number;
	lastPresentedAt: number | null;
};

type LastPass = {
	at: number;
	epoch: string;
	epochCurrent: boolean;
	final: boolean;
	width: number;
	height: number;
	spp: number;
	g4Labels: string[] | null;
	g4AdditiveOk: boolean | null;
	g4MaxAdditiveError: number | null;
} | null;

type SlimState = {
	epoch: { project: string; source: number; assets: number; acceptance: number };
	epochKey: string;
	dependencyKey: string;
	illumination: { key: string; generation: number; source: string; qualified: boolean } | null;
	illuminationDemand: number;
	localPhase: string;
	revision: number;
	selectionRevision: number;
	capturePasses: boolean;
	causticQualificationEnabled: boolean;
	g3: G3State | null;
	caustic: Record<string, unknown> | null;
	skylight: Record<string, unknown> | null;
	lastPass: LastPass;
	capacity: Record<string, unknown> | null;
	coordinator: Record<string, unknown> | null;
	solidNavigation: Record<string, unknown> | null;
};

type QualWindow = Window & {
	__biskiqCausticDispersiveReplay?: Record<string, unknown> | null;
	__biskiqWorldQualification?: Record<string, WorldQualification>;
	__biskiqCanvasQualification?: Record<string, CanvasQualification>;
	__biskiqCanvasView?: (surface: string, next?: { position: Vec3; target: Vec3; fov?: number; projection?: readonly number[] }) => unknown;
	__biskiqCanvasCapture?: (
		surface: string,
		options?: { mode?: 'graded' | 'linear'; points?: readonly Vec3[]; rgba?: boolean },
	) => Promise<Record<string, unknown> | null>;
	g4Exhibition?: {
		load(options?: Record<string, unknown>): Promise<unknown>;
		setPose(pose: { eye: Vec3; target: Vec3; fov: number }): unknown;
		setNamedPose(name: string): unknown;
		info(): { pose: { eye: Vec3; target: Vec3; fov: number }; [key: string]: unknown };
	};
};

type ViewRead = {
	position: Vec3;
	direction: Vec3;
	fov: number | null;
	near: number | null;
	far: number | null;
	projection?: readonly number[];
};

type ViewSet = {
	position: Vec3;
	target: Vec3;
	fov?: number;
	projection?: readonly number[];
};

const w = (): QualWindow => window as unknown as QualWindow;
const world = (surface: 'stage' | 'preview'): WorldQualification | null =>
	w().__biskiqWorldQualification?.[surface] ?? null;
const canvasQual = (surface: 'stage' | 'preview'): CanvasQualification | null =>
	w().__biskiqCanvasQualification?.[surface] ?? null;

export const nextFrame = (): Promise<void> =>
	new Promise((resolve) => requestAnimationFrame(() => resolve()));
export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

/** Slim a World reflection snapshot for timelines without the large install tables. */
export function slimSnapshot(raw: Record<string, unknown> | null | undefined): SlimState | null {
	if (!raw) return null;
	const snapshot = raw as Record<string, any>;
	const g3 = snapshot.g3
		? (({ last: _last, refusedSolids, ...rest }) => ({
				...rest,
				refusedSolids: Array.isArray(refusedSolids) ? refusedSolids : [],
			}))(snapshot.g3)
		: null;
	const skylight = snapshot.skylight
		? {
				installed: snapshot.skylight.installed?.level ?? snapshot.skylight.installed ?? null,
				failed: snapshot.skylight.failed ?? null,
				provisional: snapshot.skylight.provisional ?? null,
				publications: snapshot.skylight.publications ?? null,
				work: snapshot.skylight.work ?? null,
				faces: snapshot.skylight.faces ?? null,
				tiers: snapshot.skylight.tiers ? Object.keys(snapshot.skylight.tiers) : null,
				jobQueue: snapshot.skylight.jobQueue ?? null,
				bounce: snapshot.skylight.bounce
					? {
							transport: snapshot.skylight.bounce.transport,
							withheld: snapshot.skylight.bounce.withheld,
							faces: snapshot.skylight.bounce.faces,
							installed: snapshot.skylight.bounce.installed,
							coarse: snapshot.skylight.bounce.coarse,
							fine: snapshot.skylight.bounce.fine,
							superseded: snapshot.skylight.bounce.superseded,
							rejected: snapshot.skylight.bounce.rejected,
							cancellations: snapshot.skylight.bounce.cancellations,
							settledMs: snapshot.skylight.bounce.settledMs,
							failed: snapshot.skylight.bounce.failed,
						}
					: null,
			}
		: null;
	return {
		epoch: snapshot.epoch,
		epochKey: snapshot.epochKey,
		dependencyKey: snapshot.dependencyKey,
		illumination: snapshot.illumination ?? null,
		illuminationDemand: snapshot.illuminationDemand ?? null,
		localPhase: snapshot.localPhase ?? null,
		revision: snapshot.revision ?? null,
		selectionRevision: snapshot.selectionRevision ?? null,
		capturePasses: snapshot.capturePasses ?? false,
		causticQualificationEnabled: snapshot.causticQualificationEnabled ?? true,
		g3,
		caustic: snapshot.caustic ?? null,
		skylight,
		lastPass: snapshot.lastPass ?? null,
		capacity: snapshot.capacity ?? null,
		coordinator: snapshot.coordinator ?? null,
		solidNavigation: snapshot.solidNavigation ?? null,
	};
}

export function readState(): { stage: SlimState | null; preview: SlimState | null } {
	return {
		stage: slimSnapshot(world('stage')?.snapshot() ?? null),
		preview: slimSnapshot(world('preview')?.snapshot() ?? null),
	};
}

export function settledOf(
	state: SlimState | null,
	options: { epochKey?: string; minPassAt?: number } = {},
): boolean {
	if (!state?.g3 || !state.lastPass) return false;
	if (options.epochKey !== undefined && state.epochKey !== options.epochKey) return false;
	if (options.minPassAt !== undefined && state.lastPass.at < options.minPassAt) return false;
	return (
		state.g3.finals > 0 &&
		state.g3.shown === true &&
		state.g3.shownEpoch === state.epochKey &&
		state.lastPass.final === true &&
		state.lastPass.epochCurrent === true &&
		state.lastPass.epoch === state.epochKey
	);
}

/** Point the Preview camera at the Stage camera's actual settled view. */
/** Largest absolute element difference between two 4x4 matrices, or null. */
function projectionDifference(
	a: readonly number[] | undefined,
	b: readonly number[] | undefined,
): number | null {
	if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 16 || b.length !== 16) return null;
	let max = 0;
	for (let i = 0; i < 16; i += 1) max = Math.max(max, Math.abs(a[i]! - b[i]!));
	return max;
}

/** Point the Preview camera at the Stage camera's actual settled view and projection. */
export function syncPreviewToStage(): Record<string, unknown> | null {
	const view = w().__biskiqCanvasView?.('stage') as ViewRead | null | undefined;
	if (!view || !Array.isArray(view.position) || !Array.isArray(view.direction)) return null;
	const target: Vec3 = [
		view.position[0] + view.direction[0] * 10,
		view.position[1] + view.direction[1] * 10,
		view.position[2] + view.direction[2] * 10,
	];
	const next: ViewSet = {
		position: view.position,
		target,
		fov: view.fov ?? 60,
		...(view.projection ? { projection: view.projection } : {}),
	};
	const preview = w().__biskiqCanvasView?.('preview', next) as ViewRead | null | undefined;
	return {
		stage: view,
		preview,
		projectionMaxAbsDiff: projectionDifference(view.projection, preview?.projection),
	};
}

/** Set a named Stage evaluation pose, let the Stage camera settle, then match Preview. */
export async function syncPose(name?: string): Promise<Record<string, unknown>> {
	if (name) w().g4Exhibition?.setNamedPose(name);
	await nextFrame();
	await nextFrame();
	const views = syncPreviewToStage();
	await nextFrame();
	await nextFrame();
	return { info: w().g4Exhibition?.info() ?? null, views, state: readState() };
}

export type WaitSettledResult = {
	settled: boolean;
	elapsedMs: number;
	timedOut: boolean;
	hideSeen: boolean;
	state: { stage: SlimState | null; preview: SlimState | null };
	stageSettledAtMs: number | null;
	previewSettledAtMs: number | null;
	transitions: { wallMs: number; label: string }[];
	causticSnapshots: Record<string, unknown>[];
};

/** Wait until Stage shows a current-epoch final G3 pass (Preview is checked separately). */
export async function waitStageSettled(options: {
	timeoutMs: number;
	minPassAt?: number;
}): Promise<{
	settled: boolean;
	elapsedMs: number;
	timedOut: boolean;
	state: SlimState | null;
}> {
	const started = performance.now();
	while (performance.now() - started < options.timeoutMs) {
		const state = readState().stage;
		if (settledOf(state, options)) {
			return {
				settled: true,
				elapsedMs: Math.round(performance.now() - started),
				timedOut: false,
				state,
			};
		}
		await sleep(250);
	}
	return {
		settled: false,
		elapsedMs: Math.round(performance.now() - started),
		timedOut: true,
		state: readState().stage,
	};
}

/**
 * Wait until one surface shows a current-epoch final G3 pass; with
 * `requireG4`, one whose pass carries G4 labels (the pass that consumed a
 * published G4 product). A focused witness uses it to wait only on the surface
 * it observes; the other surface keeps running.
 */
export async function waitSurfaceSettled(options: {
	surface: 'stage' | 'preview';
	timeoutMs: number;
	requireG4?: boolean;
}): Promise<{
	settled: boolean;
	elapsedMs: number;
	timedOut: boolean;
	state: SlimState | null;
}> {
	const started = performance.now();
	// Let a just-finished G4 publication reach the mounted consumer first.
	await sleep(250);
	while (performance.now() - started < options.timeoutMs) {
		const state = readState()[options.surface];
		const carriesG4 = Array.isArray((state?.lastPass as { g4Labels?: unknown } | null)?.g4Labels);
		if (settledOf(state) && (!options.requireG4 || carriesG4)) {
			return {
				settled: true,
				elapsedMs: Math.round(performance.now() - started),
				timedOut: false,
				state,
			};
		}
		await sleep(250);
	}
	return {
		settled: false,
		elapsedMs: Math.round(performance.now() - started),
		timedOut: true,
		state: readState()[options.surface],
	};
}

/** Wait until both surfaces show a current-epoch final G3 pass. */
export async function waitSettled(options: {
	timeoutMs: number;
	epochKey?: string;
	minPassAt?: number;
}): Promise<WaitSettledResult> {
	const started = performance.now();
	let hideSeen = false;
	let stageAt: number | null = null;
	let previewAt: number | null = null;
	const transitions: { wallMs: number; label: string }[] = [];
	let lastLabel = '';
	let state = readState();
	const causticSnapshots: Record<string, unknown>[] = [];
	let lastCausticKey = '';
	let lastCausticAt = -Infinity;
	const sampleCaustic = () => {
		const caustic = state.stage?.caustic as Record<string, any> | null | undefined;
		if (!caustic) return;
		const elapsed = performance.now() - started;
		const key = JSON.stringify([
			caustic.starts,
			caustic.published,
			caustic.withheld,
			caustic.absent,
			caustic.running,
			caustic.lastStatus,
			caustic.lastReason,
			caustic.transmissionFallback,
			caustic.generationId,
			caustic.retainedKey,
			caustic.lastReport?.roots ?? null,
			caustic.lastReport?.slices ?? null,
		]);
		if (key === lastCausticKey && elapsed - lastCausticAt < 2000) return;
		lastCausticKey = key;
		lastCausticAt = elapsed;
		causticSnapshots.push({
			atMs: Math.round(elapsed),
			starts: caustic.starts ?? null,
			published: caustic.published ?? null,
			withheld: caustic.withheld ?? null,
			absent: caustic.absent ?? null,
			running: caustic.running ?? null,
			lastStatus: caustic.lastStatus ?? null,
			lastReason: caustic.lastReason ?? null,
			transmissionFallback: caustic.transmissionFallback ?? null,
			route: caustic.route ?? null,
			generationId: caustic.generationId ?? null,
			residentBytes: caustic.residentBytes ?? null,
			retainedOutcome: caustic.retainedOutcome ?? null,
			retainedKey: caustic.retainedKey ?? null,
			report: caustic.lastReport
				? {
						roots: caustic.lastReport.roots ?? null,
						slices: caustic.lastReport.slices ?? null,
						timingsMs: caustic.lastReport.timingsMs ?? null,
						memory: caustic.lastReport.memory ?? null,
						labels: caustic.lastReport.labels ?? null,
						casterAdmission: caustic.lastReport.casterAdmission ?? null,
					}
				: null,
		});
	};
	while (performance.now() - started < options.timeoutMs) {
		state = readState();
		sampleCaustic();
		const stageNow = settledOf(state.stage, options);
		const previewNow = settledOf(state.preview, options);
		if (!stageNow || !previewNow) {
			if (
				(state.stage?.epochKey && options.epochKey !== undefined && state.stage.epochKey !== options.epochKey) ||
				(state.preview?.epochKey && options.epochKey !== undefined && state.preview.epochKey !== options.epochKey)
			) {
				hideSeen = true;
			}
		}
		if (stageNow && stageAt === null) stageAt = performance.now() - started;
		if (previewNow && previewAt === null) previewAt = performance.now() - started;
		const label = [
			`S:${state.stage?.epochKey ?? '-'}:${state.stage?.g3?.shown ? 1 : 0}:${state.stage?.g3?.finals ?? 0}:${state.stage?.g3?.published ?? 0}:${state.stage?.lastPass?.at ?? 0}`,
			`P:${state.preview?.epochKey ?? '-'}:${state.preview?.g3?.shown ? 1 : 0}:${state.preview?.g3?.finals ?? 0}:${state.preview?.g3?.published ?? 0}:${state.preview?.lastPass?.at ?? 0}`,
		].join('|');
		if (label !== lastLabel) {
			lastLabel = label;
			transitions.push({ wallMs: Math.round(performance.now() - started), label });
		}
		if (stageNow && previewNow) {
			return {
				settled: true,
				elapsedMs: Math.round(performance.now() - started),
				timedOut: false,
				hideSeen,
				state: readState(),
				stageSettledAtMs: stageAt === null ? null : Math.round(stageAt),
				previewSettledAtMs: previewAt === null ? null : Math.round(previewAt),
				transitions,
				causticSnapshots,
			};
		}
		await sleep(250);
	}
	return {
		settled: false,
		elapsedMs: Math.round(performance.now() - started),
		timedOut: true,
		hideSeen,
		state: readState(),
		stageSettledAtMs: stageAt === null ? null : Math.round(stageAt),
		previewSettledAtMs: previewAt === null ? null : Math.round(previewAt),
		transitions,
		causticSnapshots,
	};
}

export type PostG4SettleResult = {
	settled: boolean;
	timedOut: boolean;
	elapsedMs: number;
	stageSettledAtMs: number | null;
	previewSettledAtMs: number | null;
	transitions: { wallMs: number; label: string }[];
	state: { stage: SlimState | null; preview: SlimState | null };
};

/**
 * Wait after a terminal G4 job for the Stage G3 pass published after the G4
 * terminal (a G4 publication hides and reschedules the Stage overlay) and for
 * Preview to be settled on a current-epoch final overlay. Preview is not given
 * a minimum pass time because a withheld Preview G4 leaves its existing pass
 * valid.
 */
export async function waitPostG4Settled(options: {
	timeoutMs: number;
}): Promise<PostG4SettleResult> {
	const started = performance.now();
	// Let any G4 publication reach the mounted consumers before sampling.
	await sleep(250);
	let stageAt: number | null = null;
	let previewAt: number | null = null;
	const transitions: { wallMs: number; label: string }[] = [];
	let lastLabel = '';
	while (performance.now() - started < options.timeoutMs) {
		const state = readState();
		// The views may be solved in turn, so the Stage's last pass can be older than this wait. A
		// final pass is only traced once the update has ended, and has to carry its light.
		const stage = state.stage?.caustic;
		const finished =
			stage?.running === false &&
			(stage.lastStatus !== 'published' ||
				(state.stage?.lastPass as { hasG4?: boolean } | null)?.hasG4 === true);
		const stageNow = finished && settledOf(state.stage);
		const previewNow = settledOf(state.preview);
		if (stageNow && stageAt === null) stageAt = performance.now() - started;
		if (previewNow && previewAt === null) previewAt = performance.now() - started;
		const label = [
			`S:${state.stage?.g3?.shown ? 1 : 0}:${state.stage?.g3?.finals ?? 0}:${state.stage?.lastPass?.at ?? 0}`,
			`P:${state.preview?.g3?.shown ? 1 : 0}:${state.preview?.g3?.finals ?? 0}:${state.preview?.lastPass?.at ?? 0}`,
		].join('|');
		if (label !== lastLabel) {
			lastLabel = label;
			transitions.push({ wallMs: Math.round(performance.now() - started), label });
		}
		if (stageNow && previewNow) {
			return {
				settled: true,
				timedOut: false,
				elapsedMs: Math.round(performance.now() - started),
				stageSettledAtMs: stageAt === null ? null : Math.round(stageAt),
				previewSettledAtMs: previewAt === null ? null : Math.round(previewAt),
				transitions,
				state,
			};
		}
		await sleep(250);
	}
	return {
		settled: false,
		timedOut: true,
		elapsedMs: Math.round(performance.now() - started),
		stageSettledAtMs: stageAt === null ? null : Math.round(stageAt),
		previewSettledAtMs: previewAt === null ? null : Math.round(previewAt),
		transitions,
		state: readState(),
	};
}

export type EpochJourney = {
	settled: boolean;
	timedOut: boolean;
	elapsedMs: number;
	epochChanged: { stage: boolean; preview: boolean };
	hideSeen: { stage: boolean; preview: boolean };
	staleOverlayShownSamples: number;
	wrongEpochPresentationDelta: number;
	stageSettledAtMs: number | null;
	previewSettledAtMs: number | null;
	before: { stage: SlimState | null; preview: SlimState | null };
	after: { stage: SlimState | null; preview: SlimState | null };
	loadResult: unknown;
	info: unknown;
	transitions: Record<string, unknown>[];
};

/** Monitor both surfaces through an accepted-source replacement until they recover. */
export async function replaceAndMonitor(
	options: Record<string, unknown>,
	timeoutMs: number,
): Promise<EpochJourney> {
	const before = readState();
	const prevStage = before.stage?.epochKey ?? null;
	const prevPreview = before.preview?.epochKey ?? null;
	const wrongBefore = {
		stage: before.stage?.g3?.wrongEpochPresentations ?? 0,
		preview: before.preview?.g3?.wrongEpochPresentations ?? 0,
	};
	const started = performance.now();
	const transitions: Record<string, unknown>[] = [];
	let lastKey = '';
	let stageChanged = false;
	let previewChanged = false;
	let stageHide = false;
	let previewHide = false;
	let staleShownSamples = 0;
	let stageAt: number | null = null;
	let previewAt: number | null = null;
	let after = before;
	let settled = false;

	const loadPromise = w().g4Exhibition!.load(options);
	let loadResult: unknown = null;
	void loadPromise.then((value) => {
		loadResult = value;
	});

	while (performance.now() - started < timeoutMs) {
		after = readState();
		const stageEpoch = after.stage?.epochKey ?? null;
		const previewEpoch = after.preview?.epochKey ?? null;
		if (prevStage !== null && stageEpoch !== null && stageEpoch !== prevStage) stageChanged = true;
		if (prevPreview !== null && previewEpoch !== null && previewEpoch !== prevPreview) previewChanged = true;
		if (stageChanged && after.stage?.g3?.shown === false) stageHide = true;
		if (previewChanged && after.preview?.g3?.shown === false) previewHide = true;
		if (stageChanged && after.stage?.g3?.shown && after.stage.g3.shownEpoch !== after.stage.epochKey) {
			staleShownSamples += 1;
		}
		if (
			previewChanged &&
			after.preview?.g3?.shown &&
			after.preview.g3.shownEpoch !== after.preview.epochKey
		) {
			staleShownSamples += 1;
		}
		const stageNow = stageChanged && settledOf(after.stage);
		const previewNow = previewChanged && settledOf(after.preview);
		if (stageNow && stageAt === null) stageAt = performance.now() - started;
		if (previewNow && previewAt === null) previewAt = performance.now() - started;
		const key = [
			stageEpoch,
			after.stage?.g3?.shown,
			after.stage?.g3?.shownEpoch,
			after.stage?.g3?.finals,
			after.stage?.g3?.published,
			after.stage?.lastPass?.at,
			previewEpoch,
			after.preview?.g3?.shown,
			after.preview?.g3?.shownEpoch,
			after.preview?.g3?.finals,
			after.preview?.g3?.published,
			after.preview?.lastPass?.at,
		].join('|');
		if (key !== lastKey) {
			lastKey = key;
			transitions.push({
				wallMs: Math.round(performance.now() - started),
				stageEpoch,
				stageShown: after.stage?.g3?.shown ?? null,
				stageShownEpoch: after.stage?.g3?.shownEpoch ?? null,
				stageFinals: after.stage?.g3?.finals ?? null,
				stagePublished: after.stage?.g3?.published ?? null,
				stageLastPassAt: after.stage?.lastPass?.at ?? null,
				previewEpoch,
				previewShown: after.preview?.g3?.shown ?? null,
				previewShownEpoch: after.preview?.g3?.shownEpoch ?? null,
				previewFinals: after.preview?.g3?.finals ?? null,
				previewPublished: after.preview?.g3?.published ?? null,
				previewLastPassAt: after.preview?.lastPass?.at ?? null,
				previewCaustic: after.preview?.caustic?.lastReason ?? after.preview?.caustic?.lastStatus ?? null,
			});
		}
		if (stageNow && previewNow) {
			settled = true;
			break;
		}
		await sleep(150);
	}
	loadResult = await loadPromise;
	const elapsedMs = Math.round(performance.now() - started);
	return {
		settled,
		timedOut: !settled,
		elapsedMs,
		epochChanged: { stage: stageChanged, preview: previewChanged },
		hideSeen: { stage: stageHide, preview: previewHide },
		staleOverlayShownSamples: staleShownSamples,
		wrongEpochPresentationDelta:
			((after.stage?.g3?.wrongEpochPresentations ?? 0) - wrongBefore.stage) +
			((after.preview?.g3?.wrongEpochPresentations ?? 0) - wrongBefore.preview),
		stageSettledAtMs: stageAt === null ? null : Math.round(stageAt),
		previewSettledAtMs: previewAt === null ? null : Math.round(previewAt),
		before,
		after,
		loadResult,
		info: w().g4Exhibition?.info() ?? null,
		transitions,
	};
}

export type BurstResult = {
	frames: number;
	endedAt: number;
	startedAt: number;
	intervals: { count: number; mean: number; median: number; p95: number; max: number; min: number };
	over16: number;
	over33: number;
	presented: { stage: number; preview: number };
	hostPresentation: {
		stage: { before: number; after: number };
		preview: { before: number; after: number };
	};
	viewsAtEnd: Record<string, unknown> | null;
};

/**
 * Scripted view-interaction burst: orbit the Stage evaluation pose around the
 * hero target for N animation frames, matching the Preview camera to the
 * Stage's rendered camera each frame, then return to the start pose.
 */
export async function burst(options: { frames: number; yaw?: number }): Promise<BurstResult> {
	const frames = Math.max(2, Math.floor(options.frames));
	const yaw = options.yaw ?? 0.22;
	const base = w().g4Exhibition!.info().pose;
	const [tx, ty, tz] = base.target;
	const dx = base.eye[0] - tx;
	const dy = base.eye[1] - ty;
	const dz = base.eye[2] - tz;
	const radius = Math.hypot(dx, dz);
	const startAngle = Math.atan2(dx, dz);
	const readHost = async (surface: 'stage' | 'preview') =>
		await canvasQual(surface)!.read();
	const stageHostBefore = await readHost('stage');
	const previewHostBefore = await readHost('preview');
	const presentBefore = {
		stage: (stageHostBefore.presentation as { presentedFrames: number }).presentedFrames,
		preview: (previewHostBefore.presentation as { presentedFrames: number }).presentedFrames,
	};
	const intervals: number[] = [];
	const startedAt = performance.now();
	let previous = startedAt;
	for (let i = 0; i < frames; i += 1) {
		const k = frames === 1 ? 0 : i / (frames - 1);
		const wave = Math.sin(k * Math.PI * 2);
		const angle = startAngle + wave * yaw;
		const eye: Vec3 = [
			tx + Math.sin(angle) * radius,
			base.eye[1] + wave * 0.05 + Math.sin(k * Math.PI) * 0.08,
			tz + Math.cos(angle) * radius,
		];
		w().g4Exhibition!.setPose({ eye, target: base.target, fov: base.fov });
		await nextFrame();
		syncPreviewToStage();
		const now = performance.now();
		intervals.push(now - previous);
		previous = now;
	}
	w().g4Exhibition!.setPose(base);
	await nextFrame();
	syncPreviewToStage();
	await nextFrame();
	syncPreviewToStage();
	const endedAt = performance.now();
	const stageHostAfter = await readHost('stage');
	const previewHostAfter = await readHost('preview');
	const presentAfter = {
		stage: (stageHostAfter.presentation as { presentedFrames: number }).presentedFrames,
		preview: (previewHostAfter.presentation as { presentedFrames: number }).presentedFrames,
	};
	const sorted = [...intervals].sort((a, b) => a - b);
	const mean = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
	const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
	return {
		frames,
		startedAt,
		endedAt,
		intervals: {
			count: intervals.length,
			mean: Number(mean.toFixed(3)),
			median: Number(at(0.5).toFixed(3)),
			p95: Number(at(0.95).toFixed(3)),
			max: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
			min: Number((sorted[0] ?? 0).toFixed(3)),
		},
		over16: intervals.filter((value) => value > 16.7).length,
		over33: intervals.filter((value) => value > 33.4).length,
		presented: {
			stage: presentAfter.stage - presentBefore.stage,
			preview: presentAfter.preview - presentBefore.preview,
		},
		hostPresentation: {
			stage: { before: presentBefore.stage, after: presentAfter.stage },
			preview: { before: presentBefore.preview, after: presentAfter.preview },
		},
		viewsAtEnd: syncPreviewToStage(),
	};
}

export type CausticToggleResult = {
	enabled: boolean;
	set: unknown;
	changed: boolean;
	before: { g3: G3State | null; caustic: Record<string, unknown> | null; lastPass: LastPass; settings: Record<string, unknown> };
	early: { g3: G3State | null; caustic: Record<string, unknown> | null; lastPass: LastPass; settings: Record<string, unknown> };
	final: { g3: G3State | null; caustic: Record<string, unknown> | null; lastPass: LastPass; settings: Record<string, unknown> };
	previewIsolation: {
		before: {
			g3Requested: number | null;
			g3Published: number | null;
			g3Shown: boolean | null;
			lastPassAt: number | null;
			causticStatus: unknown;
			causticReason: unknown;
		};
		after: {
			g3Requested: number | null;
			g3Published: number | null;
			g3Shown: boolean | null;
			lastPassAt: number | null;
			causticStatus: unknown;
			causticReason: unknown;
		};
		requestedDelta: number | null;
		publishedDelta: number | null;
		unchanged: boolean;
	};
	waitedMs: number;
	settled: boolean;
	snapshot: SlimState | null;
};

/**
 * Toggle the G4 qualification gate on the same mounted Stage scene. If the
 * caustic product is withheld, the gate changes without changing the G3 pass
 * inputs; the result reports that honestly instead of waiting for a pass that
 * production does not schedule.
 */
export async function toggleCausticAndObserve(
	enabled: boolean,
	timeoutMs: number,
): Promise<CausticToggleResult> {
	const qual = world('stage')!;
	const beforeWorld = readState();
	const beforeState = beforeWorld.stage;
	const requestedAt = performance.now();
	const set = qual.setCausticEnabled(enabled);
	const pick = (state: SlimState | null) => ({
		g3: state?.g3 ?? null,
		caustic: state?.caustic ?? null,
		lastPass: state?.lastPass ?? null,
		settings: {
			causticQualificationEnabled: state?.causticQualificationEnabled ?? null,
			capturePasses: state?.capturePasses ?? null,
		},
	});
	const pickPreview = (state: SlimState | null) => ({
		g3Requested: state?.g3?.requested ?? null,
		g3Published: state?.g3?.published ?? null,
		g3Shown: state?.g3?.shown ?? null,
		lastPassAt: state?.lastPass?.at ?? null,
		causticStatus: state?.caustic?.lastStatus ?? null,
		causticReason: state?.caustic?.lastReason ?? null,
	});
	const previewBefore = pickPreview(beforeWorld.preview);
	const before = pick(beforeState);
	let earlyState = readState().stage;
	let changed = false;
	const detectUntil = performance.now() + 8000;
	while (performance.now() < detectUntil) {
		await sleep(200);
		earlyState = readState().stage;
		const requested = (earlyState?.g3?.requested ?? 0) - (beforeState?.g3?.requested ?? 0);
		const published = (earlyState?.g3?.published ?? 0) - (beforeState?.g3?.published ?? 0);
		const passNew = (earlyState?.lastPass?.at ?? 0) >= requestedAt;
		if (requested > 0 || published > 0 || passNew) {
			changed = true;
			break;
		}
	}
	const early = pick(earlyState);
	let settled = false;
	let finalState = earlyState;
	if (changed) {
		// Only the Stage gate changed. Preview is not toggled and must stay settled
		// on its existing pass; waiting for both surfaces would deadlock once G4 publishes.
		const waited = await waitStageSettled({ timeoutMs, minPassAt: requestedAt });
		settled = waited.settled;
		finalState = waited.state;
	} else {
		// Nothing new was scheduled; let any in-flight status settle briefly.
		await sleep(600);
		finalState = readState().stage;
		settled = settledOf(finalState);
	}
	const previewAfter = pickPreview(readState().preview);
	const requestedDelta =
		previewAfter.g3Requested !== null && previewBefore.g3Requested !== null
			? previewAfter.g3Requested - previewBefore.g3Requested
			: null;
	const publishedDelta =
		previewAfter.g3Published !== null && previewBefore.g3Published !== null
			? previewAfter.g3Published - previewBefore.g3Published
			: null;
	const previewIsolation = {
		before: previewBefore,
		after: previewAfter,
		requestedDelta,
		publishedDelta,
		unchanged:
			requestedDelta === 0 &&
			publishedDelta === 0 &&
			previewAfter.g3Shown === previewBefore.g3Shown &&
			previewAfter.lastPassAt === previewBefore.lastPassAt &&
			previewAfter.causticStatus === previewBefore.causticStatus &&
			previewAfter.causticReason === previewBefore.causticReason,
	};
	const snapshot = world('stage')?.snapshot() ?? null;
	return {
		enabled,
		set,
		changed,
		before,
		early,
		final: pick(finalState),
		previewIsolation,
		waitedMs: Math.round(performance.now() - requestedAt),
		settled,
		snapshot: slimSnapshot(snapshot),
	};
}


/**
 * Deterministic 32-node uniform dispersive eye-suffix replay for mounted WS8
 * qualification (380–780 nm, common-node incident measure and linear suffix
 * response). Passed through the DEV-only `__biskiqCausticDispersiveReplay`
 * provider; production never sets it, so production scenes keep the labelled
 * replay-required boundary.
 */
export function buildWs8DispersiveReplay(
	quadratureId = 'ws8-mounted-quadrature',
	nodeCount = 32,
): Record<string, unknown> {
	const minNm = 380;
	const maxNm = 780;
	const width = (maxNm - minNm) / nodeCount;
	const nodes = Array.from({ length: nodeCount }, (_, index) => {
		const wavelengthNm = minNm + (index + 0.5) * width;
		const u = (wavelengthNm - minNm) / (maxNm - minNm);
		return {
			nodeKey: `eye-node-${String(index).padStart(4, '0')}`,
			wavelengthNm,
			integrationWeightNm: width,
			selectionProbability: 1 / nodeCount,
			measure: 1,
			response: 0.8 + 0.1 * u,
		};
	});
	const quadrature = {
		kind: 'dispersive-eye-suffix-quadrature',
		quadratureId,
		replayManifestKey: `replay-${quadratureId}`,
		domain: { minNm, maxNm },
		nodes: nodes.map(({ nodeKey, wavelengthNm, integrationWeightNm, selectionProbability }) => ({
			nodeKey,
			wavelengthNm,
			integrationWeightNm,
			selectionProbability,
		})),
	};
	const domain = { minNm, maxNm };
	return {
		quadrature,
		incoming: {
			kind: 'common-node-spectral-field',
			domain,
			nodes: nodes.map(({ nodeKey, wavelengthNm, measure }) => ({
				nodeKey,
				wavelengthNm,
				measure,
			})),
		},
		suffix: {
			kind: 'common-node-suffix-response',
			domain,
			nodes: nodes.map(({ nodeKey, wavelengthNm, response }) => ({
				nodeKey,
				wavelengthNm,
				response,
			})),
		},
	};
}

/** DEV qualification control: install or clear the explicit dispersive replay payload. */
export function setDispersiveReplay(replay: Record<string, unknown> | null): Record<string, unknown> {
	if (replay === null) delete w().__biskiqCausticDispersiveReplay;
	else w().__biskiqCausticDispersiveReplay = replay;
	return {
		armed: replay !== null,
		quadratureId: (replay?.quadrature as { quadratureId?: string } | undefined)?.quadratureId ?? null,
		replayManifestKey:
			(replay?.quadrature as { replayManifestKey?: string } | undefined)?.replayManifestKey ?? null,
		nodeCount: Array.isArray((replay?.quadrature as { nodes?: unknown[] } | undefined)?.nodes)
			? ((replay?.quadrature as { nodes?: unknown[] }).nodes ?? []).length
			: null,
	};
}

/** DEV qualification control: arm the deterministic WS8 explicit replay payload. */
export function armWs8DispersiveReplay(): Record<string, unknown> {
	return setDispersiveReplay(buildWs8DispersiveReplay());
}

/** DEV qualification control: clear the explicit replay payload. */
export function clearWs8DispersiveReplay(): Record<string, unknown> {
	return setDispersiveReplay(null);
}

const matchedStage: Record<'off' | 'on' | 'traced', MatchedSide | null> = {
	off: null,
	on: null,
	traced: null,
};

/** Keep the Stage's settled pass, and with caustics on also its displayed linear picture. */
export async function keepMatchedStage(side: 'off' | 'on' | 'traced'): Promise<boolean> {
	const read = world('stage')?.g3Readback([], [], true) as { planes?: PassPlanes } | null | undefined;
	const pass = read?.planes ?? null;
	const g3 = readState().stage?.g3 as { denoiser?: { skipped: string | null } } | null | undefined;
	const skipped = g3?.denoiser ? g3.denoiser.skipped : 'no-denoiser';
	matchedStage[side] = { pass, displayed: null, skipped };
	if (side === 'off') return pass !== null;
	const picture = (await w().__biskiqCanvasCapture?.('stage', { mode: 'linear', rgba: true })) as
		| { ok?: boolean; width: number; height: number; rgba?: Float32Array }
		| null
		| undefined;
	const displayed = picture?.ok && picture.rgba
		? { width: picture.width, height: picture.height, rgba: picture.rgba }
		: null;
	matchedStage[side] = { pass, displayed, skipped };
	return pass !== null && displayed !== null;
}

/** Compare the kept passes and let them go. */
export function compareMatchedStage(): MatchedComposition {
	const kept = { ...matchedStage };
	Object.assign(matchedStage, { off: null, on: null, traced: null });
	return matchComposition(kept);
}
