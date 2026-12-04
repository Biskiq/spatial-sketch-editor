import {
	advanceViewport,
	boundsInView,
	type ViewingIntent,
	type ViewportRect,
} from '@portfolio/camera-core/viewport';
import type { FeatureLifecycle } from '../../workspace/protocol';
import { scaleDetentIntent, type StageDraftingPatch } from '../stage-drafting';
import type { StageFacade, StageIntentResult } from '../stage-facade';
import { readingIntentClockSeconds } from '../stage-input';
import type { StageSession } from '../stage-session';
import { readStageContentBounds, readStageLevelBounds } from './stage-content-bounds.svelte';
import type { StageInputArbiter } from './stage-input.svelte';
import type { StageShellState } from './stage-shell-state.svelte';

export function createStageViewing(input: {
	readonly facade: () => StageFacade | null;
	readonly rect: () => ViewportRect | null;
	readonly stageInput: () => StageInputArbiter;
	readonly shell: Pick<
		StageShellState,
		'reducedMotion' | 'nowSeconds' | 'patchDrafting' | 'setNotice'
	>;
	readonly session: Pick<StageSession, 'gesture'>;
	readonly lifecycle: () => Pick<FeatureLifecycle, 'readingChange'>;
	readonly refresh: () => void;
}) {
	function submit(intent: ViewingIntent, clockSeconds: number): StageIntentResult | null {
		const stage = input.facade();
		if (stage === null) return null;
		if (input.stageInput().drag?.mode === 'adapter' && intent.kind !== 'set-reading') return null;
		const first = stage.requestViewingIntent(intent, stage.inspectionTicket(), clockSeconds);
		if (first.kind !== 'superseded') return first;
		stage.acquireInspection('exclusive');
		return stage.requestViewingIntent(intent, stage.inspectionTicket(), clockSeconds);
	}

	function setReading(reading: '3d' | 'plan'): void {
		input.lifecycle().readingChange(reading);
	}

	function submitReading(reading: '3d' | 'plan'): void {
		submit(
			{ kind: 'set-reading', reading },
			readingIntentClockSeconds(input.shell.reducedMotion, input.shell.nowSeconds()),
		);
	}

	function endPressForReading(): void {
		const stageInput = input.stageInput();
		const session = input.session;
		const facade = input.facade();
		const rect = input.rect();
		if (stageInput.drag !== null && session.gesture() === null) {
			if (stageInput.drag.mode === 'adapter' && facade !== null) {
				const css: [number, number] = [
					stageInput.drag.x - (rect?.left ?? 0),
					stageInput.drag.y - (rect?.top ?? 0),
				];
				input.refresh();
				const id = facade.evaluationId();
				if (id !== null) facade.pointerIntent({ phase: 'move', css, evaluationId: id });
			}
			stageInput.interrupt('reading-change');
		}
	}

	function patchDrafting(patch: StageDraftingPatch): void {
		input.shell.patchDrafting(patch);
	}

	function requestScaleDetent(ratio: number): void {
		const stage = input.facade();
		const viewport = input.rect();
		if (stage === null || viewport === null || viewport.height <= 0) return;
		const settledHeight = stage.camera.state().pose.targetPlaneHeightMeters;
		const intent = scaleDetentIntent(ratio, settledHeight / viewport.height);
		if (intent !== null) submit(intent, input.shell.nowSeconds());
	}

	function fit(bounds = stageContentBounds()): void {
		const stage = input.facade();
		const rect = input.rect();
		if (stage === null || rect === null) return;
		if (bounds === null) return;
		submit(
			{ kind: 'fit', bounds: { min: bounds.min, max: bounds.max }, rect },
			input.shell.nowSeconds(),
		);
	}

	function stageContentBounds() {
		const stage = input.facade();
		return stage === null ? null : readStageContentBounds(stage);
	}

	function zoomIn(): void {
		zoom(1 / 1.25);
	}

	function zoomOut(): void {
		zoom(1.25);
	}

	function bringIntoView(target: readonly [number, number, number]): void {
		submit(
			{ kind: 'bring-into-view', target: [target[0], target[1], target[2]] },
			input.shell.nowSeconds(),
		);
	}

	/**
	 * A Level or surface navigation, with the §6.5 camera rule.
	 *
	 * The horizon moves first, so the Plan cut and the chip already name the
	 * destination. A Level navigation lifts the camera by the world difference:
	 * in 3D as an in-place transition, in Plan instantly (Plan reads one level at
	 * a time and has no travel to show). A surface navigation preserves the
	 * camera entirely. In both cases the destination's own bounds decide whether
	 * a Fit is needed; no bounds means the horizon move alone is the whole move.
	 * Scrubbing never comes here.
	 */
	function navigateHorizon(
		target: {
			readonly levelId: string;
			readonly heightMeters: number;
			readonly bounds?: {
				readonly min: [number, number, number];
				readonly max: [number, number, number];
			};
		},
		kind: 'level' | 'surface',
	): void {
		const stage = input.facade();
		if (stage === null) return;
		if (input.session.gesture() !== null) return;
		const sheet = stage.heightSheet();
		const destination = sheet.levels().find((level) => level.id === target.levelId);
		if (destination === undefined) return;
		const fromWorld = sheet.worldHeightMeters();
		const toWorld = destination.elevationMeters + target.heightMeters;
		sheet.setHorizon({ levelId: destination.id, heightMeters: target.heightMeters }, 'tick');
		const delta = toWorld - fromWorld;
		const rect = input.rect();
		if (rect === null) return;
		const current = stage.camera.state();
		const now = input.shell.nowSeconds();
		const submitted =
			kind === 'level'
				? submit(
						input.shell.reducedMotion || current.reading === 'plan'
							? { kind: 'lift', deltaMeters: delta }
							: { kind: 'lift', deltaMeters: delta, transition: true },
						now,
					)
				: null;
		if (kind === 'level') {
			input.shell.setNotice(
				`Level: ${destination.name}, ${destination.elevationMeters.toFixed(2)} m`,
			);
		}
		if (kind === 'level' && (submitted === null || submitted.kind !== 'accepted')) return;
		const shown = advanceViewport(
			kind === 'level' && submitted?.kind === 'accepted' ? submitted.state : current,
			now +
				(kind === 'level' && submitted?.kind === 'accepted'
					? (submitted.state.transition?.durationSeconds ?? 0)
					: 0),
		);
		const bounds = target.bounds ?? readStageLevelBounds(stage, destination.id);
		if (bounds === null) return;
		const destinationPose =
			kind === 'level' && shown.transition !== null ? shown.transition.toPose : shown.pose;
		const destinationReading =
			kind === 'level' && shown.transition !== null ? shown.transition.to : shown.reading;
		const framed = boundsInView({
			bounds: { min: bounds.min, max: bounds.max },
			pose: destinationPose,
			rect,
			reading: destinationReading,
			sceneRadiusMeters: shown.sceneRadiusMeters,
			displayGroundYMeters: shown.displayGroundYMeters,
		});
		if (framed.kind === 'out-of-view') fit(bounds);
	}

	function navigateToLevel(levelId: string): void {
		const stage = input.facade();
		const level = stage
			?.heightSheet()
			.levels()
			.find((candidate) => candidate.id === levelId);
		if (level === undefined) return;
		navigateHorizon({ levelId, heightMeters: 0 }, 'level');
	}

	function navigateToSurface(target: {
		readonly levelId: string;
		readonly heightMeters: number;
		readonly bounds?: {
			readonly min: [number, number, number];
			readonly max: [number, number, number];
		};
	}): void {
		navigateHorizon(target, 'surface');
	}

	function zoom(scale: number): void {
		submit({ kind: 'zoom', scale }, input.shell.nowSeconds());
	}

	function pan(dx: number, dy: number): void {
		const rect = input.rect();
		if (rect === null) return;
		submit({ kind: 'pan', deltaCss: [dx, dy], rect }, input.shell.nowSeconds());
	}

	function orbit(dAzimuth: number, dElevation: number): void {
		submit(
			{ kind: 'orbit', deltaAzimuthRadians: dAzimuth, deltaElevationRadians: dElevation },
			input.shell.nowSeconds(),
		);
	}

	// The Level port the Card and Level menu share: one camera lift, and the
	// surface move Work here uses to change the sheet without lifting the camera.
	const levelPort = {
		navigate: navigateToLevel,
		navigateSurface: (levelId: string) => navigateToSurface({ levelId, heightMeters: 0 }),
	};

	return {
		submit,
		setReading,
		submitReading,
		endPressForReading,
		patchDrafting,
		requestScaleDetent,
		navigateToLevel,
		navigateToSurface,
		levelPort,
		navigateHorizon,
		fit,
		zoomIn,
		zoomOut,
		bringIntoView,
		zoom,
		pan,
		orbit,
	};
}
