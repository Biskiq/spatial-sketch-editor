import { describe, expect, it } from 'vitest';
import { CALIBRATED_RESPONSE } from '$lib/render/presentation/reproduction';
import {
	worldLightSampleFor,
	worldLightSampleKey,
	type WorldLightSample,
} from '$lib/render/materials/inspection-world';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import { finishWorldAnchor } from '$lib/authoring/look/appearance/world-sample';

function sample(overrides: Partial<WorldLightSample> = {}): WorldLightSample {
	return {
		acceptedRevision: 'revision-1',
		anchorWorld: [0, 0, 0],
		sky: null,
		frame: {} as never,
		lights: [],
		treatment: undefined,
		display: CALIBRATED_RESPONSE,
		...overrides,
	};
}

describe('the World light sample key', () => {
	it('separates two placed uses that share a point and an accepted revision', () => {
		const left = sample({ targetKey: 'entity:a' });
		const right = sample({ targetKey: 'entity:b' });
		expect(worldLightSampleKey(left)).not.toBe(worldLightSampleKey(right));
		expect(worldLightSampleKey(left)).toBe(worldLightSampleKey(sample({ targetKey: 'entity:a' })));
	});

	it('separates the same World reading under two display responses', () => {
		const spatial = (exposureEV: number) => sample({ display: { kind: 'spatial-v1', exposureEV } });
		expect(worldLightSampleKey(spatial(0))).not.toBe(worldLightSampleKey(sample()));
		expect(worldLightSampleKey(spatial(0))).not.toBe(worldLightSampleKey(spatial(1)));
		expect(worldLightSampleKey(spatial(1))).toBe(worldLightSampleKey(spatial(1)));
	});

	it('keeps the existing key when a sample carries no target', () => {
		const legacy = sample();
		expect(worldLightSampleKey(legacy)).toBe(worldLightSampleKey(sample()));
		expect(worldLightSampleKey(legacy)).not.toBe(worldLightSampleKey(sample({ targetKey: 'entity:a' })));
	});

	it('resolves a Finish user through the Stage subject id forms', () => {
		const asked: string[] = [];
		const anchor = finishWorldAnchor({
			target: { kind: 'entity', entityId: 'a' },
			layout: { walls: [], rooms: [] } as never,
			worldPoint: (id) => {
				asked.push(id);
				return id === 'scene:entity:a' ? [1, 2, 3] : null;
			},
		});
		expect(anchor).toEqual([1, 2, 3]);
		expect(asked).toEqual(['a', 'scene:entity:a']);
	});

	it('carries the target into the sample it builds', () => {
		const built = worldLightSampleFor({
			scene: {} as RuntimeScene,
			acceptedRevision: 'revision-1',
			sky: null,
			frame: {} as never,
			anchorWorld: [1, 2, 3],
			targetKey: 'entity:a',
		});
		expect(built.targetKey).toBe('entity:a');
		expect(built.anchorWorld).toEqual([1, 2, 3]);
	});
});
