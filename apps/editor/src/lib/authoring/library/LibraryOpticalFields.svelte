<script lang="ts">
	/**
	 * T2 P7 — the saved Finish's optical family.
	 *
	 * A family's fields are recipe grammar, not sparse overrides, so they live in
	 * the portable draft beside the ordinary override edits. Selecting a family or
	 * changing a value only updates that draft: the preview, Save as new and Apply
	 * all read the same composed recipe, and nothing reaches the project until the
	 * creator acts. The normalized values match the one owning reader:
	 * `alphaCutoff` in (0, 1], `emissionColor` a canonical sRGB hex and
	 * `emissionStrength` in [0, 1].
	 */
	import {
		MATERIAL_CUTOUT_PROFILE,
		MATERIAL_GLOW_PROFILE,
		MATERIAL_PROFILE,
	} from '@portfolio/project-model/materials';
	import type { LibraryOpticalEdit } from '@portfolio/project-model/library';

	let {
		profile,
		alphaCutoff,
		emissionColor,
		emissionStrength,
		cutoutUnavailable = null,
		refusal = null,
		onChange
	}: {
		profile: string;
		alphaCutoff: number;
		emissionColor: string;
		emissionStrength: number;
		/** Why Cutout cannot be drawn on the current target, or null. */
		cutoutUnavailable?: string | null;
		/** A write refusal for the selected family, or null. */
		refusal?: string | null;
		onChange: (next: LibraryOpticalEdit) => void;
	} = $props();

	const FAMILIES = [
		{ id: MATERIAL_PROFILE, label: 'Opaque' },
		{ id: MATERIAL_CUTOUT_PROFILE, label: 'Cutout' },
		{ id: MATERIAL_GLOW_PROFILE, label: 'Glow' }
	] as const;

	function current(): LibraryOpticalEdit {
		return {
			profile,
			alphaCutoff,
			emissionColor: emissionColor.toLowerCase(),
			emissionStrength
		};
	}

	function chooseFamily(value: string): void {
		onChange({ ...current(), profile: value });
	}

	function commitCutoff(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const value = Number(input.value);
		// The reader's admitted range is (0, 1]; keep the field inside it instead
		// of handing the composition a value it must refuse.
		if (!Number.isFinite(value) || value <= 0 || value > 1) {
			input.value = String(alphaCutoff);
			return;
		}
		onChange({ ...current(), alphaCutoff: value });
	}

	function commitColour(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const value = input.value.toLowerCase();
		if (!/^#[0-9a-f]{6}$/.test(value)) {
			input.value = emissionColor;
			return;
		}
		onChange({ ...current(), emissionColor: value });
	}

	function commitStrength(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		const value = Number(input.value);
		if (!Number.isFinite(value) || value < 0 || value > 1) {
			input.value = String(emissionStrength);
			return;
		}
		onChange({ ...current(), emissionStrength: value });
	}
</script>

<div class="edf optical" data-material-editor-optical>
	<span class="efl" aria-hidden="true">Optical</span>
	<div class="efv">
		<label class="numf">
			<span>Family</span>
			<select
				class="fld"
				aria-label="Optical family"
				data-material-editor-optical-family
				value={profile}
				onchange={(event) => chooseFamily(event.currentTarget.value)}
			>
				{#each FAMILIES as family (family.id)}
					<option
						value={family.id}
						disabled={family.id === MATERIAL_CUTOUT_PROFILE && cutoutUnavailable !== null}
					>
						{family.label}
					</option>
				{/each}
			</select>
		</label>

		{#if profile === MATERIAL_CUTOUT_PROFILE}
			<label class="numf">
				<span>Cutoff</span>
				<input
					class="fld mono"
					type="number"
					inputmode="decimal"
					min="0.01"
					max="1"
					step="0.01"
					aria-label="Alpha cutoff"
					data-material-editor-optical-cutoff
					value={alphaCutoff}
					onchange={commitCutoff}
				/>
			</label>
			<span class="note-sm">
				Covered when the base-colour image's alpha is at or above the cutoff. The same
				threshold drives colour, depth and shadow.
			</span>
			{#if cutoutUnavailable !== null}
				<p class="field-err" role="alert">{cutoutUnavailable}</p>
			{/if}
		{/if}

		{#if refusal !== null}
			<p class="field-err" role="alert" data-material-editor-optical-refusal>{refusal}</p>
		{/if}

		{#if profile === MATERIAL_GLOW_PROFILE}
			<label class="numf">
				<span>Colour</span>
				<input
					class="fld colour"
					type="color"
					aria-label="Emission colour"
					data-material-editor-optical-colour
					value={emissionColor}
					onchange={commitColour}
				/>
			</label>
			<label class="numf">
				<span>Strength</span>
				<input
					class="fld mono"
					type="number"
					inputmode="decimal"
					min="0"
					max="1"
					step="0.01"
					aria-label="Emission strength"
					data-material-editor-optical-strength
					value={emissionStrength}
					onchange={commitStrength}
				/>
			</label>
			<span class="note-sm">
				Natural uses the declared emission; Flat and Clay clear it. No extra light,
				bloom or texture slot is added.
			</span>
		{/if}
	</div>
</div>

<style>
	.edf {
		display: grid;
		grid-template-columns: 96px minmax(0, 1fr);
		gap: 10px;
		padding: 10px 12px;
		border-bottom: 1px solid var(--shell-line);
		align-items: start;
	}
	.efl {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--shell-ink-2);
		padding-top: 5px;
	}
	.efv {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.numf {
		display: grid;
		grid-template-columns: 72px minmax(0, 1fr);
		align-items: center;
		gap: 8px;
	}
	.numf span {
		font-size: 11.5px;
		color: var(--shell-ink-3);
		white-space: nowrap;
	}
	.fld {
		height: 26px;
		border-radius: 6px;
		border: 1px solid var(--shell-line);
		background: var(--shell-field);
		color: inherit;
		font: inherit;
		padding: 0 6px;
		box-sizing: border-box;
		width: 100%;
	}
	.fld.colour {
		padding: 2px;
	}
	.mono {
		font-variant-numeric: tabular-nums;
	}
	.note-sm {
		font-size: 11px;
		line-height: 1.45;
		color: var(--shell-ink-3);
		margin: 0;
	}
	.field-err {
		margin: 0;
		font-size: 11px;
		color: var(--shell-danger, #a33);
	}
</style>
