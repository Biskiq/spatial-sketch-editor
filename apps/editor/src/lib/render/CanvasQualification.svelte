<script lang="ts">
	/**
	 * G4 Stage 6b WS0 · DEV-only qualification inspector for one Canvas host.
	 *
	 * Reports the observed renderer, backend identity and available device-level
	 * indicators through the real renderer of the live generation. It adds no
	 * renderer state and changes no product behavior; reads are taken only when a
	 * qualification run asks. The companion `CanvasCapture` global owns live
	 * camera reads/writes and graded/linear pixel readback.
	 */
	import { onDestroy } from 'svelte';
	import type { WebGPURenderer } from 'three/webgpu';
	import { useCanvasRendererState } from './renderer-context';
	import { rendererBackendOf } from './renderer-backend';

	let { surface }: { surface: string } = $props();
	const rendererState = useCanvasRendererState();

	type RendererInternals = {
		readonly backend?: {
			readonly isWebGPUBackend?: boolean;
			readonly isWebGLBackend?: boolean;
			readonly gl?: WebGL2RenderingContext | null;
			readonly device?: {
				readonly limits?: Record<string, number>;
				readonly features?: Iterable<string>;
			} | null;
			readonly constructor?: { readonly name?: string };
		};
		readonly info?: {
			readonly memory?: Record<string, number>;
			readonly render?: Record<string, number>;
		};
		readonly domElement?: HTMLCanvasElement;
		readonly toneMapping?: number;
		readonly outputColorSpace?: string;
		readonly constructor?: { readonly name?: string };
	};

	function jsHeap(): Record<string, number> | null {
		const memory = (
			performance as unknown as {
				memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number; jsHeapSizeLimit?: number };
			}
		).memory;
		if (!memory) return null;
		return {
			usedJSHeapSize: memory.usedJSHeapSize ?? 0,
			totalJSHeapSize: memory.totalJSHeapSize ?? 0,
			jsHeapSizeLimit: memory.jsHeapSizeLimit ?? 0,
		};
	}

	async function webglInfo(gl: WebGL2RenderingContext | null | undefined) {
		if (!gl) return null;
		const debug = gl.getExtension('WEBGL_debug_renderer_info');
		return {
			vendor: gl.getParameter(gl.VENDOR) as string,
			renderer: gl.getParameter(gl.RENDERER) as string,
			unmaskedVendor: debug
				? (gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) as string)
				: null,
			unmaskedRenderer: debug
				? (gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string)
				: null,
			version: gl.getParameter(gl.VERSION) as string,
			shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION) as string,
			maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
			maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
			maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number,
			maxViewportDims: Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array),
		};
	}

	type NavigatorGpu = {
		requestAdapter(options?: { powerPreference?: string }): Promise<{
			info?: Record<string, string>;
			requestAdapterInfo?: () => Promise<Record<string, string>>;
			limits?: Record<string, number>;
		} | null>;
	};

	async function webgpuInfo(backend: unknown) {
		const gpu = (navigator as unknown as { gpu?: NavigatorGpu }).gpu;
		if (typeof navigator === 'undefined' || !gpu) return null;
		const device =
			(backend as { device?: { limits: Record<string, number>; features?: Iterable<string> } } | undefined)
				?.device ?? null;
		const limits = device?.limits ?? null;
		let adapter: Record<string, unknown> | null = null;
		try {
			const requested = await gpu.requestAdapter({ powerPreference: 'high-performance' });
			if (requested) {
				let info: Record<string, string> | null = null;
				const direct = (requested as { info?: Record<string, string> }).info;
				if (direct) info = direct;
				else {
					const legacy = requested as unknown as {
						requestAdapterInfo?: () => Promise<Record<string, string>>;
					};
					if (typeof legacy.requestAdapterInfo === 'function')
						info = await legacy.requestAdapterInfo();
				}
				adapter = {
					present: true,
					vendor: info?.vendor ?? null,
					architecture: info?.architecture ?? null,
					device: info?.device ?? null,
					description: info?.description ?? null,
					maxTextureDimension2D: requested.limits?.maxTextureDimension2D ?? null,
					maxStorageBufferBindingSize: requested.limits?.maxStorageBufferBindingSize ?? null,
				};
			}
		} catch (error) {
			adapter = { error: error instanceof Error ? error.message : String(error) };
		}
		return {
			devicePresent: device !== null,
			features: device?.features ? Array.from(device.features).sort() : null,
			limits: limits
				? {
						maxTextureDimension2D: limits.maxTextureDimension2D ?? null,
						maxTextureArrayLayers: limits.maxTextureArrayLayers ?? null,
						maxBindGroups: limits.maxBindGroups ?? null,
						maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize ?? null,
						maxBufferSize: limits.maxBufferSize ?? null,
						maxComputeWorkgroupSizeX: limits.maxComputeWorkgroupSizeX ?? null,
						maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup ?? null,
					}
				: null,
			adapter,
		};
	}

	async function read() {
		const renderer = rendererState.renderer as WebGPURenderer | null;
		const internals = (renderer ?? null) as unknown as RendererInternals | null;
		const hostRead =
			(globalThis as { __biskiqCanvasHosts?: Record<string, () => unknown> }).__biskiqCanvasHosts?.[
				surface
			];
		const observed =
			renderer !== null
				? (() => {
						try {
							return rendererBackendOf(renderer);
						} catch {
							return null;
						}
					})()
				: null;
		const canvas = internals?.domElement;
		const memory = internals?.info?.memory ?? null;
		const renderStats = internals?.info?.render ?? null;
		return {
			surface,
			backend: rendererState.backend,
			observedBackend: observed,
			backendMatches: rendererState.backend !== null && observed === rendererState.backend,
			rendererBackendFlag: internals?.backend?.isWebGPUBackend ?? null,
			backendClass: internals?.backend?.constructor?.name ?? null,
			rendererClass: internals?.constructor?.name ?? null,
			generation: rendererState.generation,
			host: hostRead ? hostRead() : null,
			presentation: {
				presentedFrames: rendererState.presentedFrames,
				lastPresentedAt: rendererState.lastPresentedAt,
			},
			device: {
				userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
				navigatorGpu: typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu !== undefined,
				deviceMemory:
					typeof navigator !== 'undefined'
						? ((navigator as { deviceMemory?: number }).deviceMemory ?? null)
						: null,
				hardwareConcurrency:
					typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency ?? null) : null,
				jsHeap: jsHeap(),
				devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : null,
				canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
				webgl: rendererState.backend === 'webgl2' ? await webglInfo(internals?.backend?.gl) : null,
				webgpu:
					rendererState.backend === 'webgpu' ? await webgpuInfo(internals?.backend) : null,
			},
			renderer: {
				toneMapping: internals?.toneMapping ?? null,
				outputColorSpace: internals?.outputColorSpace ?? null,
				memory: memory
					? {
							geometries: memory.geometries ?? null,
							textures: memory.textures ?? null,
						}
					: null,
				render: renderStats
					? {
							frame: renderStats.frame ?? null,
							calls: renderStats.calls ?? null,
							triangles: renderStats.triangles ?? null,
							points: renderStats.points ?? null,
							lines: renderStats.lines ?? null,
						}
					: null,
			},
			optical: {
				capacity: rendererState.opticalCapacity.stats(),
				coordinator: rendererState.opticalCoordinator?.stats() ?? null,
			},
		};
	}

	if (import.meta.env.DEV) {
		const qualification = { read };
		const registry = ((globalThis as { __biskiqCanvasQualification?: Record<string, unknown> })
			.__biskiqCanvasQualification ??= {});
		registry[surface] = qualification;
		onDestroy(() => {
			if (registry[surface] === qualification) delete registry[surface];
		});
	}
</script>
