// Bounded, single-worker research kernels. Host checks all lengths and indices.
#![no_std]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { core::arch::wasm32::unreachable() }

#[no_mangle]
pub unsafe extern "C" fn scatter(input: *const i32, output: *mut i64, n: usize, cells: usize) {
    core::ptr::write_bytes(output, 0, cells * 3);
    for i in 0..n {
        let p = input.add(4*i);
        let dst = output.add(*p as usize * 3);
        for j in 0..3 { *dst.add(j) += *p.add(j+1) as i64; }
    }
}

#[no_mangle]
pub unsafe extern "C" fn clip(input: *const i32, output: *mut i32, n: usize) {
    for i in 0..n {
        let p = input.add(4*i);
        for y in 0..8 {
            let h = (i32::min(*p.add(3),y*1024+1024)-i32::max(*p.add(1),y*1024)).max(0);
            for x in 0..8 {
                let w = (i32::min(*p.add(2),x*1024+1024)-i32::max(*p,x*1024)).max(0);
                *output.add(i*64+(8*y+x) as usize) = w*h;
            }
        }
    }
}
