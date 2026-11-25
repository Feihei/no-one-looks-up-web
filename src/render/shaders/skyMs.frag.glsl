// skyMs.frag.glsl — the second scattering order.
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

uniform sampler2D uSkyLut; // first order: rgb = radiance, a = view optical depth
uniform vec3 uMsSource;    // the sky's average radiance, the second bounce's source
uniform float uGain;

in vec2 vUv;
out vec4 fragColor;

void main() {
  vec4 s = texture(uSkyLut, vUv);
  float od = s.a;
  vec3 ms = uMsSource * BETA_R * od * uGain * exp(-BETA_R * od);
  fragColor = vec4(s.rgb + ms, od);
}
