/**
 * The Import sheet's blocking exception.
 *
 * Every other Library and Appearance surface coexists with the Index and the
 * Stage. Import is the one explicit exception: while it is open the rest of the
 * editor is `inert`, Tab cycles inside the sheet, and focus returns to the
 * invoking control once the sheet has left the DOM.
 */
import { tick } from 'svelte';

const FOCUSABLE =
	'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Mark every element outside `root` inert: the siblings of `root` and of each
 * ancestor up to `<body>`. Live regions stay audible. Returns the restore,
 * which only clears what it set.
 */
export function inertOutside(root: HTMLElement): () => void {
	const marked: Element[] = [];
	for (
		let node: HTMLElement | null = root;
		node !== null && node !== document.body;
		node = node.parentElement
	) {
		for (const sibling of node.parentElement?.children ?? []) {
			if (sibling === node || sibling.hasAttribute('inert') || sibling.hasAttribute('aria-live'))
				continue;
			sibling.setAttribute('inert', '');
			marked.push(sibling);
		}
	}
	return () => {
		for (const element of marked) element.removeAttribute('inert');
	};
}

export function modalFocusables(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(element) => element.closest('[hidden], [inert]') === null,
	);
}

/** Keep Tab and Shift+Tab inside `root`, wrapping at either end. */
export function trapTab(root: HTMLElement, event: KeyboardEvent): void {
	const items = modalFocusables(root);
	if (items.length === 0) {
		event.preventDefault();
		return;
	}
	const first = items[0]!;
	const last = items[items.length - 1]!;
	const active = document.activeElement;
	const inside = active instanceof HTMLElement && root.contains(active);
	if (event.shiftKey && (!inside || active === first || !items.includes(active))) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && (!inside || active === last)) {
		event.preventDefault();
		first.focus();
	}
}

/**
 * Return focus once Svelte has flushed the close, so the sheet's inert restore
 * has already run and the invoker can take focus again.
 */
export function returnFocus(target: HTMLElement | null): void {
	if (target === null) return;
	void tick().then(() => {
		if (target.isConnected) target.focus();
	});
}
