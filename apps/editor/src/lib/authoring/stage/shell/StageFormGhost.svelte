<script lang="ts">
	/**
	 * One proposed native-form body, drawn by the one Stage Canvas.
	 *
	 * The ghost carries the same authored source the planner would install, so it
	 * is built by the same kernel and geometry adapter the accepted entity uses.
	 * A preview can therefore never be a different shape from its commit.
	 */
	import { T } from '@threlte/core';
	import { EdgesGeometry } from 'three';
	import type { SceneFormSource } from '@portfolio/project-model/scene';
	import { evaluateFormMesh, formEvaluationKey } from '$lib/content/form-evaluation';
	import { buildFormGeometry } from '$lib/render/entities/form-geometry';

	let {
		form,
		position,
		yaw,
		rotation,
		metersPerCssPixel = 0.01
	}: {
		form: SceneFormSource;
		position: readonly [number, number, number];
		yaw: number;
		rotation?: readonly [number, number, number];
		treatment?: 'subject' | 'proxy' | 'refused'; metersPerCssPixel?: number;
	} = $props();

	function ignoreRaycast(): void {}

	let leased: { readonly key: string; readonly geometry: ReturnType<typeof buildFormGeometry> } | null = null;
	/** Threlte takes a mutable tuple; the ghost contract stays readonly. */
	const at = $derived([position[0], position[1], position[2]] as [number, number, number]);
	const geometry = $derived.by(() => {
		const key = formEvaluationKey(form);
		if (leased !== null && leased.key === key) return leased.geometry;
		const mesh = evaluateFormMesh(form);
		leased = mesh === null
			? null
			: {
					key,
					geometry: buildFormGeometry(
						mesh,
						form.generator.kind === 'revolve' ? 'plan' : form.generator.plane
					)
				};
		return leased?.geometry ?? null;
	});
	const edges = $derived(geometry === null ? null : new EdgesGeometry(geometry, 30));
	$effect(() => {
		const current = edges;
		return () => current?.dispose();
	});

	$effect(() => {
		const current = geometry;
		return () => {
			if (leased !== null && leased.geometry === current) leased = null;
			current?.dispose();
		};
	});
</script>

{#if geometry}
	<T.Group position={at} rotation={rotation ? [...rotation] : [0, yaw, 0]}>
	{#if edges}
		<T.LineSegments geometry={edges} renderOrder={3} raycast={ignoreRaycast} oncreate={line => { line.computeLineDistances(); }}>
			<T.LineDashedMaterial fog={false} color={0x2a62d6} dashSize={metersPerCssPixel * 1.5} gapSize={metersPerCssPixel * 3} depthTest={true} depthWrite={false} toneMapped={false} />
		</T.LineSegments>
	{/if}
	</T.Group>
{/if}
