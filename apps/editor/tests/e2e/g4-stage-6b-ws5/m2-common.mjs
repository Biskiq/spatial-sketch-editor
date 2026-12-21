/**
 * G4 Stage 6b WS5 · shared M2 floor-tier verification, provenance, macOS memory
 * sampling (`footprint`, `vmmap`, `memory_pressure`, `vm_stat`) and paired
 * bootstrap CI helpers.
 */
import { execFileSync } from 'node:child_process';
import { release as osRelease } from 'node:os';
import { resolve } from 'node:path';

export const editorDir = resolve(import.meta.dirname, '../../..');
export const repoDir = resolve(import.meta.dirname, '../../../..');
export const FLOOR_MEM_BYTES = 17_179_869_184;
export const FLOOR_MODELS = new Set(['Mac14,2', 'Mac14,7', 'Mac14,15']);
export const MIB = 1024 * 1024;

export function cmd(command, args) {
	try {
		return execFileSync(command, args, {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
			maxBuffer: 8 * 1024 * 1024,
		}).trim();
	} catch {
		return null;
	}
}

export function verifyFloorHost() {
	const mac = process.platform === 'darwin';
	const model = mac ? cmd('sysctl', ['-n', 'hw.model']) : null;
	const chip = mac ? cmd('sysctl', ['-n', 'machdep.cpu.brand_string']) : null;
	const memBytes = mac ? Number(cmd('sysctl', ['-n', 'hw.memsize']) ?? Number.NaN) : Number.NaN;
	const blockers = [];
	if (!mac) blockers.push('platform-is-not-macos');
	if (process.arch !== 'arm64') blockers.push('arch-is-not-arm64');
	if (!FLOOR_MODELS.has(model)) blockers.push(`model-${model ?? 'unknown'}-is-not-base-m2-macbook`);
	if (chip !== 'Apple M2') blockers.push(`chip-${chip ?? 'unknown'}-is-not-base-m2`);
	if (memBytes !== FLOOR_MEM_BYTES) blockers.push(`memory-${memBytes}-is-not-16gib`);
	return {
		platform: process.platform,
		arch: process.arch,
		osRelease: osRelease(),
		model,
		chip,
		memBytes,
		tier: blockers.length === 0 ? 'floor-m2-16gb' : 'above-floor-or-unsupported',
		floorBlockers: blockers,
	};
}

export function gitProvenance() {
	const commit = cmd('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
	const branch = cmd('git', ['-C', repoDir, 'rev-parse', '--abbrev-ref', 'HEAD']);
	const status = cmd('git', ['-C', repoDir, 'status', '--porcelain']) ?? '';
	const lines = status.split('\n').filter(Boolean);
	const tracked = lines.filter((l) => !l.startsWith('??'));
	const isEvidence = (line) => {
		const p = line.slice(3).trim();
		return p.startsWith('docs/qa/g4-stage-6b/') || p === 'docs/qa/g4-stage-6b/run-environment.txt';
	};
	const trackedSourceDirtyPaths = tracked.filter((l) => !isEvidence(l));
	return {
		capturedAt: new Date().toISOString(),
		gitCommit: commit,
		gitBranch: branch,
		worktreeDirty: lines.length > 0,
		trackedSourceDirty: trackedSourceDirtyPaths.length > 0,
		trackedSourceDirtyPaths: trackedSourceDirtyPaths.slice(0, 40),
	};
}

function parseBytesToken(numStr, unit) {
	const val = Number(numStr);
	if (!Number.isFinite(val)) return null;
	const u = (unit ?? 'B').toUpperCase();
	if (u.startsWith('G')) return Math.round(val * 1024 * 1024 * 1024);
	if (u.startsWith('M')) return Math.round(val * 1024 * 1024);
	if (u.startsWith('K')) return Math.round(val * 1024);
	return Math.round(val);
}

export function sampleFootprint(pid) {
	if (!pid) return null;
	const out = cmd('/usr/bin/footprint', ['-s', String(pid)]);
	if (!out) return null;
	const match = out.match(/phys_footprint:\s*([\d.]+)\s*([KMG]?B)/i);
	const peakMatch = out.match(/phys_footprint_peak:\s*([\d.]+)\s*([KMG]?B)/i);
	return {
		pid,
		physFootprintBytes: match ? parseBytesToken(match[1], match[2]) : null,
		physFootprintPeakBytes: peakMatch ? parseBytesToken(peakMatch[1], peakMatch[2]) : null,
	};
}

export function sampleVmmapSummary(pid) {
	if (!pid) return null;
	const out = cmd('/usr/bin/vmmap', ['-summary', String(pid)]);
	if (!out) return null;
	const dirty = out.match(/TOTAL\s+[\d.]+[KMG]?\s+[\d.]+[KMG]?\s+([\d.]+)([KMG]?)/);
	const phys = out.match(/Physical footprint:\s*([\d.]+)([KMG]?)/i);
	const physPeak = out.match(/Physical footprint \(peak\):\s*([\d.]+)([KMG]?)/i);
	return {
		pid,
		physicalFootprintBytes: phys ? parseBytesToken(phys[1], `${phys[2]}B`) : null,
		physicalFootprintPeakBytes: physPeak ? parseBytesToken(physPeak[1], `${physPeak[2]}B`) : null,
		totalDirtyBytes: dirty ? parseBytesToken(dirty[1], `${dirty[2]}B`) : null,
	};
}

export function sampleSystemMemory() {
	const mp = cmd('/usr/bin/memory_pressure', ['-Q']) ?? cmd('/usr/bin/memory_pressure', []);
	const vm = cmd('/usr/bin/vm_stat', []);
	let freePercent = null;
	if (mp) {
		const m = mp.match(/System-wide memory free percentage:\s*(\d+)%/i);
		if (m) freePercent = Number(m[1]);
	}
	let pageSize = 16384;
	const pages = {};
	if (vm) {
		const ps = vm.match(/page size of (\d+) bytes/i);
		if (ps) pageSize = Number(ps[1]);
		for (const line of vm.split('\n')) {
			const m = line.match(/^Pages\s+([^:]+):\s+(\d+)\./);
			if (m) pages[m[1].trim().toLowerCase().replace(/\s+/g, '_')] = Number(m[2]);
		}
	}
	return {
		freePercent,
		pageSizeBytes: pageSize,
		freeBytes: (pages.free ?? 0) * pageSize,
		activeBytes: (pages.active ?? 0) * pageSize,
		inactiveBytes: (pages.inactive ?? 0) * pageSize,
		wiredBytes: (pages.wired_down ?? 0) * pageSize,
		compressedBytes: (pages.occupied_by_compressor ?? 0) * pageSize,
		swapins: pages.swapins ?? null,
		swapouts: pages.swapouts ?? null,
	};
}

export function findChildChromiumPids(parentPid) {
	const out = cmd('pgrep', ['-P', String(parentPid)]);
	if (!out) return [];
	return out
		.split('\n')
		.map((s) => Number(s.trim()))
		.filter((n) => Number.isInteger(n) && n > 0);
}

export function percentile(values, p) {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[idx];
}

export function pairedBootstrapCI(diffs, resamples = 10_000, seed = 20261220) {
	if (!diffs.length) return { mean: 0, ci95Low: 0, ci95High: 0, n: 0 };
	let s = seed >>> 0;
	const rand = () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 0x100000000;
	};
	const n = diffs.length;
	const mean = diffs.reduce((a, b) => a + b, 0) / n;
	const means = new Array(resamples);
	for (let r = 0; r < resamples; r++) {
		let sum = 0;
		for (let i = 0; i < n; i++) sum += diffs[Math.floor(rand() * n)];
		means[r] = sum / n;
	}
	means.sort((a, b) => a - b);
	return {
		n,
		mean,
		ci95Low: means[Math.floor(resamples * 0.025)],
		ci95High: means[Math.floor(resamples * 0.975)],
	};
}

export function roundDown32MiB(bytes) {
	const step = 32 * MIB;
	return Math.max(0, Math.floor(bytes / step) * step);
}

export function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}
