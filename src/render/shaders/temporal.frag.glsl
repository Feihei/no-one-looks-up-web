// temporal.frag.glsl — the temporal resolve.
//
// The cloud march runs at half resolution and is noisy, so the frame is
// accumulated: the history is reprojected through the previous frame's view
// matrix, clamped to the neighbourhood of the current pixel, and blended in.
//
// The resolve pass writes linear radiance, so the whole pass is linear: the
// sRGB encode happens once, in the blit that follows.

precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform sampler2D uDepth;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform vec2 uTexel;
uniform float uBlend;
uniform float uHasHistory;
uniform float uNear;
uniform float uFar;

// The view distance of a depth sample, in metres.
float linearDepth(float depth) {
  float z = depth * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

void main() {
  vec3 current = texture(uCurrent, vUv).rgb;

  // The neighbourhood the history is clamped to: the min and max of the
  // 3x3 around the pixel. Anything outside it is a disocclusion and is
  // dropped rather than smeared.
  //
  // The neighbours across a silhouette are left out of the clamp. A bright
  // sky next to a dark wall would otherwise let the history carry the sky's
  // brightness into the wall, and the wall's edge would glow.
  float centerZ = linearDepth(texture(uDepth, vUv).r);
  float tolerance = max(centerZ * 0.05, 1.0);
  vec3 lo = current;
  vec3 hi = current;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 uv = vUv + vec2(float(x), float(y)) * uTexel;
      float z = linearDepth(texture(uDepth, uv).r);
      if (abs(z - centerZ) > tolerance) continue;
      vec3 s = texture(uCurrent, uv).rgb;
      lo = min(lo, s);
      hi = max(hi, s);
    }
  }

  float weight = 0.0;
  vec3 history = current;
  if (uHasHistory > 0.5) {
    // The world position of this pixel, reprojected into the previous
    // frame's screen space.
    float depth = texture(uDepth, vUv).r;
    vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 world = uInvViewProj * ndc;
    world /= world.w;
    vec4 previous = uPrevViewProj * world;

    if (previous.w > 0.0) {
      vec2 prevUv = (previous.xy / previous.w) * 0.5 + 0.5;
      if (prevUv.x > 0.0 && prevUv.x < 1.0 && prevUv.y > 0.0 && prevUv.y < 1.0) {
        history = clamp(texture(uHistory, prevUv).rgb, lo, hi);
        // Fast pixels trust the history less. The clamp alone cannot tell a
        // disocclusion from a fast-moving surface, so a walk would drag a
        // ghost of the old frame across every wall it passes; the blend now
        // dies with the square of the reprojection distance, and the sky —
        // which barely moves per frame — keeps its full accumulation.
        vec2 shift = prevUv - vUv;
        weight = uBlend * exp(-dot(shift, shift) * 1200.0);
      }
    }
  }

  fragColor = vec4(mix(current, history, weight), 1.0);
}
