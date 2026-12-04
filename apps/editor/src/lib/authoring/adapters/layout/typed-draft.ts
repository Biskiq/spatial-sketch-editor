/**
 * The text typed into a Card field and not yet committed (ML9).
 *
 * The Card's controller is rebuilt whenever the accepted read it derives from
 * changes, which can happen while the creator types. The draft is session state
 * of the field, like the fixed-end anchor: a rebuild for the same subject keeps
 * it, and commit, discard or blur of that field ends it.
 */
import type { LayoutInstrument } from './instrument';

export function createTypedDraftKeeper(): {
	carry(next: LayoutInstrument | null): LayoutInstrument | null;
} {
	let draft: { readonly subject: string; readonly id: string; readonly text: string } | null = null;
	const end = (id: string) => {
		if (draft?.id === id) draft = null;
	};
	return {
		carry(next) {
			if (next === null) {
				draft = null;
				return null;
			}
			const subject = `${next.subject.kind}:${next.subject.id}`;
			if (draft !== null && draft.subject === subject) next.edit(draft.id, draft.text);
			else draft = null;
			return {
				...next,
				edit(id, text) {
					draft = { subject, id, text };
					return next.edit(id, text);
				},
				commit(id) {
					end(id);
					return next.commit(id);
				},
				cancel(id) {
					end(id);
					return next.cancel(id);
				},
				blur(id) {
					end(id);
					return next.blur(id);
				},
			};
		},
	};
}
