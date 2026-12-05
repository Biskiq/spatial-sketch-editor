import { eyeOfInspectionPose, fovYDegreesOf } from '@portfolio/camera-core/viewport';
import { wallUnfoldShouldReturn, wallUnfoldViewCentreStation } from '$lib/layout/wall-unfold';
import { buildRoomUnrollStrip, isRoomUnrollStrip } from '$lib/layout/room-unroll';
import { wallUnfold } from '../../layout/wall-unfold-store.svelte';
import { roomUnroll } from '../../layout/room-unroll-store.svelte';
import { wallBaseY } from '../subject-base';
import { stageLayout, stageUnitRevision } from '../unit-stage-source';
import { contribution } from '../../workspace/region-ownership';
import type { StageReadSnapshot } from '../accepted-read';
import type { StageSelectionEntry } from '../semantic-selection';
import {
	createStageUnfoldGestures,
	selectedCurvedWallOf,
} from '../route/stage-unfold-gestures.svelte';

export function createUnfoldHost(input: {
	readonly gestures: Omit<Parameters<typeof createStageUnfoldGestures>[0], 'selectedCurvedWall'>;
	readonly snapshot: () => StageReadSnapshot | null;
	readonly selection: () => StageSelectionEntry | null;
}) {
	const selectedCurvedWall = $derived.by(() => {
		const snapshot = input.snapshot();
		return snapshot === null
			? null
			: selectedCurvedWallOf(
					input.selection(),
					snapshot.domain,
					input.gestures.evaluation()?.pose.target ?? null,
					wallUnfoldViewCentreStation,
				);
	});

	const gestures = createStageUnfoldGestures({
		...input.gestures,
		selectedCurvedWall: () => selectedCurvedWall,
	});

	function attachAnchor(): void {
		$effect(() => {
			const candidate = selectedCurvedWall;
			if (candidate !== null) wallUnfold.ensureAnchor(candidate.wall, candidate.defaultStation);
		});
	}

	function attachCameraPort(): void {
		$effect(() => {
			wallUnfold.setCameraExecutor((request) => {
				const stage = input.gestures.facade();
				const current = stage?.evaluation() ?? null;
				if (stage === null || current === null) return false;
				const ticket = stage.inspectionTicket();
				if (ticket === null) return false;
				const camera = stage.camera.state();
				if (
					!wallUnfoldShouldReturn({
						entryAdjusted: request.entryAdjusted,
						settled: request.settled,
						current: { pose: camera.pose, reading: camera.reading },
					})
				)
					return false;
				return (
					stage.requestViewingIntent(
						{
							kind: 'set-view',
							eye: eyeOfInspectionPose(request.pose),
							target: request.pose.target,
							fovYDegrees: fovYDegreesOf(request.pose),
							transition: true,
						},
						ticket,
						performance.now() / 1000,
					).kind === 'accepted'
				);
			});
			return () => wallUnfold.setCameraExecutor(null);
		});
	}

	/**
	 * The Room strip's one camera port: entry asks for a bounded `fit`, Put back
	 * restores the captured standpoint. Both intents already exist, and the return
	 * rule is the Wall's own, so this reading adds no camera behaviour.
	 */
	function attachRoomCameraPort(): void {
		$effect(() => {
			roomUnroll.setCameraPort({
				standpoint: () => input.gestures.facade()?.camera.state() ?? null,
				fit: (bounds) => {
					const stage = input.gestures.facade();
					const ticket = stage?.inspectionTicket() ?? null;
					if (stage === null || ticket === null) return null;
					const result = stage.requestViewingIntent(
						{ kind: 'fit', bounds, rect: input.gestures.measure() },
						ticket,
						performance.now() / 1000,
					);
					return result.kind === 'accepted'
						? { pose: result.state.pose, reading: result.state.reading }
						: null;
				},
				returnTo: (entry) => {
					const stage = input.gestures.facade();
					const ticket = stage?.inspectionTicket() ?? null;
					if (stage === null || ticket === null) return false;
					return (
						stage.requestViewingIntent(
							{
								kind: 'set-view',
								eye: eyeOfInspectionPose(entry.pose),
								target: entry.pose.target,
								fovYDegrees: fovYDegreesOf(entry.pose),
								transition: true,
							},
							ticket,
							performance.now() / 1000,
						).kind === 'accepted'
					);
				},
			});
			return () => roomUnroll.setCameraPort(null);
		});
	}

	/**
	 * Rebuild the live strip from the accepted revision, once per layout change.
	 * A Room that disappears ends the reading; a boundary that no longer composes
	 * keeps the last good strip rather than guessing a new one.
	 */
	function attachRoomSync(): void {
		let syncedRoom: string | null = null;
		let syncedRevision: string | null = null;
		// One reading owns the wall bodies. A Wall sheet opened over a Room strip
		// takes the surface; the strip drops without a second camera intent.
		$effect(() => {
			if (wallUnfold.state !== null && roomUnroll.state !== null) roomUnroll.clear();
		});
		$effect(() => {
			const state = roomUnroll.state;
			if (state === null) {
				syncedRoom = null;
				syncedRevision = null;
				return;
			}
			const snapshot = input.snapshot();
			if (snapshot === null) return;
			if (!snapshot.domain.geometry.rooms.some((room) => room.roomId === state.roomId)) {
				roomUnroll.exit();
				return;
			}
			const revision = stageUnitRevision(snapshot, 'layout');
			if (syncedRoom === state.roomId && syncedRevision === revision) return;
			let document: ReturnType<typeof stageLayout>;
			try {
				document = stageLayout(snapshot);
			} catch {
				return;
			}
			const built = buildRoomUnrollStrip({
				layout: document,
				geometry: snapshot.domain.geometry,
				roomId: state.roomId,
				startWallId: state.strip.startWallId,
				baseYOf: (wallId) => wallBaseY(snapshot.domain, wallId),
			});
			syncedRoom = state.roomId;
			syncedRevision = revision;
			if (isRoomUnrollStrip(built)) roomUnroll.sync(built);
		});
	}

	const canvas = contribution<'layout-readings', 'canvas'>()({
		get unfoldPinHovered() {
			return gestures.pinHovered;
		},
		get unfoldPinActive() {
			return gestures.sheetPinActive;
		},
		get unfoldAnchorPin() {
			return gestures.idlePin?.point ?? null;
		},
	});

	attachCameraPort();
	attachRoomCameraPort();
	return {
		canvas,
		gestures,
		attachAnchor,
		attachCameraPort,
		attachRoomCameraPort,
		attachRoomSync,
		active: () => wallUnfold.state !== null || roomUnroll.state !== null,
		roomUnrollActive: () => roomUnroll.state !== null,
		putBackRoom: () => roomUnroll.exit(),
		clearRoomUnroll: () => roomUnroll.clear(),
		dispose: gestures.dispose,
	};
}
