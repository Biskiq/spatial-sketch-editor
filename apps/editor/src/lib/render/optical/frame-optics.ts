/**
 * G2 · the production optical frame stage.
 *
 * This module adds **one** resolved background and the reflected secondary views
 * that qualified panes and the single dominant planar mirror need, immediately
 * before the ordinary World draw. The World draw itself is unchanged: the pane
 * and the mirror are drawn once, by the existing renderer, at their actual depth,
 * through the existing presentation. The stage never adds a second World output.
 *
 * ## One frame, one order
 *
 * Admission is settled **before** any pass draws:
 *
 * 1. Every receiver's geometry, coplanar overlap and projected overlap is
 *    evaluated (`receiver-discovery.ts`).
 * 2. The dominant mirror's occurrence and reflected camera are decided.
 * 3. Every pane is decided: bind, or release back to its authored lit fallback.
 *    A pane refused this frame — by geometry, overlap, the reflection cap or the
 *    near clip — is released now, so it keeps no stale binding, no hidden state
 *    and no stale `castShadow`. A frame therefore depends only on the scene in
 *    front of it, never on an earlier frame.
 * 4. `hidden` is derived from the final admitted set.
 * 5. Passes run: the mirror (which hides itself), one reflected view for each
 *    plane that holds admitted panes (which hides those panes and the mirror), then one background
 *    resolve from the primary camera (which hides only the admitted panes, so a
 *    pane in front of the mirror transmits the mirror's resolved image rather
 *    than what is behind the mirror).
 *
 * The passes for panes draw only the part of the picture that the panes cover: a pane
 * reads them where it is drawn, and nowhere else.
 *
 * ## Bindings and ownership
 *
 * The material store owns one **recipe** per pane look and the authored metal of
 * every mirror. Every occurrence the stage adopts gets its own binding material
 * with fresh uniforms (`occurrence-bindings.ts`). Bindings are keyed by mesh and
 * released here: restoring the authored material, disposing the occurrence and
 * dropping its targets. Ownership is per Canvas/generation, never module-global.
 *
 * ## What the raster can and cannot say
 *
 * An admitted pane's own pixel is the resolved background times the sheet
 * transmission plus its reflected lobe. A shadow-casting raster source other
 * than an Area cannot carry that transmission: its shadow path is an opaque
 * segment. Such a pane keeps the authored shadow policy and every admitted pane
 * in that scene reports `pane-raster-direct:<uuid>`, an explicit unsupported
 * label, never a silent hole. The Area term is D1's settled replacement, which
 * carries `T_sheet` exactly once; V1 reports the same sheet to every other
 * transport.
 *
 * ## Eligibility and the orthographic fallback
 *
 * Receivers wholly outside the camera frustum are skipped before the reflection
 * cap (`receiver-discovery.ts`), so they take no pass slot. A non-perspective
 * camera cannot use the oblique near-plane clip the reflected view needs; the
 * stage then keeps every receiver on its authored opaque/metal response, draws
 * no optical pass, and labels each qualified receiver with
 * `pane-orthographic-clip:<uuid>` or `mirror-orthographic-clip:<uuid>`. The
 * fallback is explicit and costs no target residency.
 */
import {
	NoToneMapping,
	Vector2,
	Vector4,
	type Camera,
	type Mesh,
	type Object3D,
	type RenderTarget,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { type PaneQualified, panesCoplanar, projectedPaneBounds } from './pane-admission';
import { MAX_PANE_REFLECTIONS } from './sheet-optics';
import {
	discoverOpticalReceivers,
	type OpticalReceivers,
	type PaneReceiver,
} from './receiver-discovery';
import {
	createMirrorBinding,
	createPaneBinding,
	reassertPaneBinding,
	releaseMirrorBinding,
	releasePaneBinding,
	type MirrorBinding,
	type PaneBinding,
} from './occurrence-bindings';
import {
	makeTarget,
	virtualCamera,
	type ProjectionConvention,
	type Target,
} from './secondary-view';

export { discoverOpticalReceivers } from './receiver-discovery';
export type { MirrorReceiver, OpticalReceivers, PaneReceiver } from './receiver-discovery';

export type OpticalFrameStats = {
	readonly panes: number;
	/** Panes whose optical response (background + reflection) is bound. */
	readonly admittedPanes: number;
	readonly reflectedPanes: number;
	/** Panes that keep their authored opaque response and a reported reason. */
	readonly fallbackPanes: number;
	readonly mirror: boolean;
	/** Wholly off-screen panes skipped before the reflection cap. */
	readonly offscreenPanes: number;
	/** A qualified mirror was skipped as wholly off-screen; it took no slot. */
	readonly offscreenMirror: boolean;
	/** World passes this stage added, including the one background resolve. */
	readonly passes: number;
	readonly backgroundBytes: number;
	readonly reflectionBytes: number;
	readonly size: readonly [number, number] | null;
	readonly unsupported: readonly string[];
};

export type FrameOptics = {
	/** Resolve the sources the World draw samples. Returns true when it ran. */
	prepare(scene: Object3D, camera: Camera, inkLayer: number | null): boolean;
	stats(): OpticalFrameStats;
	/** The receivers of the last prepared frame, for witnesses and diagnostics. */
	receivers(): OpticalReceivers | null;
	/**
	 * The last frame's resolved sources. Qualification reads them directly so it
	 * can prove a pane transmits the actual background and a mirror the actual
	 * reflected view, rather than a re-render the probe made itself.
	 */
	sources(): {
		readonly background: RenderTarget | null;
		readonly reflections: readonly RenderTarget[];
		/** The reflected view of each adopted pane; panes in one plane read the same one. */
		readonly panes: readonly {
			readonly meshUuid: string;
			readonly reflection: RenderTarget | null;
		}[];
	};
	dispose(): void;
};

/** Pixels around a pane that its blurred reflection may still read; see the pane's material. */
const PANE_MARGIN = 8;

/** Whole pixels, from the top left, of clip-space `bounds` in the part that is drawn into. */
function pixelsOf([left, bottom, right, top]: readonly number[], part: Vector4): Vector4 {
	const x = Math.floor(part.x + ((left! + 1) / 2) * part.z);
	const y = Math.floor(part.y + ((1 - top!) / 2) * part.w);
	return new Vector4(
		x,
		y,
		Math.ceil(part.x + ((right! + 1) / 2) * part.z) - x,
		Math.ceil(part.y + ((1 - bottom!) / 2) * part.w) - y,
	);
}

/** Grow a rectangle until it holds another one; an empty one becomes the other. */
function cover(rect: Vector4, other: Vector4): void {
	if (rect.z === 0) {
		rect.copy(other);
		return;
	}
	const [right, bottom] = [
		Math.max(rect.x + rect.z, other.x + other.z),
		Math.max(rect.y + rect.w, other.y + other.w),
	];
	rect.x = Math.min(rect.x, other.x);
	rect.y = Math.min(rect.y, other.y);
	rect.z = right - rect.x;
	rect.w = bottom - rect.y;
}

export function createFrameOptics(options: {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
	/** Ask the surface for one more frame when a secondary pass held a due map off. */
	readonly requestFrame?: () => void;
}): FrameOptics {
	const { renderer, rawRender, requestFrame } = options;
	let background: Target | null = null;
	const reflections = new Map<string, Target>();
	const paneBindings = new Map<Mesh, PaneBinding>();
	const mirrorBinding: { current: MirrorBinding | null } = { current: null };
	let stats: OpticalFrameStats = {
		panes: 0,
		admittedPanes: 0,
		reflectedPanes: 0,
		fallbackPanes: 0,
		mirror: false,
		offscreenPanes: 0,
		offscreenMirror: false,
		passes: 0,
		backgroundBytes: 0,
		reflectionBytes: 0,
		size: null,
		unsupported: [],
	};
	let lastReceivers: OpticalReceivers | null = null;
	/** The reflected view each admitted pane reads this frame. */
	let reflectionOf = new Map<Mesh, Target>();
	let disposed = false;

	function releasePane(binding: PaneBinding): void {
		releasePaneBinding(binding);
		paneBindings.delete(binding.mesh);
	}

	/**
	 * The occurrence for one admitted pane. A live binding is re-asserted on the
	 * mesh: after its owner replaced the material and restored it, accepting the
	 * authored material without re-applying the occurrence would silently drop
	 * the optical response.
	 */
	function paneBindingFor(pane: PaneReceiver): PaneBinding | null {
		const existing = paneBindings.get(pane.mesh);
		if (existing && existing.occurrence.surface === pane.surface) {
			reassertPaneBinding(existing);
			return existing;
		}
		if (existing) releasePane(existing);
		const created = createPaneBinding(pane.mesh, pane.surface);
		if (!created) return null;
		paneBindings.set(pane.mesh, created);
		return created;
	}

	function releaseMirror(): void {
		const binding = mirrorBinding.current;
		if (!binding) return;
		mirrorBinding.current = null;
		releaseMirrorBinding(binding);
	}

	function bindMirror(receiver: NonNullable<OpticalReceivers['mirror']>): MirrorBinding | null {
		const existing = mirrorBinding.current;
		if (existing && existing.mesh === receiver.mesh) {
			if (existing.mesh.material !== existing.clone) existing.mesh.material = existing.clone;
			return existing;
		}
		releaseMirror();
		const created = createMirrorBinding(receiver.mesh, receiver.material);
		if (!created) return null;
		mirrorBinding.current = created;
		return created;
	}

	function ensureBackground(width: number, height: number): Target {
		if (background === null || background.size[0] !== width || background.size[1] !== height) {
			background?.target.dispose();
			background = makeTarget(width, height);
		}
		return background;
	}

	function reflectionTarget(key: string, width: number, height: number): Target {
		const existing = reflections.get(key);
		if (existing && existing.size[0] === width && existing.size[1] === height) return existing;
		existing?.target.dispose();
		const created = makeTarget(width, height);
		reflections.set(key, created);
		return created;
	}

	/**
	 * One secondary pass into `part` of `target`, from `view`, with `hidden` out of the draw,
	 * the ink layer excluded and the receiver plane clipped. `only` is what is read of it.
	 *
	 * The renderer state this pass touches is restored before returning: target,
	 * tone mapping, auto-clear and the camera's layer mask. Returns whether the
	 * pass had to hold a due shadow map off; the caller then asks for one more
	 * frame, because this pass sampled the previous map and only the World draw
	 * after it refreshes the due one.
	 */
	function renderView(
		scene: Object3D,
		view: Camera,
		target: Target,
		part: Vector4,
		only: Vector4 | null,
		hidden: readonly Object3D[],
		inkLayer: number | null,
		signal: { passes: number },
	): boolean {
		const previousTarget = renderer.getRenderTarget();
		const previousTone = renderer.toneMapping;
		const previousAutoClear = renderer.autoClear;
		// The camera actually drawn owns the mask: a cloned secondary camera keeps
		// its own layers, so excluding ink on the presenting camera would not reach
		// the reflected view.
		const mask = view.layers.mask;
		const visible = hidden.filter((object) => object.visible);
		const wasVisible = visible.map((object) => object.visible);
		// A shadow map rendered while a receiver is hidden would be consumed by this
		// pass and reused by the World draw, so the pane's own shadow would be
		// missing. Save every light's policy, restore it, and the due map renders
		// again on the World draw with the panes visible.
		const shadows: { autoUpdate: boolean; needsUpdate: boolean }[] = [];
		scene.traverse((object) => {
			const light = object as Object3D & {
				shadow?: { autoUpdate: boolean; needsUpdate: boolean };
			};
			if (light.shadow !== undefined) shadows.push(light.shadow);
		});
		const savedShadows = shadows.map((shadow) => ({
			autoUpdate: shadow.autoUpdate,
			needsUpdate: shadow.needsUpdate,
		}));
		// A map with `autoUpdate` on is refreshed every frame, so a follow-up
		// request would add a frame without ever catching up. Only a one-shot due
		// map (the on-demand Stage) needs the follow-up.
		const suppressedDue = shadows.some((shadow) => !shadow.autoUpdate && shadow.needsUpdate);
		try {
			for (const object of visible) object.visible = false;
			// No secondary pass renders a shadow map: a map drawn while a pane is
			// hidden would be the one the World draw samples. The policy is restored
			// below, so the World draw renders the due maps with the panes visible,
			// in the same pass as the shading that samples them.
			for (const shadow of shadows) {
				shadow.autoUpdate = false;
				shadow.needsUpdate = false;
			}
			if (inkLayer !== null) view.layers.mask = mask & ~(1 << inkLayer);
			target.target.viewport.copy(part);
			target.target.scissorTest = only !== null;
			if (only !== null) target.target.scissor.copy(only);
			renderer.setRenderTarget(target.target);
			renderer.toneMapping = NoToneMapping;
			renderer.autoClear = true;
			rawRender(scene, view);
			signal.passes += 1;
		} finally {
			visible.forEach((object, index) => {
				object.visible = wasVisible[index]!;
			});
			shadows.forEach((shadow, index) => {
				shadow.autoUpdate = savedShadows[index]!.autoUpdate;
				shadow.needsUpdate = savedShadows[index]!.needsUpdate;
			});
			view.layers.mask = mask;
			renderer.autoClear = previousAutoClear;
			renderer.toneMapping = previousTone;
			renderer.setRenderTarget(previousTarget);
		}
		return suppressedDue;
	}

	function prepare(scene: Object3D, camera: Camera, inkLayer: number | null): boolean {
		if (disposed) return false;
		const receivers = discoverOpticalReceivers(scene, camera);
		lastReceivers = receivers;
		const unsupported = [...receivers.unsupported];
		const offscreen = new Set(receivers.offscreen);
		const offscreenPanes = receivers.offscreen.filter((reason) =>
			reason.startsWith('pane-offscreen:'),
		).length;
		const offscreenMirror = receivers.offscreen.some((reason) =>
			reason.startsWith('mirror-offscreen:'),
		);
		const present = new Set(receivers.panes.map((pane) => pane.mesh));
		for (const [mesh, binding] of [...paneBindings]) if (!present.has(mesh)) releasePane(binding);

		// The oblique near-plane clip needs a perspective projection. Without it a
		// reflected view would draw the half-space behind the receiver, so the
		// stage keeps the authored response and says why, on both receiver kinds.
		// The fallback owns no target and draws no pass.
		// A Stage camera draws its plan with an orthographic matrix, whatever its class says.
		const perspective =
			(camera as Camera & { isPerspectiveCamera?: boolean }).isPerspectiveCamera === true &&
			camera.projectionMatrix.elements[15] === 0;
		if (!perspective) {
			for (const binding of [...paneBindings.values()]) releasePane(binding);
			releaseMirror();
			background?.target.dispose();
			background = null;
			for (const item of reflections.values()) item.target.dispose();
			reflections.clear();
			if (receivers.mirror !== null)
				unsupported.push(`mirror-orthographic-clip:${receivers.mirror.mesh.uuid}`);
			for (const pane of receivers.panes)
				if (pane.plane !== null && !offscreen.has(`pane-offscreen:${pane.mesh.uuid}`))
					unsupported.push(`pane-orthographic-clip:${pane.mesh.uuid}`);
			stats = {
				panes: receivers.panes.length,
				admittedPanes: 0,
				reflectedPanes: 0,
				fallbackPanes: receivers.panes.length,
				mirror: false,
				offscreenPanes,
				offscreenMirror,
				passes: 0,
				backgroundBytes: 0,
				reflectionBytes: 0,
				size: null,
				unsupported,
			};
			return false;
		}

		const buffer = renderer.getDrawingBufferSize(new Vector2());
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		// The part of the picture that the World is drawn into: a pane reads its background at the
		// place on the whole picture where it is drawn, and its mirror image at the mirrored place.
		const part = renderer.getViewport(new Vector4()).multiplyScalar(renderer.getPixelRatio());
		const mirrored = new Vector4(width - part.x - part.z, part.y, part.z, part.w);
		const signal = { passes: 0 };
		const used = new Set<string>();
		const convention: ProjectionConvention = {
			coordinateSystem: (
				renderer as unknown as {
					coordinateSystem: ProjectionConvention['coordinateSystem'];
				}
			).coordinateSystem,
			reversedDepth: (renderer as unknown as { reversedDepthBuffer: boolean }).reversedDepthBuffer,
		};

		// The dominant mirror: one clone, one clipped pass. A mirror whose view is
		// unusable this frame releases the clone rather than sampling a placeholder.
		const mirror = receivers.mirror;
		let mirrorView: Camera | null = null;
		let mirrorTarget: Target | null = null;
		if (mirror === null) releaseMirror();
		else {
			const binding = bindMirror(mirror);
			if (!binding) {
				unsupported.push(`unqualified-mirror-material:${mirror.mesh.uuid}`);
			} else {
				mirrorView = virtualCamera(camera, mirror.plane, convention);
				if (mirrorView === null) {
					releaseMirror();
					unsupported.push('mirror-near-clip');
				} else {
					mirrorTarget = reflectionTarget(`mirror:${mirror.mesh.uuid}`, width, height);
					used.add(`mirror:${mirror.mesh.uuid}`);
				}
			}
		}

		// Every pane is settled here, before any pass: an admitted pane owns a
		// binding and a reflected view; every other pane is released to its
		// authored lit fallback and reports why.
		type Reflection = {
			readonly of: PaneQualified;
			readonly target: Target;
			readonly view: Camera;
			readonly part: Vector4;
		};
		type Admitted = { pane: PaneReceiver; binding: PaneBinding; reflection: Reflection };
		const admitted: Admitted[] = [];
		const seenIn: Reflection[] = [];
		/** Where on the picture the panes are drawn. */
		const behind = new Vector4();
		let unseen = 0;
		camera.updateMatrixWorld();
		const viewProjection = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
		const margin = [(2 * PANE_MARGIN) / part.z, (2 * PANE_MARGIN) / part.w] as const;
		for (const pane of receivers.panes) {
			if (pane.admission.status === 'refused' || pane.plane === null) {
				const stale = paneBindings.get(pane.mesh);
				if (stale) releasePane(stale);
				continue;
			}
			const binding = paneBindingFor(pane);
			if (!binding) {
				unsupported.push(`unqualified-pane-material:${pane.mesh.uuid}`);
				continue;
			}
			binding.occurrence.setInactive();
			const qualified = pane.admission;
			const bounds = projectedPaneBounds(viewProjection.elements, qualified, margin);
			if (bounds === null) {
				// Its sphere touches the view and it does not: nobody sees how it is drawn.
				releasePane(binding);
				unseen++;
				continue;
			}
			let reflection = seenIn.find(({ of }) => panesCoplanar(of, qualified));
			if (reflection === undefined) {
				if (seenIn.length >= MAX_PANE_REFLECTIONS) {
					releasePane(binding);
					unsupported.push(`pane-reflection-cap:${pane.mesh.uuid}`);
					continue;
				}
				const view = virtualCamera(camera, pane.plane, convention);
				if (view === null) {
					releasePane(binding);
					unsupported.push(`pane-near-clip:${pane.mesh.uuid}`);
					continue;
				}
				const key = `pane:${pane.mesh.uuid}`;
				used.add(key);
				reflection = {
					of: qualified,
					target: reflectionTarget(key, width, height),
					view,
					part: new Vector4(),
				};
				seenIn.push(reflection);
			}
			const at = pixelsOf(bounds, part);
			cover(behind, at);
			cover(reflection.part, new Vector4(width - at.x - at.z, at.y, at.z, at.w));
			admitted.push({ pane, binding, reflection });
		}

		reflectionOf = new Map(admitted.map(({ pane, reflection }) => [pane.mesh, reflection.target]));

		// The hidden set is the final admitted set, never an earlier guess.
		const hidden: Object3D[] = admitted.map((entry) => entry.binding.mesh);
		const withMirror = mirror === null ? hidden : [...hidden, mirror.mesh];

		// The mirror draws itself hidden, then panes draw their reflected views.
		// The background resolve keeps the mirror: a pane in front of it transmits
		// the mirror's resolved image, not the world behind the mirror.
		let suppressedDue = false;
		if (mirrorView !== null && mirrorTarget !== null && mirrorBinding.current !== null) {
			suppressedDue =
				renderView(scene, mirrorView, mirrorTarget, mirrored, null, withMirror, inkLayer, signal) ||
				suppressedDue;
			mirrorBinding.current.radiance.setSource(mirrorTarget.target.texture);
		}
		for (const { view, target, part: only } of seenIn)
			suppressedDue =
				renderView(scene, view, target, mirrored, only, withMirror, inkLayer, signal) ||
				suppressedDue;

		let resolved: Target | null = null;
		if (admitted.length > 0) {
			resolved = ensureBackground(width, height);
			// The resolve uses its own camera instance. The renderer de-duplicates
			// shadow-map renders per camera and frame, so a resolve drawn from the
			// presenting camera would consume the map before the World draw and
			// leave the pane's own shadow out of it.
			const resolveView = camera.clone() as Camera;
			resolveView.layers.mask = camera.layers.mask;
			suppressedDue =
				renderView(scene, resolveView, resolved, part, behind, hidden, inkLayer, signal) ||
				suppressedDue;
			const resolution = new Vector2(width, height);
			for (const entry of admitted)
				entry.binding.occurrence.setSources(
					resolved.target.texture,
					entry.reflection.target.target.texture,
					resolution,
				);
		} else if (background !== null) {
			// No admitted pane needs a background this frame. Releasing it keeps
			// residency proportional to the work the frame actually did.
			background.target.dispose();
			background = null;
		}

		// A raster shadow-casting source cannot transmit a sheet. Say so where it
		// applies instead of presenting an opaque segment as transmission.
		if (receivers.rasterShadow)
			for (const entry of admitted) unsupported.push(`pane-raster-direct:${entry.pane.mesh.uuid}`);

		// A secondary pass sampled the previous map because it had to keep the
		// due one for the World draw. The World draw refreshes it just below; ask
		// for one more frame so the pane and mirror settle on the fresh map. An
		// on-demand Stage would otherwise hold the stale image until an unrelated
		// redraw.
		if (suppressedDue) requestFrame?.();

		// Release every target this frame did not use: a removed pane must not
		// leave a surface-sized float target resident.
		for (const [key, item] of [...reflections]) {
			if (used.has(key)) continue;
			item.target.dispose();
			reflections.delete(key);
		}

		const reflectionBytes = [...reflections.values()].reduce(
			(total, item) => total + item.target.width * item.target.height * 8,
			0,
		);
		stats = {
			panes: receivers.panes.length,
			admittedPanes: admitted.length,
			reflectedPanes: admitted.length,
			fallbackPanes: receivers.panes.length - admitted.length - unseen,
			mirror: mirror !== null && mirrorBinding.current !== null,
			offscreenPanes: offscreenPanes + unseen,
			offscreenMirror,
			passes: signal.passes,
			// Colour bytes only; each target also owns a depth buffer.
			backgroundBytes: resolved ? width * height * 8 : 0,
			reflectionBytes,
			size: [width, height],
			unsupported,
		};
		return signal.passes > 0;
	}

	return {
		prepare,
		stats: () => stats,
		receivers: () => lastReceivers,
		sources: () => ({
			background: background?.target ?? null,
			reflections: [...reflections.values()].map((item) => item.target),
			panes: [...paneBindings.values()].map((binding) => ({
				meshUuid: binding.mesh.uuid,
				reflection: reflectionOf.get(binding.mesh)?.target ?? null,
			})),
		}),
		dispose() {
			if (disposed) return;
			disposed = true;
			background?.target.dispose();
			background = null;
			for (const item of reflections.values()) item.target.dispose();
			reflections.clear();
			for (const binding of [...paneBindings.values()]) releasePane(binding);
			releaseMirror();
		},
	};
}
