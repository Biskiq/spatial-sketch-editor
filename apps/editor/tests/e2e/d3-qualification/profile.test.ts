import { describe, expect, it } from 'vitest';
import {
	apertureKey,
	buildPortalTable,
	emptyTable,
	newPortalStats,
	PortalGuide,
	portalCrossing,
	portalTop,
} from '$lib/render/diffuse/portal';
import { stream, streamForKey } from '$lib/render/diffuse/random';
import { committedPortalEpoch } from '$lib/render/diffuse/portal-phase';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { gableRecord } from './fixtures';

const GABLE = gableRecord('profile/gable', 2, 1, 1, 1.2);
const ORIGIN: Vec3 = [2, 1.5, 3];
const NORMAL: Vec3 = [0, 0, -1];

function areaOf(guide: PortalGuide) {
	return guide.table.portals.reduce((sum, entry) => sum + entry.area, 0);
}

describe('D3 exact opening profile support', () => {
	it('uses the physical gable area, not its bounding rectangle', () => {
		const table = emptyTable([GABLE], 4);
		expect(table.portals).toHaveLength(1);
		// Lower rectangle 1 × 0.6 plus the upper triangle ½ × 1 × 0.6.
		expect(areaOf(new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats()))).toBeCloseTo(
			0.9,
			9,
		);
	});

	it('samples only inside the profile and every sampled crossing is real', () => {
		const table = emptyTable([GABLE], 4);
		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const sample = stream(11, 'gable-profile');
		let portal = 0;
		let outside = 0;
		for (let k = 0; k < 20_000; k++) {
			const proposal = guide.propose(ORIGIN, NORMAL, sample, k);
			if (proposal.portal < 0) continue;
			portal++;
			const hit = portalCrossing(GABLE, ORIGIN, proposal.direction);
			if (!hit) outside++;
			else {
				expect(hit.v).toBeLessThanOrEqual(portalTop(GABLE, hit.u) + 1e-6);
				expect(hit.v).toBeGreaterThanOrEqual(-GABLE.height / 2 - 1e-6);
			}
		}
		expect(portal).toBeGreaterThan(5_000);
		expect(outside).toBe(0);
	});

	it('keeps the mixture normalized and excludes the removed corners', () => {
		const table = emptyTable([GABLE], 4);
		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		// Direction to the removed upper-left corner: outside the gable profile.
		const target: Vec3 = [1.55, 2.0, 0];
		const raw: Vec3 = [target[0] - ORIGIN[0], target[1] - ORIGIN[1], target[2] - ORIGIN[2]];
		const length = Math.hypot(...raw);
		const direction: Vec3 = [raw[0] / length, raw[1] / length, raw[2] / length];
		expect(portalCrossing(GABLE, ORIGIN, direction)).toBeNull();
		const cosine = direction[0] * NORMAL[0] + direction[1] * NORMAL[1] + direction[2] * NORMAL[2];
		const expected = 0.25 * (cosine / Math.PI);
		expect(guide.density(ORIGIN, NORMAL, direction)).toBeCloseTo(expected, 12);
		// The full mixture still normalizes to one over the sphere.
		const rows = 512;
		const columns = 1024;
		const dTheta = Math.PI / rows;
		const dPhi = (2 * Math.PI) / columns;
		let integral = 0;
		for (let j = 0; j < rows; j++) {
			const theta = (j + 0.5) * dTheta;
			const sin = Math.sin(theta);
			for (let i = 0; i < columns; i++) {
				const phi = (i + 0.5) * dPhi;
				integral +=
					guide.density(ORIGIN, NORMAL, [
						sin * Math.cos(phi),
						Math.cos(theta),
						sin * Math.sin(phi),
					]) *
					sin *
					dTheta *
					dPhi;
			}
		}
		expect(integral).toBeGreaterThan(0.97);
		expect(integral).toBeLessThan(1.03);
	});

	it('enforces the cosine floor after normalizing the guided shares', () => {
		const guide = new PortalGuide(
			emptyTable([GABLE], 4),
			{ portal: 1, sky: 1 },
			null,
			newPortalStats(),
		);
		expect(guide.stats.portalShare).toBeCloseTo(0.75, 12);
		expect(guide.stats.skyShare).toBe(0);
		expect(guide.stats.cosineShare).toBeCloseTo(0.25, 12);
	});

	it('changes the proposal identity with shares, sky source, and measured direction content', () => {
		const table = emptyTable([GABLE], 4);
		const a = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky-a');
		const b = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats(), 'sky-a');
		const c = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky-b');
		// The sky source is not part of the proposal when its share is zero: a
		// source-only edit must not recast retained rows.
		expect(a.key).toBe(c.key);
		const d = new PortalGuide(table, { portal: 0.5, sky: 0.2 }, {} as never, newPortalStats(), 'sky-b');
		const e = new PortalGuide(table, { portal: 0.5, sky: 0.2 }, {} as never, newPortalStats(), 'sky-a');
		expect(a.key).not.toBe(b.key);
		expect(d.key).not.toBe(e.key);
		const left = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: -0.3, v: 0.1, direction: [0, 0, -1], weight: 1 },
		]);
		const right = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0.3, v: 0.1, direction: [0, 0, -1], weight: 1 },
		]);
		expect(left.key).not.toBe(right.key);
	});


	it('keeps the committed histogram epoch when the exact table key is unchanged', () => {
		const base = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
		]);
		const changed = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 + 1e-10 },
		]);
		expect(committedPortalEpoch(base, 4, base)).toBe(4);
		expect(committedPortalEpoch(base, 4, changed)).toBe(5);
		expect(committedPortalEpoch(null, 0, base)).toBe(1);
		expect(committedPortalEpoch(base, 4, null)).toBe(0);
	});

	it('uses exact canonical proposal keys, not rounded digests', () => {
		const table = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
		]);
		const same = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
		]);
		expect(same.key).toBe(table.key);
		expect(same.content).toBe(table.content);
		const tinyWeight = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 + 1e-10 },
		]);
		expect(tinyWeight.key).not.toBe(table.key);
		expect(tinyWeight.content).not.toBe(table.content);
		const shifted = { ...GABLE, center: [GABLE.center[0] + 1e-9, GABLE.center[1], GABLE.center[2]] as Vec3 };
		expect(apertureKey([shifted])).not.toBe(apertureKey([GABLE]));
		const guideA = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky');
		const guideB = new PortalGuide(table, { portal: 0.5 + 1e-12, sky: 0 }, null, newPortalStats(), 'sky');
		expect(guideA.key).not.toBe(guideB.key);
		// With zero sky share the source key is not part of the sampling law.
		expect(guideA.key).toBe(
			new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'other-sky').key,
		);
		const activeSky = new PortalGuide(
			table,
			{ portal: 0.5, sky: 0.2 },
			{} as never,
			newPortalStats(),
			'sky',
		).key;
		const otherSky = new PortalGuide(
			table,
			{ portal: 0.5, sky: 0.2 },
			{} as never,
			newPortalStats(),
			'other-sky',
		).key;
		expect(activeSky).not.toBe(otherSky);
		expect(streamForKey(7, 'receiver', '')(0, 0)).toBe(streamForKey(7, 'receiver', '')(0, 0));
		expect(streamForKey(7, 'receiver', 'h1')(0, 0)).not.toBe(
			streamForKey(7, 'receiver', 'h2')(0, 0),
		);
	});

	it('stores a measured area × direction histogram', () => {
		const table = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
			{ portal: 0, side: 0, u: 0, v: 0, direction: [-0.8, 0, -0.6], weight: 1 },
		]);
		const entry = table.portals[0]!;
		const bins = new Set<number>();
		for (let i = 0; i < entry.samples[0].length; i++)
			if (entry.samples[0][i]! > 0) bins.add(i % 16);
		expect(bins.size).toBeGreaterThan(1);
		expect(entry.samples[0].reduce((sum, value) => sum + value, 0)).toBe(2);
	});
});
