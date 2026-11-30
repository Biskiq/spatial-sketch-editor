// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import MaterialImportSheet from '$lib/authoring/library/MaterialImportSheet.svelte';
import ImportSheetHost from './fixtures/ImportSheetHost.svelte';
import { createMaterialImportSession } from '$lib/authoring/library/material-import.svelte';
import { createAppearanceImportSession } from '$lib/authoring/look/appearance/import-session.svelte';
import { createMaterialProofRegistry } from '$lib/authoring/material-proof';
import type { FinishAuthoring } from '$lib/authoring/look/finish-authoring.svelte';
import { mountWithProps, settle } from '../../../kit/dom';

/** Minimal valid 1x1 RGB PNG. */
const TINY_PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
	0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00,
	0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
	0xae, 0x42, 0x60, 0x82
]);
/** Minimal valid 2x2 RGB PNG, so a set can mix pixel dimensions. */
const TINY_PNG_2X2 = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00, 0x00, 0xfd, 0xd4, 0x9a, 0x73,
	0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x40, 0x06, 0x00, 0x00,
	0x0e, 0x00, 0x01, 0xa9, 0x91, 0x73, 0xb1, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
	0xae, 0x42, 0x60, 0x82
]);
const png = (name: string, bytes = TINY_PNG) => new File([bytes], name, { type: 'image/png' });

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An editor body with an Index lane (holding the invoker), a Stage and a sheet slot. */
function editorBody() {
	const body = document.createElement('div');
	body.innerHTML = `
		<nav data-index><button data-invoker>Import…</button><input data-index-search /></nav>
		<div data-stage tabindex="0"></div>
		<div data-live aria-live="polite"></div>
		<div data-sheet-slot></div>`;
	document.body.append(body);
	cleanups.push(() => body.remove());
	const pick = <T extends HTMLElement>(selector: string) => body.querySelector<T>(selector)!;
	return {
		index: pick('[data-index]'),
		stage: pick('[data-stage]'),
		invoker: pick<HTMLButtonElement>('[data-invoker]'),
		live: pick('[data-live]'),
		slot: pick('[data-sheet-slot]')
	};
}

async function openSheet(files: File[] = [png('Oak_Color.png')]) {
	const dom = editorBody();
	dom.invoker.focus();
	const session = createMaterialImportSession({
		acceptHost: () => null,
		expectedRevision: () => ({ projectId: 'p1', revisionId: 'r1' }),
		materialProofs: () => createMaterialProofRegistry()
	});
	await session.start(files, [{ kind: 'entity', id: 'e1', label: 'Table' }], dom.invoker);
	const mounted = mountWithProps(ImportSheetHost, { session }, { target: dom.slot });
	let live = true;
	const close = () => {
		if (!live) return;
		live = false;
		mounted.unmount();
	};
	cleanups.push(close);
	await settle();
	const dialog = dom.slot.querySelector<HTMLElement>('[role="dialog"]')!;
	return { ...dom, session, dialog, close };
}

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	(document.activeElement ?? document.body).dispatchEvent(event);
	return event;
}

function focusables(dialog: HTMLElement): HTMLElement[] {
	return Array.from(
		dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')
	);
}

describe('Import sheet blocking exception', () => {
	it('makes the Index and Stage inert while open and restores them on close', async () => {
		const { index, stage, live, slot, close } = await openSheet();
		expect(index.hasAttribute('inert')).toBe(true);
		expect(stage.hasAttribute('inert')).toBe(true);
		expect(live.hasAttribute('inert')).toBe(false);
		expect(slot.hasAttribute('inert')).toBe(false);
		close();
		expect(index.hasAttribute('inert')).toBe(false);
		expect(stage.hasAttribute('inert')).toBe(false);
	});

	it('leaves elements that were already inert inert after close', async () => {
		const dom = editorBody();
		dom.stage.setAttribute('inert', '');
		const session = createMaterialImportSession({
			acceptHost: () => null,
			expectedRevision: () => null,
			materialProofs: () => createMaterialProofRegistry()
		});
		await session.start([png('Oak_Color.png')], [], dom.invoker);
		const mounted = mountWithProps(MaterialImportSheet, { session }, { target: dom.slot });
		mounted.unmount();
		expect(dom.stage.hasAttribute('inert')).toBe(true);
		expect(dom.index.hasAttribute('inert')).toBe(false);
	});

	it('focuses Cancel on open and wraps Tab and Shift+Tab inside the sheet', async () => {
		const { dialog } = await openSheet();
		const items = focusables(dialog);
		const first = items[0]!;
		const last = items[items.length - 1]!;
		expect(document.activeElement).toBe(dialog.querySelector('[data-import-close]'));
		expect(first).toBe(dialog.querySelector('[data-import-close]'));

		last.focus();
		const forward = press('Tab');
		expect(forward.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(first);

		const backward = press('Tab', { shiftKey: true });
		expect(backward.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(last);
	});

	it('keeps focus in the sheet when the backdrop is pressed', async () => {
		const { slot } = await openSheet();
		const backdrop = slot.querySelector<HTMLElement>('[data-material-import-sheet]')!;
		const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		backdrop.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(true);
	});

	it('keeps every key from the Stage and Index window shortcuts', async () => {
		const windowKey = vi.fn();
		window.addEventListener('keydown', windowKey);
		cleanups.push(() => window.removeEventListener('keydown', windowKey));
		await openSheet();
		press('Delete');
		press('z', { metaKey: true });
		press('/');
		expect(windowKey).not.toHaveBeenCalled();
	});

	it('cancels on Escape and returns focus to the invoking control', async () => {
		const { session, invoker } = await openSheet();
		const escape = press('Escape');
		expect(escape.defaultPrevented).toBe(true);
		expect(session.open).toBe(false);
		await settle();
		expect(document.querySelector('[data-material-import-sheet]')).toBeNull();
		expect(invoker.closest('[inert]')).toBeNull();
		expect(document.activeElement).toBe(invoker);
	});

	it('returns focus to the invoker from the Cancel button as well', async () => {
		const { session, invoker, dialog } = await openSheet();
		dialog.querySelector<HTMLButtonElement>('[data-import-cancel]')!.click();
		expect(session.open).toBe(false);
		await settle();
		expect(document.activeElement).toBe(invoker);
	});
});

describe('Import captures its target at open', () => {
	it('keeps the opening target when the Library target changes while the sheet is open', async () => {
		let target: { kind: 'entity'; entityId: string; label: string } | null = {
			kind: 'entity',
			entityId: 'chair',
			label: 'Chair'
		};
		const finishes = { libraryTarget: () => target } as unknown as FinishAuthoring;
		const appearance = createAppearanceImportSession({
			api: null,
			projectId: 'p1',
			snapshot: () => null,
			previewing: () => false,
			lens: () => 'world',
			services: () => null,
			materialProofs: createMaterialProofRegistry(),
			onNotice: () => {},
			finishes: () => finishes
		});
		await appearance.start([png('Oak_Color.png')]);
		target = { kind: 'entity', entityId: 'table', label: 'Table' };

		expect(appearance.view.targets).toEqual([{ kind: 'entity', id: 'chair', label: 'Chair' }]);
		expect(appearance.view.selectedTargets()).toEqual([{ kind: 'entity', id: 'chair', label: 'Chair' }]);
		appearance.cancel();
	});
});

describe('Import warnings', () => {
	it('shows the dimension warning for a set whose chosen maps differ in size', async () => {
		const { session, dialog } = await openSheet([
			png('Oak_Color.png'),
			png('Oak_Normal.png', TINY_PNG_2X2)
		]);
		expect(session.candidate?.warnings.map((warning) => warning.code)).toContain('dimension-mismatch');
		const details = dialog.querySelector<HTMLDetailsElement>('[data-import-files]')!;
		details.open = true;
		await settle();
		const warnings = details.querySelector<HTMLElement>('[data-import-warnings]');
		expect(warnings).not.toBeNull();
		expect(warnings!.textContent).toContain('different pixel dimensions');
	});
});
