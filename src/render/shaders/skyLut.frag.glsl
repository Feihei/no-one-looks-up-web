// skyLut.frag.glsl — the sky's radiance per equirectangular texel.
//
// One scattering order: the sun's light attenuated on its way in, the air's
// scattering coefficient along the view ray, and the phase function between
// the two. The view ray's Rayleigh optical depth travels in the alpha channel,
// where the second scattering order picks it up.

uniform vec3 uSunDir;
uniform float uAltitude;

in vec2 vUv;
out vec4 fragColor;

void main() {
  vec3 dir = equirectDirection(vUv);
  vec3 ro = vec3(0.0, PLANET_R + uAltitude, 0.0);
  float od;
  vec3 radiance = skyRadiance(ro, dir, uSunDir, od);
  fragColor = vec4(radiance, od);
}
