/** Seed a disposable copy through the normal authenticated project and Artwork UI. */
export async function seedGallery(page) {
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const save = async () => {
		await page.getByRole('button', { name: /Save to Cloud|Save changes/ }).click();
		await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	};
	await save();
	const uploads = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		const context = canvas.getContext('2d');
		const files = [];
		for (let index = 0; index < 40; index++) {
			canvas.width = index === 0 ? 160 : 130;
			canvas.height = index === 0 ? 240 : 90;
			context.fillStyle = `hsl(${index * 27}, 58%, 43%)`;
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.fillStyle = '#f7e6aa';
			context.fillRect(15, 22, canvas.width - 30, 43);
			context.clearRect(41, 55, 1, 1);
			const mimeType = index === 0 ? 'image/jpeg' : 'image/png';
			files.push(canvas.toDataURL(mimeType).split(',')[1]);
		}
		return files;
	});
	// JPEG APP1 with a single big-endian TIFF Orientation SHORT, value 6.
	const orientation = Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000', 'hex');
	const images = uploads.map((encoded, index) => {
		const buffer = Buffer.from(encoded, 'base64');
		if (index !== 0) return { name: `Print ${index}.png`, mimeType: 'image/png', buffer };
		return {
			name: 'EXIF 6.jpg',
			mimeType: 'image/jpeg',
			buffer: Buffer.concat([buffer.subarray(0, 2), orientation, buffer.subarray(2)]),
		};
	});
	const shelf = async () => {
		await page.locator('[data-world-library-key]').click();
		await page.locator('[data-library-kind=artwork]').click();
	};
	await shelf();
	const chooser = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: '+ Import artwork', exact: true }).click();
	await (await chooser).setFiles(images);
	await save();
	await shelf();
	await page.getByRole('button', { name: 'EXIF 6.jpg Project artwork', exact: true }).click();
	await page.mouse.click(720, 505);
	await page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' }).waitFor();
	await page.getByRole('button', { name: 'Experience', exact: true }).click();
	const intro = page.getByRole('button', { name: 'Got it', exact: true });
	if (await intro.isVisible()) await intro.click();
	await page.getByRole('button', { name: 'Capture', exact: true }).click();
	await page.locator('[data-head-preview-button][aria-disabled="false"]').waitFor();
	await save();
	await page.getByRole('button', { name: 'World', exact: true }).click();
	return page.url();
}
