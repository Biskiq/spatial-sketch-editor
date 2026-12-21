/**
 * G4 Stage 6b WS2 · shared production-path harness for the raster navigation
 * term. It extends the production worker harness with an explicit LF display
 * layout (site lattice + one floor chart), a recording receiver stand-in and
 * the production navigation controller. Nothing here is imported by runtime.
 */
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { DiffuseJob } from '$lib/render/diffuse/host';
import type { SurfaceLayout } from '$lib/render/skylight/surface-layout';
import type { D1DisplayLayout } from '$lib/render/skylight/bounce-d1';
import {
	createCausticNavigationStage,
	type CausticNavigationStage,
} from '$lib/render/g4/navigation-controller';
import type { CausticNavigationBank } from '$lib/render/g4/navigation-display';
import { SMALL_BUDGET, setup, type WorkerHarnessOptions } from './stage-6a-worker-harness';

export const WS2_SITES: readonly (Vec3 | null)[] = [
	[0.65, 0.6, 0.45],
	[-0.25, 0.85, -0.5],
	[0.95, 1.2, 0.1],
	null,
];

export function ws2Charts(): SurfaceLayout {
	const floorWidth = 4;
	const floorHeight = 4;
	const wallWidth = 4;
	const wallHeight = 2;
	const floorSamples = floorWidth * floorHeight;
	const wallSamples = wallWidth * wallHeight;
	return {
		charts: [
			{
				// Centered on the mirror axis so the nearest samples meet the
				// caustic footprint while still spanning a real world-space patch.
				anchor: [-0.6, 0, -0.6],
				normal: [0, 1, 0],
				edgeU: [1.2, 0, 0],
				edgeV: [0, 0, 1.2],
				rectangle: true,
				tangent: [1, 0, 0],
				inverseU: [1 / 1.2, 0, 0],
				inverseV: [0, 0, 1 / 1.2],
				width: floorWidth,
				height: floorHeight,
				offset: 0,
				cuts: [],
				key: 'floor|c0',
			},
			{
				// The diffuse wall at z=-2 facing +z: it receives the caustic-lit
				// floor's reflected bounce, so its patch return is nonzero.
				anchor: [-2, 0, -2],
				normal: [0, 0, 1],
				edgeU: [4, 0, 0],
				edgeV: [0, 2, 0],
				rectangle: true,
				tangent: [1, 0, 0],
				inverseU: [1 / 4, 0, 0],
				inverseV: [0, 1 / 2, 0],
				width: wallWidth,
				height: wallHeight,
				offset: floorSamples,
				cuts: [],
				key: 'wall|c0',
			},
		],
		ranges: Int32Array.from([0, 2]),
		samples: floorSamples + wallSamples,
		capacity: floorSamples + wallSamples,
		omitted: 0,
		trimmed: 0,
		coarseLevel: 0,
		pages: [],
	};
}

export function ws2DisplayRequest(level: 'coarse' | 'fine' = 'coarse'): DiffuseJob['display'] {
	return {
		level,
		sites: [...WS2_SITES],
		charts: ws2Charts(),
		sky: null,
	};
}

export function createWs2Harness(options: WorkerHarnessOptions = {}) {
	// Deterministic materials and a floor + diffuse-wall scene: unmodified
	// production execution records nonzero site, chart raw and chart return.
	const state = setup(SMALL_BUDGET, {
		deterministicMaterials: true,
		diffuseWall: true,
		...options,
	});
	const charts = ws2Charts();
	const sites = WS2_SITES;
	let level: 'coarse' | 'fine' = 'coarse';
	let layoutKey = 'coarse|1';
	const layout = (): D1DisplayLayout => ({ level, layoutKey, sites, charts });
	const installs: CausticNavigationBank[] = [];
	const clearReasons: string[] = [];
	let installed: CausticNavigationBank | null = null;
	let clears = 0;
	const receiver = {
		installCausticNavigation(bank: CausticNavigationBank | null) {
			installed = bank;
			if (bank) installs.push(bank);
			return true;
		},
		clearCausticNavigation() {
			installed = null;
			clears++;
			clearReasons.push('clear');
		},
	};
	let invalidations = 0;
	const navigation: CausticNavigationStage = createCausticNavigationStage({
		client: state.queries,
		receiver,
		display: layout,
		invalidate: () => invalidations++,
	});
	/** One presentation frame: production controller read → binding → navigation observe. */
	const frame = (view = 'ws2-view') => {
		state.binding.setView({ key: view, width: 48, height: 32 });
		const request = state.controller.read();
		state.binding.publish(state.settledNow() ? request : null);
		state.binding.observeFrame();
		navigation.observe(state.settledNow() ? request : null);
		return state.binding.status();
	};
	return {
		...state,
		charts,
		sites,
		layout,
		receiver,
		navigation,
		frame,
		installs,
		clearReasons,
		installed: () => installed,
		receiverClears: () => clears,
		navigationInvalidations: () => invalidations,
		setLayout(next: { level?: 'coarse' | 'fine'; layoutKey: string }) {
			if (next.level) level = next.level;
			layoutKey = next.layoutKey;
		},
		dispose() {
			navigation.dispose();
			state.dispose();
		},
	};
}

export type Ws2Harness = ReturnType<typeof createWs2Harness>;
