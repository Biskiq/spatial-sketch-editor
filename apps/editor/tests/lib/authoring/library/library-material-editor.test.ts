// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import LibraryMaterialEditor from '$lib/authoring/library/LibraryMaterialEditor.svelte';
import PrivateLibrarySaveButton from '$lib/authoring/library/PrivateLibrarySaveButton.svelte';
import type { MaterialId } from '$lib/types/materials';
import { mountWithProps, settle } from '../../../kit/dom';
import { buildFinishEditorFields } from '$lib/authoring/look/finish-editor.svelte';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { getMaterial, materialById } from '$lib/content/materials';

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const unmount of cleanups.splice(0)) unmount();
});

const editorFacts = materialTreatmentFacts((id: MaterialId) => (materialById.has(id) ? getMaterial(id).label : id));

describe('Material Editor draft actions', () => {
	function editor(status: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, entityKind: 'model' | null = null) {
		const callbacks = {
			onCommit: vi.fn(),
			onResetAll: vi.fn(),
			onApplyDraft: vi.fn(async () => true),
			onPaintDraft: vi.fn(),
			onCancelDraft: vi.fn(),
			onCompare: vi.fn()
		};
		const source = { base: { catalogue: 'wood-oak-veneer' as const } };
		const fields = buildFinishEditorFields({
			source,
			recipes: new Map(),
			palette: [],
			entityKind,
			facts: editorFacts,
			materialLabel: 'Oak Veneer',
			curated: false
		});
		const { target: host, unmount } = mountWithProps(LibraryMaterialEditor, {
			mode: 'draft',
			name: 'Lobby oak',
			baseLabel: getMaterial('wood-oak-veneer').label,
			finishKey: 'project:lobby',
			tileSource: null,
			originalSource: null,
			fields,
			source,
			recipes: new Map(),
			palette: [],
			facts: editorFacts,
			draftStatus: { canApply: true, changed: false, targetLabel: 'Chair', reason: null, canPaint: true, paintReason: null, ...status },
			previewing: false,
			...extra,
			...callbacks
		});
		cleanups.push(unmount);
		const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector(selector) as T | null;
		return { host, q, ...callbacks };
	}

	it('focuses close, exposes active controls, applies once and keeps Save unavailable', async () => {
		const fx = editor();
		expect(document.activeElement).toBe(fx.q('[data-material-editor-close]'));
		expect(fx.q('[data-material-editor-target]')?.textContent).toMatch(/Chair/);
		expect(fx.q<HTMLButtonElement>('[data-material-editor-save]')?.disabled).toBe(true);
		fx.q<HTMLButtonElement>('[data-material-editor-colour-mode="stained"]')?.click();
		expect(fx.onCommit).toHaveBeenCalledWith('colour', expect.any(Array));
		fx.q<HTMLButtonElement>('[data-material-editor-apply]')?.click();
		await settle();
		expect(fx.onApplyDraft).toHaveBeenCalledTimes(1);
		fx.q<HTMLButtonElement>('[data-material-editor-paint]')?.click();
		expect(fx.onPaintDraft).toHaveBeenCalledTimes(1);
	});

	it('Compare toggles when both original and live sources are available, and disables otherwise', () => {
		const original = { kind: 'catalogue', id: 'wood-oak-veneer' } as const;
		const drafted = { kind: 'catalogue', id: 'metal-brushed-steel' } as const;
		const fx = editor({ changed: true }, { tileSource: drafted, originalSource: original });
		const compare = fx.q<HTMLButtonElement>('[data-material-editor-compare]');
		expect(compare?.disabled).toBe(false);
		compare?.click();
		expect(fx.onCompare).toHaveBeenCalledWith(true);

		const noOrig = editor({ changed: true }, { tileSource: drafted, originalSource: null });
		expect(noOrig.q<HTMLButtonElement>('[data-material-editor-compare]')?.disabled).toBe(true);
	});

	it('shows a refusal in place, disables Apply, and cancels on Escape', () => {
		const fx = editor({ canApply: false, reason: 'Pick a surface.', canPaint: false });
		expect(fx.q<HTMLButtonElement>('[data-material-editor-apply]')?.disabled).toBe(true);
		expect(fx.q<HTMLButtonElement>('[data-material-editor-paint]')?.disabled).toBe(true);
		expect(fx.q('[data-material-editor-reason]')?.textContent).toMatch(/Pick a surface/);
		fx.q('[data-material-editor]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(fx.onCancelDraft).toHaveBeenCalledTimes(1);
	});

	it('P7 — a saved item selects Cutout or Glow and edits its normalized fields in draft', async () => {
		const onOptical = vi.fn();
		const optical = {
			profile: 'pbr-metallic-roughness/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ffffff',
			emissionStrength: 0,
			cutoutUnavailable: null
		};
		const fx = editor({}, { optical, onOptical });
		const family = fx.q<HTMLSelectElement>('[data-material-editor-optical-family]')!;
		family.value = 'pbr-glow/v1';
		family.dispatchEvent(new Event('change', { bubbles: true }));
		await settle();
		expect(onOptical).toHaveBeenCalledWith({
			profile: 'pbr-glow/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ffffff',
			emissionStrength: 0
		});
	});

	it('P7 — Cutout states why an imported model keeps the opaque route', () => {
		const optical = {
			profile: 'pbr-cutout/v1',
			alphaCutoff: 0.4,
			emissionColor: '#ffffff',
			emissionStrength: 0,
			cutoutUnavailable: 'Cutout needs a native surface; this imported model keeps the opaque route.'
		};
		const fx = editor({}, { optical, onOptical: vi.fn() });
		expect(fx.q<HTMLOptionElement>('option[value="pbr-cutout/v1"]')?.disabled).toBe(true);
		expect(fx.q('[data-material-editor-optical]')?.textContent).toMatch(/native surface/);
	});

	it('P7 — an assigned Finish exposes the same family selector and writes through the Card', async () => {
		const onOptical = vi.fn();
		const optical = {
			profile: 'pbr-glow/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ff7a36',
			emissionStrength: 0.7,
			cutoutUnavailable: null
		};
		const fx = editor({}, { mode: 'finish', optical, onOptical });
		const family = fx.q<HTMLSelectElement>('[data-material-editor-optical-family]')!;
		expect(family.value).toBe('pbr-glow/v1');
		family.value = 'pbr-cutout/v1';
		family.dispatchEvent(new Event('change', { bubbles: true }));
		await settle();
		expect(onOptical).toHaveBeenCalledWith({
			profile: 'pbr-cutout/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ff7a36',
			emissionStrength: 0.7
		});
	});

	it('P7 — an assigned Finish shows a refused optical write in place', () => {
		const optical = {
			profile: 'pbr-metallic-roughness/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ffffff',
			emissionStrength: 0,
			cutoutUnavailable: null,
			refusal: 'Bind an RGBA base-colour image: a cutout needs its alpha carrier.'
		};
		const fx = editor({}, { mode: 'finish', optical, onOptical: vi.fn() });
		expect(fx.q('[data-material-editor-optical-refusal]')?.textContent).toMatch(/RGBA base-colour/);
	});

	it('offers a model its UV sets and disables Metres with the reason, so no raw refusal is reachable', () => {
		const fx = editor({}, {}, 'model');
		const metres = fx.q<HTMLButtonElement>('[data-material-editor-mapping="surface"]');
		expect(metres?.disabled).toBe(true);
		expect(metres?.title).toMatch(/no metric basis/);
		metres?.click();
		expect(fx.onCommit).not.toHaveBeenCalled();
		expect(fx.q<HTMLButtonElement>('[data-material-editor-mapping="uv1"]')?.disabled).toBe(false);
	});
});

describe('PrivateLibrarySaveButton', () => {
	it('is unavailable without a save handler', () => {
		const { target, unmount } = mountWithProps(PrivateLibrarySaveButton, {});
		cleanups.push(unmount);
		expect(target.querySelector<HTMLButtonElement>('[data-finish-save-library]')?.disabled).toBe(true);
	});

	it('shows a failure in place and retries from the same control', async () => {
		const save = vi
			.fn()
			.mockResolvedValueOnce({ ok: false, message: 'My library is offline. Try again.' })
			.mockResolvedValueOnce({ ok: true, message: 'Saved' });
		const { target, unmount } = mountWithProps(PrivateLibrarySaveButton, { save });
		cleanups.push(unmount);
		const button = target.querySelector<HTMLButtonElement>('[data-finish-save-library]')!;
		button.click();
		await settle();
		expect(save).toHaveBeenCalledTimes(1);
		expect(button.title).toMatch(/offline/);
		expect(button.disabled).toBe(false);
		button.click();
		await settle();
		expect(save).toHaveBeenCalledTimes(2);
		expect(button.title).not.toMatch(/offline/);
	});
});
