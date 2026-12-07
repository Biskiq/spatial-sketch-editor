<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import {
		bindingTargetKey,
		type ObjectAffineTerm,
		type ObjectBindingTarget,
		type ObjectComponentPort,
		type ObjectRepeatPort,
		type ObjectRepeatTemplatePort,
	} from '@portfolio/project-model/scene-planning';
	import {
		parametricSession,
		type ParametricSessionState,
	} from './parametric-session';

	let { services }: { services: StageAdapterServices } = $props();
	const session = parametricSession();
	let view = $state<ParametricSessionState | null>(session?.state() ?? null);
	let busy = $state(false);
	let message = $state('');

	function refresh() {
		view = session?.state() ?? null;
	}
	const unsubscribe = session?.subscribe(refresh);
	onDestroy(() => unsubscribe?.());

	type PortOption = { readonly key: string; readonly label: string; readonly target: ObjectBindingTarget };
	const portOptions = $derived.by((): readonly PortOption[] => {
		if (view === null) return [];
		const list: PortOption[] = [];
		const compPorts: readonly ObjectComponentPort[] = [
			'size-x', 'size-y', 'size-z', 'position-x', 'position-y', 'position-z',
		];
		for (const c of view.definition.components) {
			for (const port of compPorts) {
				const target: ObjectBindingTarget = {
					scope: 'component', componentId: c.id, family: 'form', port,
				};
				list.push({ key: bindingTargetKey(target), label: `${c.name} · ${port}`, target });
			}
		}
		const repPorts: readonly ObjectRepeatPort[] = ['origin-x', 'origin-y', 'origin-z', 'spacing', 'count'];
		const tplPorts: readonly ObjectRepeatTemplatePort[] = ['size-x', 'size-y', 'size-z'];
		for (const r of view.repeats) {
			for (const port of repPorts) {
				const target: ObjectBindingTarget = { scope: 'repeat', repeatId: r.id, port };
				list.push({ key: bindingTargetKey(target), label: `${r.name} · ${port}`, target });
			}
			for (const port of tplPorts) {
				const target: ObjectBindingTarget = {
					scope: 'repeat-template', repeatId: r.id, family: 'form', port,
				};
				list.push({ key: bindingTargetKey(target), label: `${r.name} template · ${port}`, target });
			}
		}
		return list;
	});

	let selectedPortKey = $state('');
	$effect(() => {
		if (view?.focusedTarget) {
			selectedPortKey = bindingTargetKey(view.focusedTarget);
		} else if (!selectedPortKey && portOptions.length > 0) {
			selectedPortKey = portOptions[0]!.key;
		}
	});

	function addBindingForSelectedPort() {
		if (session === null || view === null) return;
		const option = portOptions.find((o) => o.key === selectedPortKey);
		if (option === undefined) return;
		const isCount = option.target.scope === 'repeat' && option.target.port === 'count';
		if (isCount) {
			const intParam = view.parameters.find((p) => p.type === 'integer');
			if (intParam === undefined) {
				message = 'Add an integer Count parameter first.';
				return;
			}
			session.setBinding(option.target, { kind: 'integer-parameter', parameterId: intParam.id });
			message = '';
			return;
		}
		const lenParam = view.parameters.find((p) => p.type === 'length');
		session.setBinding(option.target, {
			kind: 'affine-length',
			constant: 0,
			terms: lenParam ? [{ parameterId: lenParam.id, coefficient: 1 }] : [],
		});
		message = '';
	}

	function updateTerm(
		target: ObjectBindingTarget,
		constant: number,
		terms: readonly ObjectAffineTerm[],
		index: number,
		patch: Partial<ObjectAffineTerm>,
	) {
		if (session === null) return;
		const next = terms.map((t, i) => (i === index ? { ...t, ...patch } : t));
		session.setBinding(target, { kind: 'affine-length', constant, terms: next });
	}

	async function onApply() {
		if (session === null || busy) return;
		busy = true;
		message = '';
		try {
			const outcome = await session.apply();
			if (outcome.kind === 'refused') {
				message = outcome.message;
			} else {
				services.stage.closeTask();
			}
		} finally {
			busy = false;
		}
	}

	function onDiscard() {
		session?.discard();
		services.stage.closeTask();
	}
</script>

{#if view}
	<div class="parametric-instrument" aria-label="Assembly Parameters">
		<header class="instrument-head">
			<strong>Parameters · {view.rootName}</strong>
			<span class="reach">Edit reach: whole assembly</span>
		</header>

		<section class="group">
			<div class="group-head">
				<h3>Parameters ({view.parameters.length}/16)</h3>
				<div class="btn-row">
					<button type="button" disabled={busy} onclick={() => session?.addParameter('length')}>+ Length (m)</button>
					<button type="button" disabled={busy} onclick={() => session?.addParameter('integer')}>+ Count</button>
				</div>
			</div>
			{#each view.parameters as param (param.id)}
				<div class="param-card">
					<div class="param-row">
						<input type="text" aria-label="Parameter name" value={param.name}
							onchange={(e) => session?.updateParameter(param.id, { name: e.currentTarget.value })} />
						<span class="unit">{param.type === 'length' ? 'm' : 'int'}</span>
						<input type="number" step={param.type === 'length' ? 'any' : '1'} aria-label={`${param.name} value`} value={param.value}
							onchange={(e) => {
								const raw = e.currentTarget.value.trim();
								session?.updateParameter(param.id, { value: raw === '' ? Number.NaN : Number(raw) });
							}} />
						<button type="button" aria-label={`Remove ${param.name}`} onclick={() => session?.removeParameter(param.id)}>Remove</button>
					</div>
					<div class="bounds-row">
						<label>Min ({param.type === 'length' ? 'm' : 'int'})
							<input type="number" step={param.type === 'length' ? 'any' : '1'} aria-label={`${param.name} min`} value={param.min}
								onchange={(e) => {
									const raw = e.currentTarget.value.trim();
									session?.updateParameter(param.id, { min: raw === '' ? Number.NaN : Number(raw) });
								}} />
						</label>
						<label>Max ({param.type === 'length' ? 'm' : 'int'})
							<input type="number" step={param.type === 'length' ? 'any' : '1'} aria-label={`${param.name} max`} value={param.max}
								onchange={(e) => {
									const raw = e.currentTarget.value.trim();
									session?.updateParameter(param.id, { max: raw === '' ? Number.NaN : Number(raw) });
								}} />
						</label>
					</div>
				</div>
			{:else}
				<p class="empty">No parameters yet.</p>
			{/each}
		</section>

		<section class="group">
			<h3>Bindings ({view.bindings.length}/128)</h3>
			{#if portOptions.length > 0}
				<div class="bind-add">
					<select aria-label="Target port" bind:value={selectedPortKey}>
						{#each portOptions as option (option.key)}
							<option value={option.key}>{option.label}</option>
						{/each}
					</select>
					<button type="button" disabled={busy} onclick={addBindingForSelectedPort}>Bind port</button>
				</div>
			{/if}
			{#each view.bindings as binding (binding.id)}
				{@const targetLabel = portOptions.find((o) => o.key === bindingTargetKey(binding.target))?.label ?? bindingTargetKey(binding.target)}
				<div class="binding-card">
					<div class="binding-head">
						<span>{targetLabel}</span>
						<button type="button" onclick={() => session?.removeBinding(binding.id)}>Remove</button>
					</div>
					{#if binding.expression.kind === 'integer-parameter'}
						<select aria-label="Count parameter" value={binding.expression.parameterId}
							onchange={(e) => session?.setBinding(binding.target, { kind: 'integer-parameter', parameterId: e.currentTarget.value })}>
							{#each view.parameters.filter((p) => p.type === 'integer') as p (p.id)}
								<option value={p.id}>{p.name}</option>
							{/each}
						</select>
					{:else}
						{@const expr = binding.expression}
						<div class="affine-row">
							<label>Offset (m)
								<input type="number" step="any" value={expr.constant}
									onchange={(e) => {
										const v = Number(e.currentTarget.value);
										if (Number.isFinite(v)) session?.setBinding(binding.target, { kind: 'affine-length', constant: v, terms: expr.terms });
									}} />
							</label>
							{#each expr.terms as term, i}
								<div class="term-row">
									<input type="number" step="any" aria-label="Coefficient" value={term.coefficient}
										onchange={(e) => {
											const v = Number(e.currentTarget.value);
											if (Number.isFinite(v)) updateTerm(binding.target, expr.constant, expr.terms, i, { coefficient: v });
										}} />
									<span>×</span>
									<select aria-label="Length parameter" value={term.parameterId}
										onchange={(e) => updateTerm(binding.target, expr.constant, expr.terms, i, { parameterId: e.currentTarget.value })}>
										{#each view.parameters.filter((p) => p.type === 'length') as p (p.id)}
											<option value={p.id}>{p.name}</option>
										{/each}
									</select>
									<button type="button" onclick={() => {
										session?.setBinding(binding.target, {
											kind: 'affine-length',
											constant: expr.constant,
											terms: expr.terms.filter((_, idx) => idx !== i),
										});
									}}>×</button>
								</div>
							{/each}
							{#if view.parameters.some((p) => p.type === 'length')}
								<button type="button" onclick={() => {
									const first = view!.parameters.find((p) => p.type === 'length' && !expr.terms.some((t) => t.parameterId === p.id));
									if (first) session?.setBinding(binding.target, {
										kind: 'affine-length',
										constant: expr.constant,
										terms: [...expr.terms, { parameterId: first.id, coefficient: 1 }],
									});
								}}>+ Term</button>
							{/if}
						</div>
					{/if}
				</div>
			{/each}
		</section>

		{#if view.refusal || message}
			<p class="refusal" role="alert">{view.refusal ?? message}</p>
		{/if}

		<footer class="actions">
			<button type="button" disabled={busy || !view.dirty || view.refusal !== null} onclick={onApply}>Apply</button>
			<button type="button" disabled={busy} onclick={onDiscard}>Discard</button>
		</footer>
	</div>
{/if}

<style>
	.parametric-instrument { display: grid; gap: 10px; padding: 10px 12px; font-size: 12px; }
	.instrument-head, .group-head, .binding-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
	.reach, .unit, .empty { color: var(--shell-ink-2); font-size: 11px; margin: 0; }
	.group { display: grid; gap: 6px; border-top: 1px solid var(--shell-hairline); padding-top: 8px; }
	.group h3 { margin: 0; font-size: 12px; }
	.param-card { display: grid; gap: 4px; padding: 6px; border: 1px solid var(--shell-hairline); border-radius: 6px; }
	.param-row, .term-row, .bind-add { display: flex; gap: 6px; align-items: center; }
	.bounds-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
	.bounds-row label { display: grid; gap: 2px; font-size: 11px; color: var(--shell-ink-2); }
	.param-row input[type='text'] { flex: 1; min-width: 0; }
	.param-row input[type='number'], .term-row input[type='number'] { width: 72px; }
	.binding-card { display: grid; gap: 6px; padding: 6px; border: 1px solid var(--shell-hairline); border-radius: 6px; }
	.affine-row { display: grid; gap: 4px; }
	.btn-row, .actions { display: flex; gap: 8px; flex-wrap: wrap; }
	.refusal { color: var(--shell-refuse); margin: 0; }
	input, select, button { min-height: 30px; border: 1px solid var(--shell-field-line); border-radius: 6px; background: var(--shell-field); color: var(--shell-ink); padding: 2px 6px; font: inherit; }
	button { cursor: pointer; padding: 4px 10px; }
	button:disabled { opacity: 0.55; cursor: default; }
	@media (pointer: coarse) { input, select, button { min-height: 44px; } }
</style>
