/**
 * I1 · adversarial sliced-filter lifecycle witness through the production
 * capture owner and per-Canvas coordinator.
 *
 * The face capture is replaced with a deterministic yield/epoch witness and
 * the PMREM filter uses the production sliced schedule with retirement-backed
 * targets. Every cancellation path must drop its staged target through GPU
 * retirement, close its token, and install zero products.
 */
import { Group, Scene } from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	epochChangeOnYield: null as number | null,
	yieldCount: 0,
	epoch: 1,
	onSlice: null as ((slice: { kind: string; first?: number }) => void) | null,
	failSliced: false,
	facesDrawn: 0,
	sliceRuns: 0,
	droppedTargets: 0,
	releasedTargets: 0,
	acquiredTargets: 0,
	reset() {
		this.epochChangeOnYield = null;
		this.yieldCount = 0;
		this.epoch = 1;
		this.onSlice = null;
		this.failSliced = false;
		this.facesDrawn = 0;
		this.sliceRuns = 0;
		this.droppedTargets = 0;
		this.releasedTargets = 0;
		this.acquiredTargets = 0;
	},
}));

vi.mock('$lib/render/resources/local-reflection-capture-faces', () => ({
	captureAbortError: () => Object.assign(new Error('capture aborted'), { name: 'AbortError' }),
	captureLocalFaces: async (options: {
		signal: AbortSignal;
		expectedEpoch: number;
		epoch: () => number;
		yieldUnit?: () => Promise<void>;
		schedule?: (run: () => void) => Promise<boolean>;
		onFace: () => void;
		onCancelledFace: () => void;
	}) => {
		for (let face = 0; face < 6; face += 1) {
			await options.yieldUnit?.();
			if (options.signal.aborted || options.epoch() !== options.expectedEpoch) {
				options.onCancelledFace();
				throw Object.assign(new Error('capture aborted'), { name: 'AbortError' });
			}
			if (options.schedule) {
				const admitted = await options.schedule(() => undefined);
				if (!admitted) {
					options.onCancelledFace();
					throw Object.assign(new Error('capture aborted'), { name: 'AbortError' });
				}
			}
			mocks.facesDrawn += 1;
			options.onFace();
		}
	},
}));

vi.mock('$lib/render/resources/local-reflection-pmrem', async () => {
	const actual = await vi.importActual<typeof import('$lib/render/resources/local-reflection-pmrem')>(
		'$lib/render/resources/local-reflection-pmrem',
	);
	return {
		...actual,
		createLocalPmremFilter: (
			_renderer: WebGPURenderer,
			ledger: import('$lib/render/resources/reflection-resource-ledger').ReflectionResourceLedger,
			_beginScope: () => () => void,
			retirement: { retire: (release: () => void) => void },
		) => {
			let disposed = false;
			const acquire = () => {
				mocks.acquiredTargets += 1;
				const target = {
					texture: { name: '', isPMREMTexture: false },
					dispose: vi.fn(),
				} as unknown as CubeRenderTarget;
				const token = ledger.track(64, 'staging', 'test sliced target');
				return { target, token };
			};
			const drop = (
				filtered: import('$lib/render/resources/local-reflection-pmrem').FilteredPmrem,
			) => {
				filtered.token.transition('pending-retirement');
				retirement.retire(() => {
					filtered.target.dispose();
					filtered.token.release();
					mocks.droppedTargets += 1;
				});
			};
			return {
				filter: () => acquire(),
				beginFilter: (_cube: CubeRenderTarget, guards: { isCurrent: () => boolean; reason?: () => string }) =>
					actual.createSlicedPmremSchedule({
						slices: actual.pmremSlices(6, 1),
						guards,
						acquire,
						runSlice: (slice, filtered) => {
							mocks.sliceRuns += 1;
							mocks.onSlice?.(slice);
							filtered.target.texture.name = 'LocalReflectionPMREM';
							filtered.target.texture.isPMREMTexture = true;
							if (mocks.failSliced) throw new Error('sliced-filter-failure');
						},
						drop,
					}),
				slicedCapable: () => true,
				drop,
				release: (filtered: import('$lib/render/resources/local-reflection-pmrem').FilteredPmrem) => {
					filtered.token.transition('pending-retirement');
					retirement.retire(() => {
						filtered.target.dispose();
						filtered.token.release();
						mocks.releasedTargets += 1;
					});
				},
				dispose: async () => {
					disposed = true;
				},
			};
		},
	};
});

import { createOpticalCoordinator } from '$lib/render/optics/coordinator';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import { createLocalReflectionCapture } from '$lib/render/resources/local-reflection-capture';
import type { Epoch } from '$lib/render/optics/types';

const EPOCH: Epoch = { project: 'world:test', source: 1, assets: 0, acceptance: 1 };

function fakeRenderer() {
	return {
		init: async () => undefined,
		backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
	} as unknown as WebGPURenderer;
}

function plan(key: string) {
	return {
		key,
		contentKey: key,
		box: {
			roomId: 'room',
			center: [0, 0, 0] as [number, number, number],
			axisX: [1, 0] as [number, number],
			axisZ: [0, 1] as [number, number],
			halfExtents: [2, 2, 2] as [number, number, number],
			floorElevation: -2,
			ceilingElevation: 2,
			planArea: 16,
		},
		origin: [0, 0, 0] as [number, number, number],
		far: 10,
		originChoice: 'center',
	};
}

function waitMicrotasks() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('I1 sliced capture lifecycle through the coordinator', () => {
	beforeEach(() => mocks.reset());

	function setup(gpuCompletion?: () => GpuRetirement | Promise<GpuRetirement>) {
		const coordinator = createOpticalCoordinator(gpuCompletion === undefined ? {} : { gpuCompletion });
		coordinator.bindAccepted({ project: EPOCH.project, epoch: EPOCH, acceptedRevision: 'rev-1' });
		coordinator.setDeviceGeneration(1);
		const root = new Group();
		const capture = createLocalReflectionCapture({
			renderer: fakeRenderer,
			backend: () => 'webgpu',
			scene: () => new Scene(),
			captureRoots: () => [root],
			epoch: () => mocks.epoch,
			captureScope: () => null,
			coordinator,
			admission: () => {
				const acceptedRevision = 'rev-1';
				coordinator.bindAccepted({ project: EPOCH.project, epoch: EPOCH, acceptedRevision });
				coordinator.setDependency('local-reflection', 'dep-1');
				return {
					project: EPOCH.project,
					epoch: EPOCH,
					acceptedRevision,
					dependencySignature: 'dep-1',
					deviceGeneration: coordinator.stats().deviceGeneration,
				};
			},
			yieldUnit: async () => {
				mocks.yieldCount += 1;
				if (mocks.epochChangeOnYield === mocks.yieldCount) {
					mocks.epoch += 1;
					coordinator.bindAccepted({
						project: EPOCH.project,
						epoch: { ...EPOCH, acceptance: EPOCH.acceptance + 1 },
						acceptedRevision: 'rev-1',
					});
				}
			},
		});
		return { coordinator, capture };
	}

	it('cancels a repaint between face 2 and 3 before filtering and drains the cube', async () => {
		const { coordinator, capture } = setup();
		mocks.epochChangeOnYield = 3; // the third yield starts face 3
		await expect(capture.request(plan('repaint')).realize(new AbortController().signal)).rejects.toMatchObject({
			name: 'AbortError',
		});
		expect(mocks.facesDrawn).toBe(2);
		expect(mocks.sliceRuns).toBe(0);
		expect(mocks.droppedTargets).toBe(0);
		expect(capture.stats()).toMatchObject({
			installs: 0,
			cancelledFaces: 1,
			slicedFilterRuns: 0,
			fallbackFilterRuns: 0,
		});
		expect(coordinator.stats().activeTokens).toBe(0);
		await capture.dispose();
		expect(capture.stats().resources).toMatchObject({
			totalTargets: 0,
			totalBytes: 0,
			pendingRetirementTargets: 0,
		});
	});

	it('cancels Undo in the last mip, retires the staged target once, and installs zero products', async () => {
		const { coordinator, capture } = setup();
		mocks.onSlice = (slice) => {
			if (slice.kind === 'levels' && slice.first === 5) {
				mocks.epoch += 1;
				coordinator.bindAccepted({
					project: EPOCH.project,
					epoch: { ...EPOCH, acceptance: EPOCH.acceptance + 1 },
					acceptedRevision: 'rev-1',
				});
			}
		};
		await expect(capture.request(plan('undo-last-mip')).realize(new AbortController().signal)).rejects.toMatchObject({
			name: 'AbortError',
		});
		expect(mocks.facesDrawn).toBe(6);
		expect(mocks.sliceRuns).toBe(7);
		expect(mocks.droppedTargets).toBe(1);
		expect(capture.stats()).toMatchObject({
			installs: 0,
			filterRuns: 0,
			fallbackFilterRuns: 0,
		});
		expect(coordinator.stats().activeTokens).toBe(0);
		await capture.dispose();
		expect(capture.stats().resources).toMatchObject({
			totalTargets: 0,
			totalBytes: 0,
			pendingRetirementTargets: 0,
		});
	});

	it('cancels on device loss mid-filter without publication and closes the token', async () => {
		const { coordinator, capture } = setup();
		mocks.onSlice = (slice) => {
			if (slice.kind === 'levels' && slice.first === 2) coordinator.setDeviceGeneration(2);
		};
		await expect(capture.request(plan('device-loss')).realize(new AbortController().signal)).rejects.toMatchObject({
			name: 'AbortError',
		});
		expect(mocks.sliceRuns).toBe(4); // source + levels 0, 1, 2
		expect(mocks.droppedTargets).toBe(1);
		expect(capture.stats().installs).toBe(0);
		expect(coordinator.stats()).toMatchObject({
			activeTokens: 0,
			deviceGeneration: 2,
		});
		expect(coordinator.stats().staleInstalls).toBeGreaterThan(0);
		await capture.dispose();
	});

	it('falls back to the monolithic incumbent when slicing fails while current', async () => {
		const { capture, coordinator } = setup();
		mocks.failSliced = true;
		const product = await capture.request(plan('fallback')).realize(new AbortController().signal);
		expect(product.local?.contentKey).toBe('fallback');
		expect(mocks.sliceRuns).toBe(1);
		expect(mocks.droppedTargets).toBe(1);
		expect(capture.stats()).toMatchObject({
			installs: 1,
			slicedFilterRuns: 0,
			fallbackFilterRuns: 1,
		});
		expect(coordinator.stats().activeTokens).toBe(0);
		product.dispose();
		await capture.dispose();
		expect(capture.stats().resources).toMatchObject({ totalTargets: 0, totalBytes: 0 });
	});

	it('fails closed on unconfirmed GPU retirement and recovers only on a replacement generation', async () => {
		let retirement: GpuRetirement = {
			status: 'unconfirmed',
			reason: 'webgl-client-wait-failed',
		};
		const { coordinator, capture } = setup(() => retirement);
		await expect(
			capture.request(plan('unconfirmed')).realize(new AbortController().signal),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(capture.stats()).toMatchObject({ installs: 0, slicedFilterRuns: 0 });
		expect(mocks.facesDrawn).toBe(0);
		expect(coordinator.stats()).toMatchObject({
			activeTokens: 0,
			gpuAdmissionBlocked: true,
			gpuAdmissionBlockReason: 'gpu-retirement-unconfirmed:webgl-client-wait-failed',
			gpuUnconfirmedRetirements: 1,
			gpuConfirmedRetirements: 0,
			gpuDeviceLosses: 0,
			activeGpuGroups: 1,
		});

		// Further production capture work is refused without another retirement wait.
		await expect(
			capture.request(plan('still-blocked')).realize(new AbortController().signal),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(mocks.facesDrawn).toBe(0);
		expect(coordinator.stats()).toMatchObject({
			gpuUnconfirmedRetirements: 1,
			activeGpuGroups: 1,
		});

		// A new device generation opens admission; the next production capture completes.
		coordinator.setDeviceGeneration(2);
		retirement = { status: 'retired' };
		expect(coordinator.stats()).toMatchObject({
			gpuAdmissionBlocked: false,
			activeGpuGroups: 0,
			deviceGeneration: 2,
		});
		const product = await capture.request(plan('recovered')).realize(new AbortController().signal);
		expect(product.local?.contentKey).toBe('recovered');
		expect(mocks.facesDrawn).toBe(6);
		expect(capture.stats()).toMatchObject({
			installs: 1,
			slicedFilterRuns: 1,
			filterSlices: 7,
		});
		expect(coordinator.stats().gpuConfirmedRetirements).toBeGreaterThan(0);
		expect(coordinator.stats().activeGpuGroups).toBe(0);
		product.dispose();
		await capture.dispose();
		expect(capture.stats().resources).toMatchObject({ totalTargets: 0, totalBytes: 0 });
	});

	it('classifies confirmed device loss without publishing and recovers on a replacement generation', async () => {
		let retirement: GpuRetirement = { status: 'device-lost', reason: 'webgl-context-lost' };
		const { coordinator, capture } = setup(() => retirement);
		await expect(
			capture.request(plan('lost')).realize(new AbortController().signal),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(capture.stats().installs).toBe(0);
		expect(coordinator.stats()).toMatchObject({
			activeTokens: 0,
			gpuAdmissionBlocked: true,
			gpuAdmissionBlockReason: 'gpu-device-lost:webgl-context-lost',
			gpuDeviceLosses: 1,
			gpuUnconfirmedRetirements: 0,
			activeGpuGroups: 1,
		});
		coordinator.setDeviceGeneration(2);
		retirement = { status: 'retired' };
		const product = await capture.request(plan('lost-recovered')).realize(new AbortController().signal);
		expect(product.local?.contentKey).toBe('lost-recovered');
		expect(capture.stats()).toMatchObject({ installs: 1, slicedFilterRuns: 1 });
		expect(coordinator.stats()).toMatchObject({
			gpuAdmissionBlocked: false,
			activeTokens: 0,
			activeGpuGroups: 0,
		});
		product.dispose();
		await capture.dispose();
	});

	it('serializes concurrent producers behind one GPU group while completing all slices', async () => {
		const { coordinator, capture } = setup();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const other = coordinator.open({
			project: EPOCH.project,
			epoch: EPOCH,
			acceptedRevision: 'rev-1',
			dependencySignature: 'dep-other',
			producer: 'other-producer',
			producerVersion: 'v1',
			purpose: 'presentation',
			deviceGeneration: 1,
		});
		void coordinator.submit(other, { kind: 'gpu', producer: 'other-producer', run: () => gate });
		const reading = capture.request(plan('serialized')).realize(new AbortController().signal);
		await waitMicrotasks();
		expect(mocks.sliceRuns).toBe(0);
		release();
		const product = await reading;
		expect(mocks.sliceRuns).toBe(7);
		expect(capture.stats()).toMatchObject({
			installs: 1,
			slicedFilterRuns: 1,
			filterSlices: 7,
		});
		expect(coordinator.stats().peakActiveGpuGroups).toBe(1);
		expect(coordinator.stats().activeTokens).toBe(0);
		product.dispose();
		await capture.dispose();
		expect(capture.stats().resources).toMatchObject({ totalTargets: 0, totalBytes: 0 });
	});
});
