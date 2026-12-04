import { tick } from 'svelte';
import { assets } from '$lib/content/assets';
import type { FinishTileSource } from '$lib/render/materials/finish-tiles.svelte';
import type { CameraFreeSceneDocument, ProjectEnvelope } from '@portfolio/project-model/units';
import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import type { WorldLightSample } from '$lib/render/materials/inspection-world';
import type { LibraryFinishEntry } from './library-catalogue';
import type { StageShellCommands } from '../stage/route/stage-shell-commands';
import type { StageShellState } from '../stage/route/stage-shell-state.svelte';
import type { StageSelectionEntry } from '../stage/semantic-selection';
import type { StageLens } from '../stage/stage-session';
import { libraryWorldTargetOf } from './library-target';
import type { FinishCardTarget } from '../look/finish-card-contract';
import type { LibraryProps, LibraryView } from './library-view';

export function createLibraryHost(input: {
	readonly shell: StageShellState;
	readonly selection: () => StageSelectionEntry | null;
	readonly finishes: () => {
		libraryBrowse(): LibraryProps['entries'];
		libraryTarget(): NonNullable<LibraryProps['target']> | null;
		readonly librarySwap: LibraryProps['swap'];
		readonly busy: boolean;
		useArtworkAsFinish(entry: ArtworkLibraryEntry): Promise<void>;
		clearLibrarySwap(): void;
		pickMaterialKey(key: string): void;
		applyLibraryFinish(ref: NonNullable<LibraryFinishEntry['ref']>): Promise<boolean>;
		applyLibrarySwap(id: Parameters<LibraryProps['onSwap']>[0]): ReturnType<LibraryProps['onSwap']>;
		selectFinishUsers(ref: NonNullable<LibraryFinishEntry['ref']>): Promise<boolean>;
		openLibraryDraft(ref: NonNullable<LibraryFinishEntry['ref']>): boolean;
		toggleFavouriteMaterial(key: string): void;
	};
	readonly commands: () => Pick<
		StageShellCommands,
		'armWorldTool' | 'toggleWorldLibrary' | 'pickWorldObject' | 'selectTool'
	>;
	readonly scene: () => CameraFreeSceneDocument | null;
	/** The accepted envelope the Detail's placed use is requalified against. */
	readonly envelope: () => ProjectEnvelope | null;
	/** The Stage's World sample at one placed use, exactly as the Material editor reads it. */
	readonly worldSample: (target: FinishCardTarget) => WorldLightSample | null;
	readonly looks: () => LibraryProps['looks'];
	readonly lens: () => StageLens;
	readonly previewing: () => boolean;
	readonly available: () => boolean;
	readonly finishTileSource: (finishId: string) => FinishTileSource | null;
	readonly loadArtworkThumbnail?: LibraryProps['loadArtworkThumbnail'];
	readonly artworkThumbnailGeneration?: () => string;
	readonly armArtwork: (entry: ArtworkLibraryEntry) => void;
	readonly importArtwork: (files: File[]) => Promise<unknown>;
	readonly importMaterial: (
		files: readonly File[],
		invoker?: HTMLElement | null,
	) => Promise<unknown>;
	readonly pickLook: NonNullable<LibraryProps['onLook']>;
	/** My library: Customise… reads the item and its verified dependencies. */
	readonly privateLibrary: () => {
		customise(
			entryKey: string,
		): Promise<
			| { readonly ok: true; readonly message: string }
			| { readonly ok: false; readonly message: string; readonly superseded?: true }
		>;
		cancelDraftRequest(): void;
	};
}) {
	const { shell } = input;
	const libraryEntries = $derived.by(() => {
		void shell.contributionsVersion;
		return input.finishes().libraryBrowse();
	});
	const libraryTarget = $derived.by(() => {
		input.selection();
		void shell.contributionsVersion;
		return input.finishes().libraryTarget();
	});

	function libraryTileSource(entry: LibraryFinishEntry): FinishTileSource | null {
		if (entry.source === 'curated' && entry.curatedId !== null)
			return { kind: 'catalogue', id: entry.curatedId };
		return entry.projectId === null ? null : input.finishTileSource(entry.projectId);
	}
	/**
	 * *This World* for a Library Detail. The target is the selected placement when
	 * it wears this Finish, otherwise the Finish's sole present use; a shared
	 * Finish with no selected placement returns a reason instead of a guess.
	 */
	function worldFor(entry: LibraryFinishEntry): {
		readonly world: WorldLightSample | null;
		readonly reason: string | null;
	} {
		const envelope = input.envelope();
		if (envelope === null) return { world: null, reason: 'The project is not loaded.' };
		const resolved = libraryWorldTargetOf(entry, input.selection()?.reference ?? null, envelope);
		if (resolved.target === null) return { world: null, reason: resolved.reason };
		const world = input.worldSample(resolved.target);
		return {
			world,
			reason: world === null ? 'The World is not ready yet' : resolved.reason,
		};
	}

	const libraryObjects = assets
		.filter((asset) => asset.status === 'approved')
		.slice(0, 8)
		.map((asset) => ({ id: asset.id, name: asset.name }));

	/** Where focus lands when the Library closes: the control that opened it. */
	const LIBRARY_INVOKERS = {
		dock: '[data-world-library-key]',
		lights: '[data-world-library-key]',
		paint: '[data-paint-library], [data-paint-library-open]',
		furnish: '[data-furnish-browse]',
		card: '[data-finish-swap]',
	} as const;
	function libraryInvoker(from: keyof typeof LIBRARY_INVOKERS): HTMLElement | null {
		return (
			document.querySelector<HTMLElement>(LIBRARY_INVOKERS[from]) ??
			document.querySelector<HTMLElement>(LIBRARY_INVOKERS.dock)
		);
	}
	function returnLibraryFocus(from: keyof typeof LIBRARY_INVOKERS): void {
		void tick().then(() => libraryInvoker(from)?.focus());
	}
	/**
	 * Close the external Library; a Paint pick behind it returns to the tray,
	 * never Select, and a Furnish visit returns to its strip. Focus goes back to
	 * the invoking control unless the close hands the creator to the Stage.
	 */
	function closeLibrary(returnFocus = true): void {
		input.privateLibrary().cancelDraftRequest();
		input.finishes().clearLibrarySwap();
		if (!shell.libraryOpen) return;
		const returnsToPaint = shell.toolBeforeLibrary === 'paint';
		const from = shell.libraryInvocation.from;
		input.commands().toggleWorldLibrary();
		if (returnsToPaint || shell.armedHostTool === 'paint') input.commands().armWorldTool('paint');
		if (returnFocus) returnLibraryFocus(from);
	}
	const props: LibraryProps = {
		get entries() {
			return libraryEntries;
		},
		// Paint armed beside an open shelf (a Shift-pick) turns ordinary Browse into
		// picking for Paint: the context reads so and every later pick arms Paint.
		get intent() {
			const { intent } = shell.libraryInvocation;
			return intent === 'browse' && shell.armedHostTool === 'paint' ? 'paint' : intent;
		},
		get paintArmed() {
			return shell.armedHostTool === 'paint';
		},
		get target() {
			return libraryTarget;
		},
		get swap() {
			return input.finishes().librarySwap;
		},
		get view() {
			return shell.libraryView;
		},
		get openKind() {
			return shell.libraryInvocation.kind;
		},
		get busy() {
			return input.finishes().busy;
		},
		tileSource: libraryTileSource,
		worldFor,
		objects: libraryObjects,
		get artwork() {
			const scene = input.scene();
			return scene === null ? null : (scene.artworkLibrary ?? []);
		},
		get looks() {
			return input.looks();
		},
		get inspection() {
			return shell.libraryInspection;
		},
		onInspection: shell.setLibraryInspection,
		onView: shell.setLibraryView,
		onClose: closeLibrary,
		onPaint(key, keepOpen) {
			input.finishes().pickMaterialKey(key);
			const keepShelf = keepOpen && shell.libraryOpen;
			if (!keepOpen && shell.libraryOpen) input.commands().toggleWorldLibrary();
			input.commands().armWorldTool('paint');
			// Shift-pick: Paint arms on the one World-tool path and the shelf stays open
			// beside it. Only Stage gestures reach the painter; the shelf and the Index
			// sit outside the Stage surface, and any close returns to armed Paint.
			if (!keepShelf || shell.armedHostTool !== 'paint') return;
			shell.setLibraryOpen(true);
			shell.setActiveWorldTool('library');
			shell.setToolBeforeLibrary('paint');
		},
		async onReplace(entry, keepOpen) {
			if (entry.ref === null)
				return { ok: false, message: 'Saved items are inserted, not replaced.' };
			const accepted = await input.finishes().applyLibraryFinish(entry.ref);
			if (!accepted) {
				return {
					ok: false,
					message:
						libraryTarget === null
							? 'Select an object or surface first. Nothing changed.'
							: libraryTarget.finishKey === entry.key
								? `${libraryTarget.label} already wears ${entry.name}.`
								: 'That change could not be made. Nothing changed.',
				};
			}
			if (!keepOpen) closeLibrary();
			return { ok: true };
		},
		async onSwap(materialId, keepOpen) {
			const outcome = await input.finishes().applyLibrarySwap(materialId);
			if (outcome.ok && !keepOpen) closeLibrary();
			return outcome;
		},
		async onSelectUsers(entry) {
			if (entry.ref === null) return false;
			const selected = await input.finishes().selectFinishUsers(entry.ref);
			if (selected) closeLibrary();
			return selected;
		},
		onCustomise(entry) {
			if (entry.source === 'mine') {
				closeLibrary(false);
				input.commands().armWorldTool('paint');
				void input
					.privateLibrary()
					.customise(entry.key)
					.then((outcome) => {
						if (outcome.ok || outcome.superseded) return;
						input.commands().selectTool();
						shell.setNotice(outcome.message);
					});
				return;
			}
			if (entry.ref === null) return;
			closeLibrary(false);
			if (input.finishes().openLibraryDraft(entry.ref)) input.commands().armWorldTool('paint');
		},
		onToggleFavourite: (key) => input.finishes().toggleFavouriteMaterial(key),
		onObject: (id) => input.commands().pickWorldObject(id),
		loadArtworkThumbnail: input.loadArtworkThumbnail,
		get artworkThumbnailGeneration() {
			return input.artworkThumbnailGeneration?.() ?? '';
		},
		onArtwork(entry) {
			closeLibrary();
			input.commands().selectTool();
			input.armArtwork(entry);
		},
		onArtworkAsFinish(entry) {
			closeLibrary();
			void input.finishes().useArtworkAsFinish(entry);
		},
		onArtworkImport(files) {
			closeLibrary();
			input.commands().selectTool();
			void input.importArtwork(files);
		},
		onMaterialImport(files) {
			// The Library's Import… button unmounts with the Library, so the modal
			// Import returns focus to the control that opened the Library instead.
			const invoker = libraryInvoker(shell.libraryInvocation.from);
			closeLibrary(false);
			void input.importMaterial(files, invoker);
		},
		onLook(id) {
			closeLibrary();
			input.pickLook(id);
		},
	};
	const view: LibraryView = {
		get open() {
			return shell.libraryOpen;
		},
		get previewing() {
			return input.previewing();
		},
		get lens() {
			return input.lens();
		},
		get available() {
			return input.available();
		},
		get nonce() {
			return shell.libraryInvocation.nonce;
		},
		props,
	};
	return {
		view,
		ports: {
			open: () => shell.libraryOpen,
			invocation: () => shell.libraryInvocation,
			close: closeLibrary,
			tileSource: libraryTileSource,
		},
		escape: {
			libraryOpen: () => shell.libraryOpen,
			toggleLibrary: () => closeLibrary(),
		},
	};
}
