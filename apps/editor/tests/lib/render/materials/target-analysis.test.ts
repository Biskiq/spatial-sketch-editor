/**
 * T2 P1 — host model qualification is terminal and exact.
 *
 * One-UV, malformed, unsupported and failed model facts must answer for the
 * approved derivative the Scene names, never for a revision that merely looks
 * similar.
 */
import { describe, expect, it } from 'vitest';
import type { DrawGeometry } from '@portfolio/project-model/materials';
import { createSceneTargetAnalysis } from '$lib/render/materials/target-analysis';

const DIGEST = `sha256-${'e'.repeat(64)}`;

function factsFor(
	geometry: DrawGeometry,
	status: 'qualified' | 'unsupported' | 'failed' = 'qualified',
	reason?: string
) {
	const analysis = createSceneTargetAnalysis({
		read: () => ({
			scene: {
				entities: [{ id: 'model-1', kind: 'model', assetId: 'asset-1' }]
			} as never,
			sceneRevision: 'scene-r1',
			layoutRevision: 'layout-r1',
			geometry: {} as never,
			modelDigest: () => DIGEST
		}),
		models: () => ({
			digest: DIGEST,
			status,
			...(reason === undefined ? {} : { reason }),
			draws: status === 'qualified' ? [{ drawKey: 'mesh-0', geometry }] : []
		})
	});
	return analysis([
		{
			subject: 'entity:model-1',
			domain: 'scene',
			entityId: 'model-1',
			expectedGeometryRevision: 'scene-r1'
		}
	]);
}

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const UV0 = [0, 0, 1, 0, 0, 1];
const UV1 = [0, 0, 1, 0, 0, 1];

describe('model target qualification', () => {
	it('reports a two-UV draw as both native sets', () => {
		const facts = factsFor({ positions: POSITIONS, indices: null, uvs: [UV0, UV1] });
		expect(facts?.[0]?.draws[0]).toMatchObject({ drawKey: 'mesh-0', uvSets: [0, 1] });
	});

	it('reports a one-UV draw as UV0 only, not as pending', () => {
		const facts = factsFor({ positions: POSITIONS, indices: null, uvs: [UV0, null] });
		expect(facts?.[0]?.draws[0]).toMatchObject({ drawKey: 'mesh-0', uvSets: [0] });
		expect(facts?.[0]?.analysis).toBeUndefined();
	});

	it('keeps malformed draw facts invalid rather than empty', () => {
		const facts = factsFor({ positions: [0, 0, 0], indices: null, uvs: [null, null] });
		expect(facts?.[0]?.draws[0]).toMatchObject({
			drawKey: 'mesh-0',
			invalidGeometry: true,
			uvSets: []
		});
	});

	it('carries a terminal unsupported analysis with its fixed reason', () => {
		const facts = factsFor(
			{ positions: [], indices: null, uvs: [null, null] },
			'unsupported',
			'The approved model has no drawable meshes this Finish can use.'
		);
		expect(facts?.[0]).toMatchObject({
			subject: 'entity:model-1',
			analysis: 'unsupported',
			analysisReason: 'The approved model has no drawable meshes this Finish can use.',
			draws: []
		});
	});

	it('carries a terminal failed read without a raw parser message', () => {
		const facts = factsFor(
			{ positions: [], indices: null, uvs: [null, null] },
			'failed',
			'The approved model bytes could not be read for qualification.'
		);
		expect(facts?.[0]).toMatchObject({
			analysis: 'failed',
			analysisReason: 'The approved model bytes could not be read for qualification.',
			draws: []
		});
	});

	it('refuses a Layout surface when the approved derivative belongs to another digest', () => {
		const analysis = createSceneTargetAnalysis({
			read: () => ({
				scene: { entities: [{ id: 'model-1', kind: 'model', assetId: 'asset-1' }] } as never,
				sceneRevision: 'scene-r1',
				layoutRevision: 'layout-r1',
				geometry: {} as never,
				modelDigest: () => DIGEST
			}),
			models: () => ({
				digest: `sha256-${'f'.repeat(64)}`,
				draws: []
			})
		});
		expect(
			analysis([
				{
					subject: 'entity:model-1',
					domain: 'scene',
					entityId: 'model-1',
					expectedGeometryRevision: 'scene-r1'
				}
			])
		).toBeNull();
	});

	it('refuses a Scene model at a stale geometry revision', () => {
		const analysis = createSceneTargetAnalysis({
			read: () => ({
				scene: { entities: [{ id: 'model-1', kind: 'model', assetId: 'asset-1' }] } as never,
				sceneRevision: 'scene-r2',
				layoutRevision: 'layout-r1',
				geometry: {} as never,
				modelDigest: () => DIGEST
			}),
			models: () => ({ digest: DIGEST, draws: [] })
		});
		expect(
			analysis([
				{
					subject: 'entity:model-1',
					domain: 'scene',
					entityId: 'model-1',
					expectedGeometryRevision: 'scene-r1'
				}
			])
		).toBeNull();
	});
});