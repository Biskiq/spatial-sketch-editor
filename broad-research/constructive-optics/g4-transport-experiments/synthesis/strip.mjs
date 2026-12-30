// Isolated finite aperture. No product imports. Run from the repository root.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
const server = createServer((_, res) => res.end('<title>G4 strip</title>'));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const page = await browser.newPage();
	await page.goto('http://127.0.0.1:' + server.address().port);
	const result = await page.evaluate(async () => {
		const adapter = await navigator.gpu.requestAdapter();
		if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required');
		const device = await adapter.requestDevice();
		const rows = 5504,
			cells = 8,
			reps = 8,
			units = 2 ** 28;
		const bytes = rows * cells * reps * 8;
		const output = device.createBuffer({
			size: bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
		});
		const stage = device.createBuffer({
			size: bytes,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
		});
		const args = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		const module = device.createShaderModule({
			code: `
@group(0) @binding(0) var<storage,read_write> result:array<vec2u>;
@group(0) @binding(1) var<uniform> opt:vec4u;
fn draw(k:u32)->u32 {
 var x=k*747796405u + 2891336453u;
 let w=((x >> ((x >> 28u)+4u))^x)*277803737u;
 return (w>>22u)^w;
}
fn plus(x:vec2u, d:i32)->vec2u {
 let lo=x.x+u32(d);
 return vec2u(lo,x.y + select(0u,1u,lo<x.x) - select(0u,1u,d<0));
}
@compute @workgroup_size(64) fn solve(@builtin(global_invocation_id) id:vec3u){
 let m=opt.x;
 let n=opt.y;
 let Q=268435456;
 let size=512u/n;
 var v:array<vec2u,8>;
 let r=id.x*128u;
 for(var j=0u;j<n;j++){
   let rnd=draw(r+j);
   let u=(j*size)+(rnd&(size-1u));
   let left=256u+u;
   let x=left+((rnd>>10u)&1023u);
   let a=x/256u;
   let b=(x+256u)/256u;
   if(m==0u){
     let p=select(a,b,(rnd>>28u)==0u);
     v[p]=plus(v[p],Q);
   }else{
     let scale=select(Q/1024,15*(Q/16384),m==2u);
     for(var c=left/256u;c<=(left+1023u)/256u;c++){
       let length=i32(min((c+1u)*256u,left+1024u)-max(c*256u,left));
       v[c]=plus(v[c],length*scale);
     }
     if(m==1u){ v[a]=plus(v[a],-Q/16); }
     v[b]=plus(v[b],Q/16);
   }
 }
 for(var c=0u;c<8u;c++){ result[id.x*8u+c]=v[c]; }
}`,
		});
		const messages = (await module.getCompilationInfo()).messages;
		if (messages.some((m) => m.type === 'error'))
			throw Error(messages.map((m) => m.message).join('\n'));
		const pipeline = await device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'solve' },
		});
		const group = device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [output, args].map((buffer, binding) => ({ resource: { buffer }, binding })),
		});
		const truth = Array(8).fill(0);
		for (let u = 0; u < 512; u++)
			for (let x = 256 + u; x < 1280 + u; x++) {
				const c = x >> 8;
				truth[c] += 15 / (16 * 512 * 1024);
				truth[c + 1] += 1 / (16 * 512 * 1024);
			}
		function score(values, n) {
			let l2 = 0,
				joint = 0,
				diag = 0,
				observed = 0,
				negative = 0,
				peak = 0;
			const ref = truth.slice(2, 6).reduce((a, b) => a + b);
			for (let row = 0; row < rows; row++) {
				const mean = Array(8).fill(0),
					sums = Array(8).fill(0);
				const byRep = [];
				for (let i = 0; i < 8; i++) {
					let total = 0;
					const v = [];
					for (let c = 0; c < 8; c++) {
						const k = ((row * 8 + i) * 8 + c) * 2;
						const d = (values[k] + (values[k + 1] | 0) * 2 ** 32) / (n * units);
						total += d;
						v.push(d);
						mean[c] += d / 8;
						if (c >= 2 && c < 6) sums[i] += d;
					}
					byRep.push(v);
					if (total !== 1) throw Error('root mass lost');
				}
				const region = mean.slice(2, 6).reduce((a, b) => a + b);
				observed += (region - ref) ** 2;
				for (let c = 0; c < 8; c++) {
					if (mean[c] < 0) negative++;
					l2 += (mean[c] - truth[c]) ** 2;
					if (c === 4) peak += (mean[c] - truth[c]) ** 2;
					joint += (sums[c] - region) ** 2 / 56;
					for (let j = 2; j < 6; j++) diag += (byRep[c][j] - mean[j]) ** 2 / 56;
				}
			}
			return {
				field: Math.sqrt(l2 / (rows * truth.reduce((a, b) => a + b * b, 0))),
				peak: Math.sqrt(peak / rows) / truth[4],
				jointOverRms: Math.sqrt(joint / observed),
				independentOverRms: Math.sqrt(diag / observed),
				negative,
			};
		}
		const arms = [
			[0, 128],
			[1, 16],
			[2, 8],
			[2, 16],
			[2, 32],
			[2, 128],
		];
		const results = arms.map(([m, n]) => ({
			method: ['point', 'correction', 'partition'][m],
			n,
			times: [],
		}));
		for (let k = -1; k < 24; k++)
			for (let i = 0; i < arms.length; i++) {
				const j = k % 2 ? arms.length - 1 - i : i;
				const [m, n] = arms[j];
				const start = performance.now();
				device.queue.writeBuffer(args, 0, new Uint32Array([m, n, 0, 0]));
				const enc = device.createCommandEncoder(),
					pass = enc.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups((rows * reps) / 64);
				pass.end();
				if (k === -1) enc.copyBufferToBuffer(output, 0, stage, 0, bytes);
				device.queue.submit([enc.finish()]);
				await device.queue.onSubmittedWorkDone();
				if (k >= 0) results[j].times.push(+(performance.now() - start).toFixed(2));
				else {
					await stage.mapAsync(GPUMapMode.READ);
					results[j].metrics = score(new Uint32Array(stage.getMappedRange()), n);
					stage.unmap();
				}
			}
		device.destroy();
		return {
			vendor: adapter.info.vendor,
			architecture: adapter.info.architecture,
			rows,
			bytes,
			truth,
			results,
		};
	});
	console.log(JSON.stringify({ browser: browser.version(), ...result }, null, 2));
} finally {
	await browser?.close();
	server.close();
}
