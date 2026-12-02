/** The repair hints the F.2 unit readers share. */
import type { ReferenceRepairAction } from './types';

export const REACQUIRE: readonly ReferenceRepairAction[] = [
	{
		kind: 'reacquire-reference',
		description: 'Re-resolve the subject from the supplied envelope before binding it again.',
	},
];

export const QUALIFY: readonly ReferenceRepairAction[] = [
	{
		kind: 'choose-subject',
		description:
			'Qualify the subject with its owning instance path so the reference names exactly one subject.',
	},
];
