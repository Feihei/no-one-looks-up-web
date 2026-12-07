// skyMs.frag.glsl — the second scattering order, and an optional dusk grade.
//
// One scattering leaves the upper sky dead: the sunlight that reaches the
// high air has been reddened on its way in, so the sky reads grey-green
// instead of blue. Real skies get their blue from light that bounced more
// than once, which the first order cannot produce.
//
// The second order is approximated as an isotropic source: the sky's own
// average radiance lights the air a second time, weighted by the Rayleigh
// coefficient (so the added light is blue) and attenuated by the view ray's
// own extinction (so the horizon keeps its warm glow and only the high sky
// turns blue).
//
// The violet is not painted on: it is what the ozone layer in
// `atmosphere.glsl` leaves behind. The grade below is an art layer that can
// replace the hue the model produced with a hand-picked one, and it is off by
// default (`uGrade` 0) — the physical sky is the base and the grade is only
// a correction on top of it.

uniform sampler2D uSkyLut; // first order: rgb = radiance, a = view optical depth
uniform vec3 uMsSource;    // the sky's average radiance, the second bounce's source
uniform float uGain;
uniform vec3 uSunDir;      // where the sun is, for the amber around it

uniform vec3 uTwilightColor;       // the rose, low down
uniform vec3 uTwilightMidColor;    // the violet, in the middle
uniform vec3 uTwilightZenithColor; // the indigo, at the zenith
uniform vec3 uAmberColor;          // the glare's colour, around the sun
uniform float uTwilightLow;        // the rose → violet turn, in radians
uniform float uTwilightMid;        // the violet → indigo turn, in radians
uniform float uTwilightHigh;       // where the indigo is reached, in radians
uniform float uGrade;              // how much of the dusk grade the sky takes

in vec2 vUv;
out vec4 fragColor;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  vec4 s = texture(uSkyLut, vUv);
  float od = s.a;

  // The blue fill: the sky's own average radiance, weighted by the Rayleigh
  // coefficient and attenuated by the view ray's extinction.
  vec3 fill = uMsSource * BETA_R * od * uGain * exp(-BETA_R * od);
  vec3 base = s.rgb + fill;

  // The hue target. The LUT's latitude is the elevation, so the target
  // turns with the height: rose over the horizon, violet through the
  // middle, indigo at the zenith.
  float lat = (vUv.y * 2.0 - 1.0) * PI * 0.5;
  vec3 dusk = mix(uTwilightColor, uTwilightMidColor, smoothstep(uTwilightLow, uTwilightMid, lat));
  dusk = mix(dusk, uTwilightZenithColor, smoothstep(uTwilightMid, uTwilightHigh, lat));

  // Around the sun the sky is the sunlight's own colour, and the direct
  // glare belongs there: the violet gives way to the amber.
  vec3 dir = equirectDirection(vUv);
  dusk = mix(dusk, uAmberColor, smoothstep(0.55, 0.97, dot(dir, uSunDir)));

  // The model's luminance, the dusk's hue.
  float lum = dot(base, LUMA);
  vec3 graded = dusk * (lum / max(dot(dusk, LUMA), 1e-6));

  // The grade owns the sky; below the horizon there is only ground.
  float weight = smoothstep(-0.3, -0.05, lat);
  fragColor = vec4(mix(base, graded, weight * uGrade), od);
}
