/** The one human-readable refusal for an exact-byte relink. */
import { ProjectPersistenceError } from '$lib/platform/project-persistence';

/**
 * The server's typed code and status are the contract; a raw message, object
 * key or network exception never reaches the Card or Drawer.
 */
export function repairRefusalFor(error: unknown): string {
	if (!(error instanceof ProjectPersistenceError)) {
		return 'That file could not restore the saved image. Retry the repair or replace the image.';
	}
	if (error.serverCode === 'image_mismatch') {
		return 'That file does not match the saved image. Choose the original file or replace the image.';
	}
	if (error.serverCode === 'image_pin_changed') {
		return 'The saved version pins different image bytes. Replace the image instead of relinking.';
	}
	if (error.serverCode === 'asset_content_missing') {
		return 'The saved image bytes are missing. Relink the original file or replace the image.';
	}
	if (error.code === 'auth') return 'Sign in again to relink saved images.';
	if (error.code === 'not-found') return 'This image is no longer part of the saved project.';
	if (error.code === 'conflict' || error.code === 'project-busy') {
		return 'The saved version changed or is still saving. Reload or wait, then try again.';
	}
	if (error.code === 'network' || error.code === 'server') {
		return 'Image storage is unavailable. Retry the repair or replace the image.';
	}
	return 'That file could not restore the saved image. Retry the repair or replace the image.';
}
