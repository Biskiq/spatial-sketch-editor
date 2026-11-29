/**
 * #453 — the drawer and Cards name Finish users by their Index label and part,
 * and the Material editor's *This World* sample is anchored where the Finish
 * is seen.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { finishTargetPlace } from '$lib/authoring/look/finish-target-labels';
import { finishWorldAnchor, stageWorldFrame } from '$lib/authoring/look/appearance/world-sample';

const layout = {
	walls: [
		{ id: 'w-a', height: 2.8 },
		{ id: 'w-b', name: 'Garden wall', height: 2.4 },
		{ id: 'w-free', height: 1.2 }
	],
	rooms: [
		{
			id: 'r-1',
			name: 'Studio',
			boundary: [
				{ wallId: 'w-a', direction: 'forward' },
				{ wallId: 'w-b', direction: 'forward' }
			]
		}
	]
};

const envelope = {
	units: {
		layout: { data: layout },
		scene: { data: { entities: [{ id: 'box-1', name: 'Plinth' }] } }
	}
} as unknown as ProjectEnvelope;

const surface = (...parts: string[]) => `surface:${JSON.stringify(parts)}`;

describe('finishTargetPlace', () => {
	it('names Wall sides, Room parts and objects, never the serialized key', () => {
		expect(finishTargetPlace(envelope, surface('wall-side', 'w-a', 'left'))).toBe('Wall 1 · Inside');
		expect(finishTargetPlace(envelope, surface('wall-side', 'w-b', 'right'))).toBe('Garden wall · Outside');
		expect(finishTargetPlace(envelope, surface('wall-side', 'w-free', 'right'))).toBe('Wall 3 · Right side');
		expect(finishTargetPlace(envelope, surface('room-floor', 'r-1'))).toBe('Studio · Floor');
		expect(finishTargetPlace(envelope, surface('room-lid', 'r-1'))).toBe('Studio · Ceiling');
		expect(finishTargetPlace(envelope, 'entity:box-1')).toBe('Plinth');
		expect(finishTargetPlace(envelope, 'entity:gone')).toBe('Object');
		expect(finishTargetPlace(envelope, 'surface:not-json')).toBe('Surface');
	});
});

describe('finishWorldAnchor', () => {
	const worldPoint = () => [1, 0.2, -3] as const;

	it('lifts a Wall side to half its height and a ceiling to the tallest bounding Wall', () => {
		const wallSide = { kind: 'surface', surface: { kind: 'wall-side', wallId: 'w-a', side: 'left' } } as never;
		const lifted = finishWorldAnchor({ target: wallSide, layout: layout as never, worldPoint })!;
		expect(lifted[1]).toBeCloseTo(1.6, 12);
		expect([lifted[0], lifted[2]]).toEqual([1, -3]);
		const lid = { kind: 'surface', surface: { kind: 'room-lid', roomId: 'r-1' } } as never;
		expect(finishWorldAnchor({ target: lid, layout: layout as never, worldPoint })).toEqual([1, 3, -3]);
		const subject = { kind: 'subject', sourceId: 'box-1' } as const;
		expect(finishWorldAnchor({ target: subject, layout: layout as never, worldPoint })).toEqual([1, 0.2, -3]);
		expect(finishWorldAnchor({ target: subject, layout: layout as never, worldPoint: () => null })).toBeNull();
	});

	it('frames shadows over the Stage workspace from the datum, as the canvas does', () => {
		const frame = stageWorldFrame({ snapshotBounds: null, paperContentBounds: null, datumMeters: 0.5 });
		expect(frame.groundY).toBe(0.5);
		expect(frame.flatGround).toBe(true);
		expect(frame.shadowBounds.min[1]).toBe(0.5);
		expect(frame.shadowBounds.max[1]).toBe(0.5);
	});
});
