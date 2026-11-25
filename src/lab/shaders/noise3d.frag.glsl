// noise3d.frag.glsl — one z-slice of a cloud noise volume.
//
// The volumes are the game's own (adr-0007), with the Bevy build's recipe:
//   base   R Perlin-Worley, G/B/A Worley fBm at 8/16/32/64-cell octaves
//   detail R/G/B Worley fBm, the finest octave 16 m across
//
// Every channel tiles with the volume period, and the slice is written into a
// layer of a 3D render target, so the whole volume costs one draw per layer.

uniform float uSize;   // texels per side
uniform float uLayer;  // the slice being written
uniform int uKind;     // 0 = base, 1 = detail

in vec2 vUv;
out vec4 fragColor;

void main() {
  vec3 uvw = vec3(gl_FragCoord.xy / uSize, (uLayer + 0.5) / uSize);

  if (uKind == 0) {
    // Cell sizes 256 / 128 / 64 / 32 m over the base tile.
    float w8 = invertedWorley(uvw, 8);
    float w16 = invertedWorley(uvw, 16);
    float w32 = invertedWorley(uvw, 32);
    float w64 = invertedWorley(uvw, 64);
    float w128 = invertedWorley(uvw, 128);
    float perlin = clamp(0.5 + 0.5 * fbm3Periodic(uvw * 8.0, 8, 3) / 0.55, 0.0, 1.0);

    // The Perlin-Worley hybrid: Worley's cell edges dilated by Perlin's smooth
    // field, so the cloud's core keeps cellular billows and its outline is
    // smooth.
    float dilated = 0.625 * w8 + 0.25 * w32 + 0.125 * w64;
    float r = dilated + perlin * (1.0 - dilated);
    float g = 0.625 * w8 + 0.25 * w16 + 0.125 * w32;
    float b = 0.625 * w16 + 0.25 * w32 + 0.125 * w64;
    float a = 0.75 * w32 + 0.25 * w128;
    fragColor = vec4(r, g, b, a);
  } else {
    // Cell sizes 256 / 128 / 64 / 32 / 16 m over the detail tile.
    float w2 = invertedWorley(uvw, 2);
    float w4 = invertedWorley(uvw, 4);
    float w8 = invertedWorley(uvw, 8);
    float w16 = invertedWorley(uvw, 16);
    float w32 = invertedWorley(uvw, 32);
    fragColor = vec4(
      0.625 * w2 + 0.25 * w4 + 0.125 * w8,
      0.625 * w4 + 0.25 * w8 + 0.125 * w16,
      0.5 * w16 + 0.5 * w32,
      1.0
    );
  }
}
