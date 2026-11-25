// resolve.frag.glsl — the full-resolution composite.
//
// The sky behind the layer, the layer's own scattered radiance and
// transmittance (the march runs at half resolution), the scene's aerial
// perspective, and the exposure and the tonemap.

precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
uniform sampler2D uCloud;
uniform sampler2D uSkyLut;
uniform sampler2D uSunLut;

uniform mat4 uInvViewProj;
uniform vec3 uCameraPos;
uniform vec3 uCameraForward;
uniform vec3 uSunDir;
uniform float uNear;
uniform float uFar;
uniform float uAltitude;
uniform float uExposure;
uniform float uSunIntensity;
uniform float uFogDistance;
uniform int uDebug;

const float SUN_RADIUS = 0.00465;
const float MAX_SUN_ALTITUDE = 8000.0;

vec3 sunColorAt(float altitude) {
  vec3 tr = texture(uSunLut, vec2(clamp(altitude / MAX_SUN_ALTITUDE, 0.0, 1.0), 0.5)).rgb;
  return tr * SUN_SCALE * uSunIntensity;
}

// The sky's radiance in a direction, with the sun's disc added.
vec3 skyColor(vec3 dir) {
  vec3 col = texture(uSkyLut, equirectUv(dir)).rgb;

  float ang = acos(clamp(dot(dir, uSunDir), -1.0, 1.0));
  float disc = 1.0 - smoothstep(SUN_RADIUS * 0.85, SUN_RADIUS * 1.15, ang);
  col += sunColorAt(uAltitude) * disc * 0.3;

  // Below the horizon the planet occludes the sky; the LUT holds the aerial
  // perspective toward the ground, which is far too bright to read as ground.
  vec3 ro = vec3(0.0, PLANET_R + uAltitude, 0.0);
  float g0, g1;
  if (raySphere(ro, dir, PLANET_R, g0, g1) && g1 > 0.0) {
    col *= 0.10;
  }
  return col;
}

vec3 aces(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec4 world = uInvViewProj * ndc;
  vec3 dir = normalize(world.xyz / world.w - uCameraPos);

  float depth = texture(uSceneDepth, vUv).r;
  float sceneDist = 1e9;
  if (depth < 1.0) {
    float z = depth * 2.0 - 1.0;
    float viewZ = (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
    sceneDist = viewZ / max(dot(dir, uCameraForward), 1e-4);
  }

  vec3 sky = skyColor(dir);
  vec3 background;
  if (depth < 1.0) {
    vec3 scene = texture(uSceneColor, vUv).rgb;
    // Aerial perspective: the dusk haze between the camera and the street.
    float haze = 1.0 - exp(-sceneDist / uFogDistance);
    background = mix(scene, sky * 0.85, haze);
  } else {
    background = sky;
  }

  vec4 cloud = texture(uCloud, vUv);
  if (uDebug > 0) {
    fragColor = vec4(toSrgb(clamp(cloud.rgb, 0.0, 1.0)), 1.0);
    return;
  }
  vec3 color = background * cloud.a + cloud.rgb;
  color *= uExposure;
  fragColor = vec4(toSrgb(aces(color)), 1.0);
}
