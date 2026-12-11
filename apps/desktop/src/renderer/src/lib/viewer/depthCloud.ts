/**
 * The displaced point cloud the live depth preview draws: a fixed grid of
 * points, and the shaders that push each one along Z by the depth texture and
 * paint it with the camera color at the same uv.
 */

/**
 * The grid's positions (a plane spanning -1..1 in x and y, at z 0) and uvs,
 * `size` points on a side. Row 0 is the top of the image, so it maps to the top
 * of the plane (y = 1) with v = 0.
 */
export function pointGrid(size: number): { positions: Float32Array; uvs: Float32Array } {
  const count = size * size
  const positions = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)

  let v = 0
  let u = 0
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const fx = x / (size - 1)
      const fy = y / (size - 1)
      // Row 0 is the top of the image, so map it to the top of the plane.
      positions[v] = fx * 2 - 1
      positions[v + 1] = 1 - fy * 2
      positions[v + 2] = 0
      uvs[u] = fx
      uvs[u + 1] = fy
      v += 3
      u += 2
    }
  }
  return { positions, uvs }
}

export const DEPTH_VERTEX_SHADER = /* glsl */ `
  uniform sampler2D depthMap;
  uniform float zScale;
  uniform float pointSize;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    float d = texture2D(depthMap, uv).r;
    vec3 displaced = vec3(position.x, position.y, (d - 0.5) * zScale);
    vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = pointSize * (2.0 / max(-mvPosition.z, 0.05));
  }
`

export const DEPTH_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D colorMap;
  varying vec2 vUv;
  void main() {
    gl_FragColor = vec4(texture2D(colorMap, vUv).rgb, 1.0);
    // The color texture is tagged sRGB, so sampling decodes it to linear. A
    // ShaderMaterial must convert back to the output color space itself, or the
    // whole cloud renders too dark.
    #include <colorspace_fragment>
  }
`
