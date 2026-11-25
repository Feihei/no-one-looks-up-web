precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uSunDir;
uniform float uMaxAltitude;

void main() {
  float h = vUv.x * uMaxAltitude;
  vec3 p = vec3(0.0, PLANET_R + h, 0.0);
  fragColor = vec4(sunTransmittance(p, uSunDir), 1.0);
}
