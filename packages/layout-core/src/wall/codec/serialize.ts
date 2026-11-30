import { LayoutDocumentValidationError } from '../../plan/issue';
import { validateLayoutDocument } from '../../level/document-gate';
import { wallFirstCanonicalFormatVersionIssue } from './document';

/**
 * Canonical Layout serialization. Throws on invalid input.
 *
 * Unlike the structural reader, this is a **writer**: it requires canonical
 * current-format state, rejects a historical payload by name, and runs the
 * whole document gate (including per-Level topology and G5) so a document that
 * could not be admitted is never serialized as if it were.
 */
export function serializeWallFirstLayoutDocument(document: unknown): string {
	const versionIssue = wallFirstCanonicalFormatVersionIssue(document);
	if (versionIssue) throw new LayoutDocumentValidationError(versionIssue);
	const result = validateLayoutDocument(document);
	if (!result.success) {
		throw new LayoutDocumentValidationError(result.issues[0]!);
	}
	return result.canonicalJson;
}
