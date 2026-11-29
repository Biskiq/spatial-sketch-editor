/**
 * A one-shot request to reveal the Objects panel's saved sections.
 *
 * Library › My objects is where ordinary Browse looks for reusable items, while
 * the saved forms and groups are placed from the Objects panel. The Library asks
 * here, then arms Objects; each saved section consumes its own request when it
 * mounts or is already shown, opens itself and comes into view. Nothing is
 * stored or written.
 */
export type MyObjectsRevealSection = 'forms' | 'groups';

let pending = $state<Record<MyObjectsRevealSection, boolean>>({ forms: false, groups: false });

export const myObjectsReveal = {
	request(): void {
		pending = { forms: true, groups: true };
	},
	/** Whether `section` has an unconsumed request; reading it is reactive. */
	pending(section: MyObjectsRevealSection): boolean {
		return pending[section];
	},
	consume(section: MyObjectsRevealSection): void {
		if (pending[section]) pending = { ...pending, [section]: false };
	},
};
