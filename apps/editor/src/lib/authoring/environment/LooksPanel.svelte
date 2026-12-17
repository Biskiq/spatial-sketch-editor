<script lang="ts">
	import type { LookAuthoring } from '../look/look-authoring.svelte';
	import { isArchitecturalPresentation } from '../look/presentation-choice';
	import {
		SCENE_PRESENTATION_APERTURE_MAX,
		SCENE_PRESENTATION_APERTURE_MIN,
		SCENE_PRESENTATION_FOCUS_METERS_MAX,
		SCENE_PRESENTATION_FOCUS_METERS_MIN,
		SCENE_PRESENTATION_HALO_MAX,
		SCENE_PRESENTATION_HALO_MIN,
		SCENE_PRESENTATION_LOOK_SCALE_MAX,
		SCENE_PRESENTATION_LOOK_SCALE_MIN,
		SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX,
		SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN
	} from '@portfolio/project-model/units';

	let { look }: { look: LookAuthoring } = $props();

	const treatment = $derived(look.treatment);
	const plan = $derived(look.adoptionPlan);
	const preview = $derived(look.adoptionPreview);
	const palette = $derived(look.palette);
	const busied = $derived(look.busy);

	const reading = $derived(
		treatment === undefined
			? 'Natural keeps every Finish exactly as authored.'
			: treatment === 'clay'
				? 'Clay draws one matte clay surface over the whole World.'
				: 'Flat colour keeps each Finish’s own colour and removes its maps.'
	);

	const lookPaletteHint = $derived(
		palette.length === 0 && look.activeLook !== null && look.activeLook.palette.length > 0
			? `This Look brings ${look.activeLook.palette.map((entry) => entry.name).join(', ')}.`
			: null
	);

	const skipped = $derived.by(() => {
		const counts = preview?.skipped;
		if (counts === undefined) return null;
		const parts: string[] = [];
		if (counts.imageTints > 0) parts.push(`${counts.imageTints} image-tinted`);
		if (counts.inherited > 0) parts.push(`${counts.inherited} already following`);
		return parts.length === 0 ? null : `${parts.join(' · ')} left as they are`;
	});

	function chooseTreatment(next: 'natural' | 'flat-colour' | 'clay'): void {
		void look.setTreatment(next);
	}

	const presentation = $derived(look.presentation);
	const miniature = $derived(presentation?.kind === 'miniature' ? presentation : null);
	const architectural = $derived(isArchitecturalPresentation(presentation));
	const presentationReading = $derived(
		presentation === null
			? 'Physical: the World shows its own shading. Every Finish, light and optical product is untouched.'
			: presentation.kind === 'illustrated'
				? 'Illustrated is a printed plate: hatch marks on the real surfaces, ink at creases and openings. Presentation only.'
				: presentation.kind === 'painterly'
					? 'Painterly is a painted sketch: soft pigment dabs with a warm/cool temperature. Presentation only.'
					: architectural
						? 'Architectural: look-scale 1 with zero aperture is exact blur identity. Materials, geometry and Camera framing are untouched.'
						: 'Miniature: a virtual thin lens blurs by depth while Camera framing stays in world metres. Presentation only.'
	);
	function numberFrom(event: Event, fallback: number): number {
		const value = Number((event.currentTarget as HTMLInputElement).value);
		return Number.isFinite(value) ? value : fallback;
	}
	function setLookScale(event: Event): void {
		if (miniature === null) return;
		void look.updateMiniature({ lookScale: numberFrom(event, miniature.lookScale) });
	}
	function setAperture(event: Event): void {
		if (miniature === null) return;
		void look.updateMiniature({ aperture: numberFrom(event, miniature.aperture ?? 0) });
	}
	function setHalo(event: Event): void {
		if (miniature === null) return;
		void look.updateMiniature({ halo: numberFrom(event, miniature.halo) });
	}
	function setFocus(event: Event): void {
		if (miniature === null) return;
		const input = event.currentTarget as HTMLInputElement;
		const raw = input.value.trim();
		if (raw === '') {
			void look.updateMiniature({ focusMeters: undefined });
			return;
		}
		const value = Number(raw);
		if (
			Number.isFinite(value) &&
			value >= SCENE_PRESENTATION_FOCUS_METERS_MIN &&
			value <= SCENE_PRESENTATION_FOCUS_METERS_MAX
		) {
			void look.updateMiniature({ focusMeters: value });
			return;
		}
		// A rejected typed value must not stay visible as if it were committed.
		input.value = miniature.focusMeters === undefined ? '' : String(miniature.focusMeters);
	}
	function setSourceScale(event: Event): void {
		if (miniature === null) return;
		const value = numberFrom(event, miniature.sourceAngularScale?.scale ?? 1.5);
		if (
			value >= SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN &&
			value <= SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX
		) {
			void look.updateMiniature({ sourceAngularScale: { kind: 'artistic', scale: value } });
		}
	}
	function toggleArtisticSource(event: Event): void {
		if (miniature === null) return;
		void look.updateMiniature({
			sourceAngularScale: (event.currentTarget as HTMLInputElement).checked
				? { kind: 'artistic', scale: 1.5 }
				: undefined
		});
	}
</script>

<div class="looks">
	<div class="tiles" role="group" aria-label="Looks">
		{#each look.looks as entry, index (entry.id)}
			<button type="button" class="look" aria-pressed={look.activeLook?.id === entry.id}
				data-sky-initial-focus={index === 0 ? '' : undefined}
				disabled={busied} onclick={() => void look.applyLook(entry.id)}>
				<i aria-hidden="true" style:background={entry.id === 'riso'
					? 'linear-gradient(#f4d35e, #3d5a80)'
					: 'linear-gradient(#e6e2da, #d4cec2)'}></i>
				<strong>{entry.label}</strong>
				<small>{entry.summary}</small>
			</button>
		{/each}
	</div>

	<p class="hint">A Look sets the Sky and Treatment. Finishes keep their colours until you adopt the palette.</p>

	<div class="row">
		<span>Treatment</span>
		<div class="segmented" role="group" aria-label="Treatment">
			<button type="button" aria-pressed={treatment === undefined} disabled={busied}
				onclick={() => chooseTreatment('natural')}>Natural</button>
			<button type="button" aria-pressed={treatment === 'flat-colour'} disabled={busied}
				onclick={() => chooseTreatment('flat-colour')}>Flat colour</button>
			<button type="button" aria-pressed={treatment === 'clay'} disabled={busied}
				onclick={() => chooseTreatment('clay')}>Clay</button>
		</div>
	</div>
	<p class="reading">{reading}</p>

	<div class="row">
		<span>Presentation</span>
		<div class="segmented" role="group" aria-label="Presentation">
			<button type="button" aria-pressed={presentation === null} disabled={busied}
				onclick={() => void look.setPresentation('physical')}>Physical</button>
			<button type="button" aria-pressed={architectural} disabled={busied}
				onclick={() => void look.setPresentation('architectural')}>Architectural</button>
			<button type="button" aria-pressed={miniature !== null && !architectural} disabled={busied}
				onclick={() => void look.setPresentation('miniature')}>Miniature</button>
			<button type="button" aria-pressed={presentation?.kind === 'illustrated'} disabled={busied}
				onclick={() => void look.setPresentation('illustrated')}>Illustrated</button>
			<button type="button" aria-pressed={presentation?.kind === 'painterly'} disabled={busied}
				onclick={() => void look.setPresentation('painterly')}>Painterly</button>
		</div>
	</div>
	<p class="reading" data-style-reading>{presentationReading}</p>

	{#if miniature !== null}
		<section class="miniature" aria-label="Miniature lens">
			<label class="control">
				<span>Look scale <output>{miniature.lookScale.toFixed(3)}</output></span>
				<input type="range" min={SCENE_PRESENTATION_LOOK_SCALE_MIN} max={SCENE_PRESENTATION_LOOK_SCALE_MAX} step="0.005"
					value={miniature.lookScale} disabled={busied} onchange={setLookScale} />
			</label>
			<label class="control">
				<span>Aperture f/<output>{(miniature.aperture ?? 0).toFixed(1)}</output></span>
				<input type="range" min={SCENE_PRESENTATION_APERTURE_MIN} max={SCENE_PRESENTATION_APERTURE_MAX} step="0.1"
					value={miniature.aperture ?? 0} disabled={busied} onchange={setAperture} />
			</label>
			<p class="hint">Aperture 0 is exact sharp identity. The preview blur radius is clamped at 12 px.</p>
			<label class="control">
				<span>Focus distance (m, blank = Camera target)</span>
				<input type="number" min={SCENE_PRESENTATION_FOCUS_METERS_MIN} max={SCENE_PRESENTATION_FOCUS_METERS_MAX} step="0.05"
					value={miniature.focusMeters ?? ''} disabled={busied} onchange={setFocus} />
			</label>
			<label class="control">
				<span>Highlight halo <output>{miniature.halo.toFixed(2)}</output></span>
				<input type="range" min={SCENE_PRESENTATION_HALO_MIN} max={SCENE_PRESENTATION_HALO_MAX} step="0.01"
					value={miniature.halo} disabled={busied} onchange={setHalo} />
			</label>
			<label class="check">
				<input type="checkbox" checked={miniature.sourceAngularScale !== undefined}
					disabled={busied} onchange={toggleArtisticSource} />
				<span>Artistic source angular size</span>
			</label>
			{#if miniature.sourceAngularScale !== undefined}
				<label class="control">
					<span>Area source scale <output>{miniature.sourceAngularScale.scale.toFixed(2)}×</output></span>
					<input type="range" min={SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN} max={SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX} step="0.05"
						value={miniature.sourceAngularScale.scale} disabled={busied} onchange={setSourceScale} />
				</label>
				<p class="hint">Artistic only: changes the raster source rectangle and keeps total flux and physical calibration values.</p>
			{/if}
		</section>
	{/if}

	{#if look.previousEnvironment !== null}
		<button type="button" class="previous" disabled={busied} onclick={() => void look.restorePrevious()}>
			Previous
		</button>
	{/if}

	<section class="palette" aria-label="Palette">
		{#if palette.length === 0}
			<strong>No palette yet</strong>
			<p class="hint">A Look can seed a World palette. Every Finish keeps its literal colour until you adopt it.</p>
			{#if lookPaletteHint !== null}<p class="hint">{lookPaletteHint}</p>{/if}
		{:else}
			<strong>Palette · {palette.map((slot) => slot.name).join(', ')}</strong>
			{#if preview !== null}
				<div class="adoption" aria-label="Palette adoption preview">
					{#each preview.rows as row (row.color)}
						<div class="adopt-row">
							<i aria-hidden="true" style:background={row.color}></i>
							<span>{row.color} → {row.slotName}</span>
							<small>{row.finishes} {row.finishes === 1 ? 'Finish' : 'Finishes'} · {row.objects} {row.objects === 1 ? 'object' : 'objects'}</small>
						</div>
					{/each}
					{#if skipped !== null}<p class="hint">{skipped}</p>{/if}
					<div class="actions">
						<button type="button" class="primary" disabled={busied} onclick={() => void look.adoptPalette()}>Adopt</button>
						<button type="button" disabled={busied} onclick={look.cancelAdoption}>Cancel</button>
					</div>
				</div>
			{:else if plan !== null && plan.rows.length > 0}
				<p class="hint">{plan.rows.length} literal {plan.rows.length === 1 ? 'colour' : 'colours'} can follow this palette.</p>
				<button type="button" disabled={busied} onclick={look.beginAdoption}>Adopt palette…</button>
			{:else}
				<p class="hint">Every Finish already follows the palette.</p>
			{/if}
		{/if}
	</section>
</div>

<style>
	.looks { display: grid; gap: 8px; }
	.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.look { display: grid; grid-template-columns: 34px 1fr; gap: 2px 8px; align-items: center; text-align: left; padding: 5px; background: transparent; border: 1px solid var(--shell-hairline); border-radius: 6px; color: inherit; }
	.look[aria-pressed=true] { border-color: var(--shell-forest); box-shadow: inset 0 0 0 1px var(--shell-forest); }
	.look i { grid-row: span 2; width: 34px; height: 34px; border-radius: 4px; }
	.look strong { font-size: 12px; }
	.look small { font-size: 10px; color: var(--shell-ink-2); line-height: 1.25; }
	.hint, .reading { margin: 0; color: var(--shell-ink-2); font-size: 11px; line-height: 1.4; }
	.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
	.row > span { font-size: 12px; }
	.segmented { display: flex; border: 1px solid var(--shell-hairline); border-radius: 5px; overflow: hidden; }
	.segmented { flex-wrap: wrap; }
	.segmented button { padding: 3px 6px; border: 0; background: transparent; color: inherit; font: 11px var(--shell-sans); }
	.miniature { display: grid; gap: 6px; border-top: 1px solid var(--shell-hairline); padding-top: 8px; }
	.control { display: grid; gap: 2px; font-size: 11px; }
	.control span { display: flex; justify-content: space-between; gap: 8px; }
	.control output { font: 10px var(--shell-mono); color: var(--shell-ink-2); }
	.control input[type=range], .control input[type=number] { width: 100%; }
	.check { display: flex; align-items: center; gap: 6px; font-size: 11px; }
	.segmented button + button { border-left: 1px solid var(--shell-hairline); }
	.segmented button[aria-pressed=true] { background: var(--shell-forest); color: var(--shell-surface-raised); }
	.previous { justify-self: start; padding: 3px 8px; border: 1px solid var(--shell-hairline); border-radius: 5px; background: transparent; color: var(--shell-forest); font: 11px var(--shell-sans); }
	.palette { display: grid; gap: 6px; border-top: 1px solid var(--shell-hairline); padding-top: 8px; }
	.palette strong { font-size: 12px; }
	.adoption { display: grid; gap: 4px; }
	.adopt-row { display: grid; grid-template-columns: 14px 1fr; gap: 0 6px; align-items: center; font-size: 11px; }
	.adopt-row i { width: 14px; height: 14px; border-radius: 3px; grid-row: span 2; }
	.adopt-row small { color: var(--shell-ink-2); font: 10px var(--shell-mono); }
	.actions { display: flex; gap: 6px; }
	button:disabled { opacity: .5; }
	.primary { border-color: var(--shell-forest); }
</style>
