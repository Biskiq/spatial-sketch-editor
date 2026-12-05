<script lang="ts">
	import { type Snippet } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import type { Vec3 } from '@portfolio/project-model/scene';
	import { objectDefinitionBounds, type ObjectComponent } from '@portfolio/project-model/scene-planning';
	import { addAssemblyPart, assemblyOf, assemblyPartOf, changeAssemblyPart, selectObjectPart } from './assembly-commands';
	import { acceptFormCommand } from './form-card-command';
	import { formSizeMeasurement } from './shape/form-size';

	let { services, footer, secondary, more }: {
		services: StageAdapterServices;
		footer?: Snippet;
		secondary?: Snippet<[Snippet?]>;
		more?: Snippet<[Snippet?]>;
	} = $props();

	let signal = $state(0);
	$effect(() => services.stage.onAdaptersChanged(() => { signal += 1; }));
	const view = $derived.by(() => {
		void signal;
		const snapshot = services.stage.snapshot();
		const primary = services.stage.selectionState().primary;
		if (primary === null || primary.domain !== 'scene' || primary.subject.kind !== 'entity') return null;
		const assembly = assemblyOf(snapshot, primary.subject.id);
		if (assembly === null) return null;
		const part = primary.componentId === null ? null : assemblyPartOf(snapshot, assembly.root.id, primary.componentId);
		return { ...assembly, snapshot, part };
	});
	let message = $state('');
	let busy = $state(false);
	const axisNames = ['X', 'Y', 'Z'] as const;
	const rotations = ['Pitch', 'Yaw', 'Roll'] as const;

	async function run(command: () => Promise<{ kind: string; message?: string }>) {
		if (busy) return;
		busy = true;
		message = '';
		try {
			const result = await command();
			if (result.kind === 'refused') message = result.message ?? 'The edit was refused.';
			signal += 1;
		} catch (error) {
			message = error instanceof Error ? error.message : 'The edit failed.';
		} finally {
			busy = false;
		}
	}

	function partEdit(patch: (part: ObjectComponent) => ObjectComponent) {
		const current = view;
		if (current?.part === null || current === null) return;
		const part = current.part.part;
		void run(() => changeAssemblyPart(services, current.snapshot, current.root.id, part.id, 'revise', patch(part)));
	}

	function withAxis(vector: Vec3, axis: number, value: number): Vec3 {
		const result: Vec3 = [...vector];
		result[axis] = value;
		return result;
	}

	function rootEdit(action: 'move-horizontal' | 'set-yaw' | 'place-on-floor', axis?: number, value?: number) {
		const current = view;
		if (current === null) return;
		const { root, definition, snapshot } = current;
		const frame = { origin: [0, 0, 0], yaw: 0 };
		const frameReference = { version: 1, kind: 'project-world' };
		const common = { entityId: root.id, frame, frameReference };
		const worldXZ = [axis === 0 ? value ?? root.position[0] : root.position[0], axis === 2 ? value ?? root.position[2] : root.position[2]];
		void run(() => acceptFormCommand(services, snapshot, root.id, action, action === 'set-yaw'
			? { ...common, yaw: (value ?? 0) * Math.PI / 180 }
			: { ...common, worldXZ, contactMinY: objectDefinitionBounds(definition).min[1] },
		));
	}

	function submitNumber(event: KeyboardEvent, accepted: number, action: (value: number) => void) {
		const field = event.currentTarget as HTMLInputElement;
		if (event.key === 'Escape' && field.value !== String(accepted)) {
			event.stopPropagation();
			field.value = String(accepted);
		}
		if (event.key !== 'Enter') return;
		event.preventDefault();
		const value = field.value === '' ? NaN : Number(field.value);
		if (Number.isFinite(value) && value !== accepted) action(value);
		else if (!Number.isFinite(value)) message = 'Enter a finite number.';
	}

	function display(value: number) { return Number(value.toFixed(4)); }
</script>

{#snippet numberField(label: string, value: number, action: (value: number) => void)}
	<label>
		<span>{label}</span>
		<input type="number" step="any" value={display(value)} disabled={busy}
			onkeydown={(event) => submitNumber(event, display(value), action)}
			onblur={(event) => { event.currentTarget.value = String(display(value)); }} />
	</label>
{/snippet}

{#if view}
	{@const current = view}
	{#key JSON.stringify([current.root.id, current.part?.part.id])}
		<div class="assembly-fields">
			{#if current.part}
				{@const part = current.part.part}
				{@const size = formSizeMeasurement(current.part.form)}
				<p class="parent">Part of {current.root.name} <button type="button" onclick={() => selectObjectPart(services, current.root.id, null)}>Up to object</button></p>
				<div class="fields" aria-label="Part position in object frame">
					{#each axisNames as axis, i}
						{@render numberField(`Local ${axis} (m)`, part.position[i]!, (value) =>
							partEdit((entry) => ({ ...entry, position: withAxis(entry.position, i, value) })))}
					{/each}
				</div>
				<div class="fields" aria-label="Part rotation in object frame">
					{#each rotations as axis, i}
						{@render numberField(`${axis} (°)`, part.rotation[i]! * 180 / Math.PI, (value) =>
							partEdit((entry) => ({ ...entry, rotation: withAxis(entry.rotation, i, value * Math.PI / 180) })))}
					{/each}
				</div>
				<div class="fields" aria-label="Part dimensions">
					{#each size.handles as handle (handle.axis)}
						{@render numberField(`${handle.label} (m)`, handle.dimension, (value) =>
							partEdit((entry) => ({
								...entry,
								leaf: { ...entry.leaf, form: {
									...entry.leaf.form,
									scale: withAxis(entry.leaf.form.scale, handle.axis, value / handle.baseDimension),
								} },
							})))}
					{/each}
				</div>
			{:else}
				<p>Whole object · {current.definition.components.length} {current.definition.components.length === 1 ? 'part' : 'parts'}</p>
				<div class="fields" aria-label="Whole object placement">
					{@render numberField('World X (m)', current.root.position[0], (value) => rootEdit('move-horizontal', 0, value))}
					{@render numberField('World Z (m)', current.root.position[2], (value) => rootEdit('move-horizontal', 2, value))}
					{@render numberField('Yaw (°)', current.root.rotation[1] * 180 / Math.PI, (value) => rootEdit('set-yaw', undefined, value))}
				</div>
				<button type="button" disabled={busy} onclick={() => rootEdit('place-on-floor')}>Place on floor</button>
			{/if}
			{#if services.stage.postureScoped()}
				<fieldset>
					<legend>Add part to {current.root.name}</legend>
					<button type="button" disabled={busy} onclick={() => run(() => addAssemblyPart(services, current.root.id, 'box'))}>Box</button>
					<button type="button" disabled={busy} onclick={() => run(() => addAssemblyPart(services, current.root.id, 'round'))}>Round</button>
				</fieldset>
			{/if}
			{#if message}<p role="status">{message}</p>{/if}
		</div>
	{/key}
{/if}
{@render footer?.()}
{@render secondary?.()}
{@render more?.()}

<style>
	.assembly-fields {
		display: grid;
		gap: 8px;
		padding: 8px 12px;
	}
	.fields {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 6px;
	}
	label, legend {
		color: var(--shell-ink-2);
		font-size: 11px;
	}
	label {
		display: grid;
		gap: 2px;
	}
	input, button {
		min-width: 0;
		min-height: 30px;
		border: 1px solid var(--shell-field-line);
		border-radius: 6px;
		background: var(--shell-field);
		color: var(--shell-ink);
	}
	input {
		width: 100%;
		padding: 0 6px;
		box-sizing: border-box;
		font: 12px var(--shell-mono);
	}
	button {
		padding: 4px 10px;
		font: inherit;
		cursor: pointer;
	}
	input:hover, button:hover {
		border-color: var(--shell-field-line-strong);
	}
	input:focus {
		background: var(--shell-field-focus);
		border-color: var(--shell-leaf);
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
		margin: 0;
		padding: 4px 0 0;
		border: 0;
	}
	.parent {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
	}
	p { margin: 0; overflow-wrap: anywhere; }
	@media (pointer: coarse) {
		input, button { min-height: 44px; }
	}
</style>
