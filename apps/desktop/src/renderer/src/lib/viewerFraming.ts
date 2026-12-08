/**
 * Pure decisions the 3D viewer makes when new content arrives, kept out of the
 * component so they can be tested without WebGL.
 */

/**
 * Whether mounting new content should move the camera to frame it.
 *
 * A finished result is framed every time it loads. A live, still-forming mesh is
 * framed only once per live session: each update is the same scene growing, and
 * snapping the camera back on every update made it impossible to orbit while
 * scanning.
 */
export function shouldReframe(opts: { keepView: boolean; framedThisSession: boolean }): boolean {
  return !opts.keepView || !opts.framedThisSession
}

/**
 * Shaded-material settings for a geometry. A mesh with a per-vertex color
 * attribute (a colored PLY from live reconstruction or a scan) is drawn with its
 * colors on a white base; anything else gets the neutral viewport color.
 */
export function meshMaterialColors(
  hasVertexColor: boolean,
  neutral: number,
): { color: number; vertexColors: boolean } {
  return hasVertexColor
    ? { color: 0xffffff, vertexColors: true }
    : { color: neutral, vertexColors: false }
}
