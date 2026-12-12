/**
 * Images for the tracker's colour term: for every pyramid level, a vec4 per
 * pixel of intensity (0 to 1), its x and y gradients (central differences,
 * per pixel) and the level's depth. The colour frame must be registered to
 * the depth frame, pixel for pixel, at fixed calibration; nothing here
 * estimates or adjusts that calibration.
 *
 * Intensity at a level is the box average of the full-resolution pixels it
 * covers, which keeps it centred the way `atLevel` moves the principal
 * point. Each level reads the colour frame directly, so the levels need no
 * chain of passes.
 */

export const IMAGE_STRUCT = /* wgsl */ `
struct ImageLevel {
  srcWidth: u32, srcHeight: u32, factor: u32, pad0: u32,
  width: u32, height: u32, pad1: u32, pad2: u32,
}`

export const IMAGE_WGSL = /* wgsl */ `
${IMAGE_STRUCT}
@group(0) @binding(0) var<uniform> ip: ImageLevel;
@group(0) @binding(1) var<storage, read> colour: array<u32>;
@group(0) @binding(2) var<storage, read> depth: array<f32>;
@group(0) @binding(3) var<storage, read_write> image: array<vec4<f32>>;

/** Mean luminance of the source block under level pixel (x, y), clamped to the level. */
fn intensity(x: i32, y: i32) -> f32 {
  let cx = u32(clamp(x, 0, i32(ip.width) - 1));
  let cy = u32(clamp(y, 0, i32(ip.height) - 1));
  var sum = 0.0;
  for (var dy = 0u; dy < ip.factor; dy++) {
    let row = (cy * ip.factor + dy) * ip.srcWidth + cx * ip.factor;
    for (var dx = 0u; dx < ip.factor; dx++) {
      let c = unpack4x8unorm(colour[row + dx]);
      sum += 0.299 * c.x + 0.587 * c.y + 0.114 * c.z;
    }
  }
  return sum / f32(ip.factor * ip.factor);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= ip.width || g.y >= ip.height) { return; }
  let x = i32(g.x);
  let y = i32(g.y);
  var gx = 0.0;
  var gy = 0.0;
  // No gradient on the border row and column, where one side is missing.
  if (x > 0 && x < i32(ip.width) - 1) { gx = 0.5 * (intensity(x + 1, y) - intensity(x - 1, y)); }
  if (y > 0 && y < i32(ip.height) - 1) { gy = 0.5 * (intensity(x, y + 1) - intensity(x, y - 1)); }
  let i = g.y * ip.width + g.x;
  image[i] = vec4<f32>(intensity(x, y), gx, gy, depth[i]);
}`
