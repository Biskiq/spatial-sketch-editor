// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createLibraryHost } from '$lib/authoring/library/library-host.svelte';

type CustomiseOutcome = { readonly ok: boolean; readonly message: string; readonly superseded?: true };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(customise: (key: string) => Promise<CustomiseOutcome>) {
	const setNotice = vi.fn();
	const selectTool = vi.fn();
	const armWorldTool = vi.fn();
	const toggleWorldLibrary = vi.fn();
	const shell = {
		contributionsVersion: 0,
		libraryOpen: true,
		libraryInvocation: { from: 'dock', kind: 'finishes', intent: 'browse', nonce: 1 },
		toolBeforeLibrary: null,
		armedHostTool: null,
		setNotice,
		setLibraryOpen: vi.fn(),
		setActiveWorldTool: vi.fn(),
		setToolBeforeLibrary: vi.fn(),
	};
	const host = createLibraryHost({
		shell,
		selection: () => null,
		finishes: () => ({
			libraryBrowse: () => [],
			libraryTarget: () => null,
			librarySwap: null,
			busy: false,
			clearLibrarySwap: vi.fn(),
			pickMaterialKey: vi.fn(),
			applyLibraryFinish: vi.fn(),
			applyLibrarySwap: vi.fn(),
			selectFinishUsers: vi.fn(),
			openLibraryDraft: vi.fn(),
			toggleFavouriteMaterial: vi.fn(),
		}),
		commands: () => ({
			armWorldTool,
			toggleWorldLibrary,
			pickWorldObject: vi.fn(),
			selectTool,
		}),
		scene: () => null,
		envelope: () => null,
		worldSample: () => null,
		looks: () => [],
		lens: () => 'world',
		previewing: () => false,
		available: () => true,
		finishTileSource: () => null,
		armArtwork: vi.fn(),
		importArtwork: vi.fn(),
		importMaterial: vi.fn(),
		pickLook: vi.fn(),
		privateLibrary: () => ({ customise, cancelDraftRequest: vi.fn() }),
	} as never);
	return { host, setNotice, selectTool };
}

describe('Library host Customise outcomes', () => {
	it('suppresses a superseded read without stealing the active tool or saying Cancelled', async () => {
		let finish!: (outcome: CustomiseOutcome) => void;
		const customise = vi.fn(
			() =>
				new Promise<CustomiseOutcome>((resolve) => {
					finish = resolve;
				}),
		);
		const fx = setup(customise);
		fx.host.view.props.onCustomise({ source: 'mine', key: 'mine:item-1' } as never);
		finish({ ok: false, message: 'Cancelled.', superseded: true });
		await settle();
		expect(fx.selectTool).not.toHaveBeenCalled();
		expect(fx.setNotice).not.toHaveBeenCalled();
	});

	it('still returns to Select and reports a current read failure', async () => {
		let finish!: (outcome: CustomiseOutcome) => void;
		const customise = vi.fn(
			() =>
				new Promise<CustomiseOutcome>((resolve) => {
					finish = resolve;
				}),
		);
		const fx = setup(customise);
		fx.host.view.props.onCustomise({ source: 'mine', key: 'mine:item-1' } as never);
		finish({ ok: false, message: 'That saved material is no longer listed.' });
		await settle();
		expect(fx.selectTool).toHaveBeenCalledTimes(1);
		expect(fx.setNotice).toHaveBeenCalledWith('That saved material is no longer listed.');
	});
});
