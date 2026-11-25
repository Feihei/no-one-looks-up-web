// blit.frag.glsl — the final copy to the canvas.
//
// The temporal pass leaves linear radiance in the history buffer; the canvas
// wants sRGB, and this is the one place that encodes it.

precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSource;

vec3 toSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec3 color = texture(uSource, vUv).rgb;
  fragColor = vec4(toSrgb(clamp(color, 0.0, 1.0)), 1.0);
}
