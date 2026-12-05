import { eyeOfInspectionPose, fovYDegreesOf } from '@portfolio/camera-core/viewport';
import { wallUnfoldShouldReturn, wallUnfoldViewCentreStation } from '$lib/layout/wall-unfold';
import { buildRoomUnrollStrip } from '$lib/layout/room-unroll';
import { wallUnfold } from '../../layout/wall-unfold-store.svelte';
import { roomUnroll, roomUnrollRebuild } from '../../layout/room-unroll-store.svelte';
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
	 * Rebuild the live strip from the accepted revision, once per layout change.
	 * A Room that disappears, or a boundary or starting Wall that no longer
	 * composes, ends the reading: the last strip never stays pickable after an
	 * accepted edit has invalidated it. A valid edit keeps the session and its
	 * entry; only the strip is rebuilt.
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
			const roomIds = new Set(snapshot.domain.geometry.rooms.map((room) => room.roomId));
			const invalidation = roomUnroll.invalidation({ roomIds });
			const revision = stageUnitRevision(snapshot, 'layout');
			// A valid revision the strip already matches needs no rebuild; an
			// invalidation is never skipped by revision gating.
			if (
				invalidation.kind === 'valid' &&
				syncedRoom === state.roomId &&
				syncedRevision === revision
			)
				return;
			const rebuilt = roomUnrollRebuild({
				state,
				invalidation,
				read: () => {
					const document = stageLayout(snapshot);
					return buildRoomUnrollStrip({
						layout: document,
						geometry: snapshot.domain.geometry,
						roomId: state.roomId,
						startWallId: state.strip.startWallId,
						baseYOf: (wallId) => wallBaseY(snapshot.domain, wallId),
					});
				},
			});
			syncedRoom = state.roomId;
			syncedRevision = revision;
			if (rebuilt.kind === 'sync') roomUnroll.sync(rebuilt.strip);
			else if (rebuilt.kind === 'end') roomUnroll.exit();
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
	return {
		canvas,
		gestures,
		attachAnchor,
		attachCameraPort,
		attachRoomSync,
		active: () => wallUnfold.state !== null || roomUnroll.state !== null,
		roomUnrollActive: () => roomUnroll.state !== null,
		putBackRoom: () => roomUnroll.exit(),
		clearRoomUnroll: () => roomUnroll.clear(),
		dispose: gestures.dispose,
	};
}
