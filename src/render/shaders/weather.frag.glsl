// weather.frag.glsl — the cloud weather map: a camera-centred, 16 km periodic
// coverage field, thresholded so the area fraction of cloud equals the cover.
//
//   mode 0  the raw coverage field (read back to build the histogram)
//   mode 1  the map itself: R coverage, A dome
//
// The window is 16 km because the camera looks up 22.55-60 degrees into a
// 0.8-3.2 km shell: all visible cloud is within ~10 km. The field is periodic
// over the window, so its histogram does not depend on where the window sits
// and the map's repeat has no seam.

uniform vec2 uOrigin;     // the window's world origin, m
uniform float uExtent;    // the window's side, m
uniform float uTexels;    // texels per side
uniform vec2 uDrift;      // the weather drift, m
uniform float uThreshold; // the coverage quantile, in 1/256 field units
uniform float uCover;     // the requested cover, 0-1
uniform int uMode;        // 0 = field, 1 = map

in vec2 vUv;
out vec4 fragColor;

// The coverage noise at a texel, [0, 1]: 3 octaves of periodic Perlin on a
// lattice that wraps every 16 km (4 base cells), minus the drift.
float coverageField(vec2 texel) {
  vec2 xz = uOrigin + (texel + 0.5) * (uExtent / uTexels);
  vec2 q = (xz - uDrift) / 4000.0;
  float n = fbm3Periodic(vec3(q.x, q.y, 0.31), 4, 3);
  return clamp(0.5 + 0.5 * n / 0.385, 0.0, 1.0);
}

void main() {
  float field = coverageField(floor(gl_FragCoord.xy));
  if (uMode == 0) {
    fragColor = vec4(field, 0.0, 0.0, 1.0);
    return;
  }

  // The coverage ramps from 1 to 0 over a soft band around the threshold, so
  // blob edges are soft; the dome factor rises from 0 at the cloud edge to 1
  // deep inside a blob, which is what rounds a pile off instead of leaving a
  // prism.
  float f = field * 256.0;
  float edge = (f - uThreshold) / (0.18 * 256.0);
  float coverage = clamp(0.5 + edge, 0.0, 1.0);
  if (uCover >= 0.995) {
    coverage = 1.0;
  } else if (uCover <= 0.005) {
    coverage = 0.0;
  }
  float dome = clamp((f - uThreshold) / (0.30 * 256.0), 0.0, 1.0);
  fragColor = vec4(coverage, 0.0, 0.0, dome);
}
