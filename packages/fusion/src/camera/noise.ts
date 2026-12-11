/**
 * Depth noise of a structured-light sensor, from Nguyen, Izadi and Lovell,
 * "Modeling Kinect Sensor Noise for Improved 3D Reconstruction and Tracking"
 * (3DIMPVT 2012), fitted for the Kinect v1. The Astra Pro uses the same kind
 * of projector and sensor; until it is measured on the owner's unit these
 * curves stand in.
 *
 *   axial   sigma_z(z, t) = 0.0012 + 0.0019 (z - 0.4)^2
 *                           + (0.0001 / sqrt(z)) t^2 / (pi/2 - t)^2   metres
 *   lateral sigma_L(t)    = 0.8 + 0.035 t / (pi/2 - t)                 pixels
 *
 * with z the depth in metres and t the angle between the surface normal and
 * the camera ray. Past about 70 degrees the axial term explodes (7 mm at 80
 * degrees and 0.8 m), so such readings are not fused.
 */

export const MAX_INCIDENCE = (70 * Math.PI) / 180

export function axialSigma(z: number, incidence = 0): number {
  const d = z - 0.4
  let sigma = 0.0012 + 0.0019 * d * d
  if (incidence > 0) {
    const t = Math.min(incidence, Math.PI / 2 - 1e-3)
    const q = t / (Math.PI / 2 - t)
    sigma += (0.0001 / Math.sqrt(z)) * q * q
  }
  return sigma
}

export function lateralSigmaPixels(incidence = 0): number {
  const t = Math.min(incidence, Math.PI / 2 - 1e-3)
  return 0.8 + (0.035 * t) / (Math.PI / 2 - t)
}
