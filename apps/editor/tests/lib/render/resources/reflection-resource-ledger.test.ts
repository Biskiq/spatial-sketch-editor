import { describe, expect, it } from 'vitest';
import { createReflectionResourceLedger } from '$lib/render/resources/reflection-resource-ledger';

describe('LF3 resource ledger', () => {
	it('accounts for every lifecycle category and accumulates the peak', () => {
		const ledger = createReflectionResourceLedger();
		const active = ledger.track(100, 'active', 'product cube');
		const staging = ledger.track(50, 'staging', 'capture');
		const secondStaging = ledger.track(30, 'staging', 'filter');
		const scratch = ledger.track(25, 'scratch', 'flip');
		expect(ledger.stats()).toMatchObject({
			activeBytes: 100,
			stagingBytes: 80,
			scratchBytes: 25,
			totalBytes: 205,
			totalTargets: 4,
			peakTotalBytes: 205,
			peakTotalTargets: 4,
			peakStagingTargets: 2,
		});

		staging.transition('pooled');
		secondStaging.release();
		active.transition('pending-retirement');
		scratch.release();
		expect(ledger.stats()).toMatchObject({
			activeBytes: 0,
			pooledBytes: 50,
			pendingRetirementBytes: 100,
			scratchBytes: 0,
			totalBytes: 150,
			totalTargets: 2,
			peakTotalBytes: 205,
			peakTotalTargets: 4,
			peakStagingTargets: 2,
		});

		active.release();
		staging.release();
		active.release();
		expect(ledger.stats()).toMatchObject({
			totalBytes: 0,
			totalTargets: 0,
			peakTotalBytes: 205,
			peakTotalTargets: 4,
			peakStagingTargets: 2,
		});
	});
});
