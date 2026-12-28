/**
 * Work along two dimensions, for more groups than one takes. The last row may have some over, so a
 * kernel counts its places over both, by `PLACE`, and leaves out those past the end: one that counts
 * along the first alone skips what is in later rows, and does the first again for each of them.
 */
import type { GpuDevice } from './device';

/** The parameters of a kernel with groups of 64, and the place of an invocation among all of them. */
export const FOLDED =
	'@builtin(global_invocation_id) invocation: vec3u, @builtin(num_workgroups) dispatched: vec3u';
export const PLACE = 'invocation.y * dispatched.x * 64u + invocation.x';
/** The same of a whole group. */
export const FOLDED_GROUP =
	'@builtin(workgroup_id) invoked: vec3u, @builtin(num_workgroups) dispatched: vec3u';
export const GROUP_PLACE = 'invoked.y * dispatched.x + invoked.x';

/** So many groups, as rows of no more than the device takes. */
export function folded(groups: number, { limits }: Pick<GpuDevice, 'limits'>): [number, number] {
	const along = Math.min(groups, limits.maxComputeWorkgroupsPerDimension);
	return [along, along ? Math.ceil(groups / along) : 0];
}
/** Groups of 64 for so many items. */
export const groupsOf = (items: number, device: Pick<GpuDevice, 'limits'>) =>
	folded(Math.ceil(items / 64), device);
