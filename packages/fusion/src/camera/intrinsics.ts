/** A pinhole camera at one image size. */
export interface Intrinsics {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}

/**
 * The pinhole for an image halved `level` times. Pixel centres sit at
 * integer + 0.5, so halving maps a centre c to (c + 0.5) / 2 - 0.5.
 */
export function atLevel(k: Intrinsics, level: number): Intrinsics {
  let out = k
  for (let i = 0; i < level; i++) {
    out = {
      fx: out.fx / 2,
      fy: out.fy / 2,
      cx: (out.cx + 0.5) / 2 - 0.5,
      cy: (out.cy + 0.5) / 2 - 0.5,
      width: out.width >> 1,
      height: out.height >> 1,
    }
  }
  return out
}

/** Intrinsics from a 3x3 row-major matrix, as the sensor helper sends `k`. */
export function fromMatrix(
  k: ArrayLike<ArrayLike<number>>,
  width: number,
  height: number,
): Intrinsics {
  return { fx: k[0][0], fy: k[1][1], cx: k[0][2], cy: k[1][2], width, height }
}

/** The camera-space point of pixel (u, v) at depth z. */
export function backProject(
  k: Intrinsics,
  u: number,
  v: number,
  z: number,
): [number, number, number] {
  return [((u - k.cx) * z) / k.fx, ((v - k.cy) * z) / k.fy, z]
}
