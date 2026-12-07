<script lang="ts">
	import { type Snippet } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import type { Vec3 } from '@portfolio/project-model/scene';
	import {
		bindingTargetKey,
		evaluateObjectDefinition,
		objectDefinitionBounds,
		type ObjectBinding,
		type ObjectBindingTarget,
		type ObjectComponent,
		type ObjectComponentPort,
	} from '@portfolio/project-model/scene-planning';
	import { addAssemblyPart, assemblyOf, assemblyPartOf, changeAssemblyPart, selectObjectPart } from './assembly-commands';
	import {
		makeBindingIndependent,
		makeRepeatMemberIndependent,
		setRepeatMemberSuppressed,
	} from './assembly-parametric-commands';
	import { acceptFormCommand } from './form-card-command';
	import { requestParametricFocus } from './parametric-session';
	import { SCENE_PARAMETERS_TASK, SCENE_REPEAT_TASK } from './scene-task-ids';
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
		const evaluated = evaluateObjectDefinition(assembly.definition);
		return { ...assembly, snapshot, part, evaluated };
	});
	let message = $state('');
	let busy = $state(false);
	const axisNames = ['X', 'Y', 'Z'] as const;
	const posPorts: readonly ObjectComponentPort[] = ['position-x', 'position-y', 'position-z'];
	const sizePorts: readonly ObjectComponentPort[] = ['size-x', 'size-y', 'size-z'];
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
		const source = current?.part?.source ?? null;
		if (current === null || source === null) return;
		void run(() => changeAssemblyPart(services, current.snapshot, current.root.id, source.id, 'revise', patch(source)));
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

	function bindingFor(componentId: string, port: ObjectComponentPort): ObjectBinding | undefined {
		const current = view;
		if (current === null) return undefined;
		const key = bindingTargetKey({ scope: 'component', componentId, family: 'form', port });
		return (current.definition.bindings ?? []).find((b) => bindingTargetKey(b.target) === key);
	}

	function openParameters(target?: ObjectBindingTarget) {
		requestParametricFocus({ kind: 'parameters', ...(target === undefined ? {} : { target }) });
		services.stage.openContributedTask(SCENE_PARAMETERS_TASK, 'scene');
	}

	function openRepeat(repeatId?: string, componentId?: string) {
		requestParametricFocus({
			kind: 'repeat',
			...(repeatId === undefined ? {} : { repeatId }),
			...(componentId === undefined ? {} : { componentId }),
		});
		services.stage.openContributedTask(SCENE_REPEAT_TASK, 'scene');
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
	{@const activeCount = current.evaluated.kind === 'evaluated' ? current.evaluated.activeComponents.length : current.definition.components.length}
	{@const studio = services.stage.postureScoped()}
	{#key JSON.stringify([current.root.id, current.part?.part.id])}
		<div class="assembly-fields">
			{#if current.part}
				{@const partInfo = current.part}
				{@const part = partInfo.part}
				{@const size = formSizeMeasurement(partInfo.form)}
				<p class="parent">
					<span>{partInfo.kind === 'repeat-member' ? `Repeated member of ${current.root.name}` : `Part of ${current.root.name}`}</span>
					<button type="button" onclick={() => selectObjectPart(services, current.root.id, null)}>Up to object</button>
				</p>

				{#if partInfo.kind === 'repeat-member'}
					<p class="note">Slot {(partInfo.ordinal ?? 0) + 1} · Driven by repeat template</p>
					<div class="fields" aria-label="Evaluated member position">
						{#each axisNames as axis, i}
							<div class="driven-cell"><span>Local {axis}</span><strong>{display(part.position[i]!)} m</strong></div>
						{/each}
					</div>
					<div class="fields" aria-label="Evaluated member dimensions">
						{#each size.handles as handle (handle.axis)}
							<div class="driven-cell"><span>{handle.label}</span><strong>{display(handle.dimension)} m</strong></div>
						{/each}
					</div>
					{#if studio}
						<div class="btn-row">
							<button type="button" disabled={busy} onclick={() => openRepeat(partInfo.repeatId, part.id)}>Edit repeat</button>
							<button type="button" disabled={busy} onclick={() => run(() => setRepeatMemberSuppressed(services, current.snapshot, current.root.id, partInfo.repeatId!, part.id, true))}>Suppress</button>
							<button type="button" disabled={busy} onclick={() => run(() => makeRepeatMemberIndependent(services, current.snapshot, current.root.id, partInfo.repeatId!, part.id))}>Make independent</button>
						</div>
					{/if}
				{:else}
					{@const hasAnyBinding = (current.definition.bindings ?? []).some((b) => b.target.scope === 'component' && b.target.componentId === part.id)}
					<div class="fields" aria-label="Part position in object frame">
						{#each axisNames as axis, i}
							{@const port = posPorts[i]!}
							{@const binding = bindingFor(part.id, port)}
							{#if binding}
								<div class="driven-cell">
									<span>Local {axis} (driven)</span>
									<strong>{display(part.position[i]!)} m</strong>
									{#if studio}
										<div class="mini-actions">
											<button type="button" onclick={() => openParameters(binding.target)}>Edit binding</button>
											<button type="button" disabled={busy} onclick={() => run(() => makeBindingIndependent(services, current.snapshot, current.root.id, binding.id))}>Make independent</button>
										</div>
									{/if}
								</div>
							{:else}
								<div class="field-wrap">
									{@render numberField(`Local ${axis} (m)`, part.position[i]!, (value) =>
										partEdit((entry) => ({ ...entry, position: withAxis(entry.position, i, value) })))}
									{#if studio}
										<button type="button" class="bind-link" onclick={() => openParameters({ scope: 'component', componentId: part.id, family: 'form', port })}>Bind…</button>
									{/if}
								</div>
							{/if}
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
							{@const port = sizePorts[handle.axis]!}
							{@const binding = bindingFor(part.id, port)}
							{#if binding}
								<div class="driven-cell">
									<span>{handle.label} (driven)</span>
									<strong>{display(handle.dimension)} m</strong>
									{#if studio}
										<div class="mini-actions">
											<button type="button" onclick={() => openParameters(binding.target)}>Edit binding</button>
											<button type="button" disabled={busy} onclick={() => run(() => makeBindingIndependent(services, current.snapshot, current.root.id, binding.id))}>Make independent</button>
										</div>
									{/if}
								</div>
							{:else}
								<div class="field-wrap">
									{@render numberField(`${handle.label} (m)`, handle.dimension, (value) =>
										partEdit((entry) => ({
											...entry,
											leaf: { ...entry.leaf, form: {
												...entry.leaf.form,
												scale: withAxis(entry.leaf.form.scale, handle.axis, value / handle.baseDimension),
											} },
										})))}
									{#if studio}
										<button type="button" class="bind-link" onclick={() => openParameters({ scope: 'component', componentId: part.id, family: 'form', port })}>Bind…</button>
									{/if}
								</div>
							{/if}
						{/each}
					</div>
					{#if studio}
						<div class="btn-row">
							<button type="button" disabled={busy || hasAnyBinding}
								title={hasAnyBinding ? 'Make bound ports independent before repeating this part.' : undefined}
								onclick={() => openRepeat(undefined, part.id)}>Repeat part</button>
							{#if hasAnyBinding}<span class="note">Make bound ports independent to repeat.</span>{/if}
						</div>
					{/if}
				{/if}
			{:else}
				<p>Whole object · {activeCount} {activeCount === 1 ? 'part' : 'parts'}</p>
				<div class="fields" aria-label="Whole object placement">
					{@render numberField('World X (m)', current.root.position[0], (value) => rootEdit('move-horizontal', 0, value))}
					{@render numberField('World Z (m)', current.root.position[2], (value) => rootEdit('move-horizontal', 2, value))}
					{@render numberField('Yaw (°)', current.root.rotation[1] * 180 / Math.PI, (value) => rootEdit('set-yaw', undefined, value))}
				</div>
				<div class="btn-row">
					<button type="button" disabled={busy} onclick={() => rootEdit('place-on-floor')}>Place on floor</button>
					{#if studio}
						<button type="button" disabled={busy} onclick={() => openParameters()}>Parameters ({(current.definition.parameters ?? []).length})</button>
						{#if (current.definition.repeats ?? []).length > 0}
							<button type="button" disabled={busy} onclick={() => openRepeat()}>Repeats ({current.definition.repeats!.length})</button>
						{/if}
					{/if}
				</div>
				{#if studio && (current.definition.parameters ?? []).length > 0}
					<div class="param-summary" aria-label="Object parameters">
						{#each current.definition.parameters ?? [] as param (param.id)}
							<button type="button" class="param-chip" onclick={() => openParameters()}>
								<span>{param.name}</span>
								<strong>{param.value}{param.type === 'length' ? ' m' : ''}</strong>
							</button>
						{/each}
					</div>
				{/if}
			{/if}
			{#if studio}
				<fieldset>
					<legend>Add part to {current.root.name}</legend>
					<button type="button" disabled={busy} onclick={() => run(() => addAssemblyPart(services, current.root.id, 'box'))}>Box</button>
					<button type="button" disabled={busy} onclick={() => run(() => addAssemblyPart(services, current.root.id, 'round'))}>Round</button>
					<button type="button" disabled={busy} onclick={() => run(() => addAssemblyPart(services, current.root.id, 'revolve'))}>Turned</button>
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
	.assembly-fields { display: grid; gap: 8px; padding: 8px 12px; }
	.fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
	label, legend, .note { color: var(--shell-ink-2); font-size: 11px; }
	label, .field-wrap, .driven-cell { display: grid; gap: 2px; min-width: 0; }
	.driven-cell { padding: 4px 6px; border: 1px dashed var(--shell-hairline); border-radius: 6px; font-size: 11px; }
	.mini-actions, .btn-row, .param-summary { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
	.bind-link { font-size: 10px; min-height: 22px; padding: 1px 6px; }
	.param-chip { display: flex; gap: 6px; font-size: 11px; }
	input, button { min-width: 0; min-height: 30px; border: 1px solid var(--shell-field-line); border-radius: 6px; background: var(--shell-field); color: var(--shell-ink); }
	input { width: 100%; padding: 0 6px; box-sizing: border-box; font: 12px var(--shell-mono); }
	button { padding: 4px 10px; font: inherit; cursor: pointer; }
	input:hover, button:hover { border-color: var(--shell-field-line-strong); }
	input:focus { background: var(--shell-field-focus); border-color: var(--shell-leaf); }
	button:disabled { opacity: 0.55; cursor: default; }
	fieldset { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; margin: 0; padding: 4px 0 0; border: 0; }
	.parent { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
	p { margin: 0; overflow-wrap: anywhere; }
	@media (pointer: coarse) { input, button { min-height: 44px; } }
</style>
