/** WS8 · the mixing step of `transport/random.ts`, and a word as a number below one. */
export const HASH_WGSL = /* wgsl */ `
fn hashed(v: u32) -> u32 {
	var x = (v ^ (v >> 16u)) * 0x7feb352du;
	x = (x ^ (x >> 15u)) * 0x846ca68bu;
	return x ^ (x >> 16u);
}
fn unit(v: u32) -> f32 { return min(f32(v) * 2.3283064365386963e-10, 0.99999994); }
`;

/** WS8 · the even random numbers of \`transport/pixel-sampler.ts\`, bit for bit. */
export const RANDOM_WGSL = /* wgsl */ `${HASH_WGSL}
struct Draws { seed: u32, index: u32, dimension: u32, shuffled: u32 }

fn scrambled(v: u32, seed: u32) -> u32 {
	var x = reverseBits(v) + seed;
	x ^= x * 0x6c50b47cu;
	x ^= x * 0xb82f1e52u;
	x ^= x * 0xc7afe638u;
	x ^= x * 0x8d22f6e6u;
	return reverseBits(x);
}
fn sobolWord(i: u32) -> u32 { return geometry[u.sobol + (i >> 2u)][i & 3u]; }
fn sobol(index: u32, dimension: u32) -> u32 {
	let at = dimension << 10u;
	return sobolWord(at + (index & 255u)) ^ sobolWord(at + 256u + ((index >> 8u) & 255u))
		^ sobolWord(at + 512u + ((index >> 16u) & 255u)) ^ sobolWord(at + 768u + (index >> 24u));
}
fn draw(r: ptr<function, Draws>) -> f32 {
	let within = (*r).dimension & 3u;
	if (within == 0u) {
		(*r).shuffled = scrambled((*r).index, hashed((*r).seed ^ hashed((*r).dimension + 1u)));
	}
	let v = scrambled(sobol((*r).shuffled, within), hashed((*r).seed ^ hashed(~(*r).dimension)));
	(*r).dimension += 1u;
	return unit(v);
}
fn spreadBits(v: u32) -> u32 {
	var x = (v | (v << 8u)) & 0x00ff00ffu;
	x = (x | (x << 4u)) & 0x0f0f0f0fu;
	x = (x | (x << 2u)) & 0x33333333u;
	return (x | (x << 1u)) & 0x55555555u;
}
fn drawsOf(seed: u32, x: u32, y: u32, sample: u32) -> Draws {
	let z = spreadBits(x) + 2u * spreadBits(y);
	return Draws(seed, z * u.block + sample, 0u, 0u);
}
/** The one independent number of a pixel (\`transport/random.ts\`): the turn of its wavelengths. */
fn rotationOf(seed: u32, pixel: u32) -> f32 {
	let base = hashed(seed ^ hashed(pixel ^ hashed(0x7fffffffu + 0x9e3779b9u)));
	return unit(hashed(base ^ hashed(0x2545f491u)));
}
`;
