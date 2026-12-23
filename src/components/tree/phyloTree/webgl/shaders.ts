/**
 * WebGL2 GLSL ES 3.00 shaders for instanced anti-aliased phylogenetic tree rendering:
 *  1. Segment shader: SDF capsules (round caps) and oriented boxes (butt caps)
 *     for branch stems, rectangular tees, tessellated radial arcs, and confidence intervals.
 *  2. Tip shader: SDF filled + stroked circles matching SVG's centered-stroke circle model.
 */

export const SEGMENT_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad corners in [-1, 1] x [-1, 1] (TRIANGLE_STRIP)
layout(location = 0) in vec2 a_corner;

// Per-instance geometry: p0(x,y), p1(x,y), (strokeWidth, capStyle: 1=round, 0=butt)
layout(location = 1) in vec2 a_p0;
layout(location = 2) in vec2 a_p1;
layout(location = 3) in vec2 a_widthCap;

// Per-instance normalized RGBA color (UNSIGNED_BYTE)
layout(location = 4) in vec4 a_color;

uniform vec2 u_resolution;
uniform float u_dpr;

out vec2 v_local;   // x: along segment from p0 (in CSS px), y: perpendicular offset (in CSS px)
out float v_len;
out float v_hw;
out float v_cap;
out vec4 v_color;

void main() {
  float width = a_widthCap.x;
  float cap = a_widthCap.y;

  // Cull hidden or zero-width segments in vertex stage
  if (a_color.a <= 0.0 || width <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 delta = a_p1 - a_p0;
  float len = length(delta);

  // Butt-capped zero-length segment draws nothing
  if (len <= 1e-4 && cap < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 tangent = len > 1e-4 ? (delta / len) : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);

  float hw = 0.5 * width;
  float aa = 1.0 / max(u_dpr, 1.0);
  float endPad = cap * hw + aa;
  float sidePad = hw + aa;

  // Map a_corner.x in [-1, 1] to [-endPad, len + endPad]
  float along = mix(-endPad, len + endPad, 0.5 * (a_corner.x + 1.0));
  float perp = a_corner.y * sidePad;

  vec2 pos = a_p0 + tangent * along + normal * perp;
  vec2 ndc = (pos / u_resolution) * 2.0 - 1.0;
  ndc.y = -ndc.y;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = vec2(along, perp);
  v_len = len;
  v_hw = hw;
  v_cap = cap;
  v_color = a_color;
}
`;

export const SEGMENT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_len;
in float v_hw;
in float v_cap;
in vec4 v_color;

uniform float u_dpr;
uniform float u_alphaScale;

out vec4 fragColor;

void main() {
  float dist;
  if (v_cap > 0.5) {
    // Round-capped capsule SDF
    float dx = max(0.0, max(-v_local.x, v_local.x - v_len));
    dist = length(vec2(dx, v_local.y)) - v_hw;
  } else {
    // Butt-capped oriented rectangle SDF
    float dx = max(-v_local.x, v_local.x - v_len);
    float dy = abs(v_local.y) - v_hw;
    vec2 q = vec2(dx, dy);
    dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  }

  float cov = clamp(0.5 - dist * u_dpr, 0.0, 1.0);
  if (cov <= 0.0) discard;

  float alpha = v_color.a * cov * u_alphaScale;
  fragColor = vec4(v_color.rgb * alpha, alpha);
}
`;

export const TIP_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad corners in [-1, 1] x [-1, 1] (TRIANGLE_STRIP)
layout(location = 0) in vec2 a_corner;

// Per-instance geometry: center(cx, cy), radius(r)
layout(location = 1) in vec2 a_center;
layout(location = 2) in float a_radius;

// Per-instance normalized RGBA fill & stroke (UNSIGNED_BYTE)
layout(location = 3) in vec4 a_fill;
layout(location = 4) in vec4 a_stroke;

uniform vec2 u_resolution;
uniform float u_dpr;
uniform float u_strokeWidth;

out vec2 v_local;
out float v_radius;
out vec4 v_fill;
out vec4 v_stroke;

void main() {
  if (a_radius <= 0.0 || (a_fill.a <= 0.0 && a_stroke.a <= 0.0)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float aa = 1.0 / max(u_dpr, 1.0);
  float extent = a_radius + 0.5 * u_strokeWidth + aa;
  vec2 offset = a_corner * extent;
  vec2 pos = a_center + offset;
  vec2 ndc = (pos / u_resolution) * 2.0 - 1.0;
  ndc.y = -ndc.y;

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = offset;
  v_radius = a_radius;
  v_fill = a_fill;
  v_stroke = a_stroke;
}
`;

export const TIP_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_radius;
in vec4 v_fill;
in vec4 v_stroke;

uniform float u_dpr;
uniform float u_strokeWidth;

out vec4 fragColor;

void main() {
  float dist = length(v_local);
  float halfSW = 0.5 * u_strokeWidth;
  float outerEdge = v_radius + halfSW;
  float innerEdge = v_radius - halfSW;

  float outerAlpha = clamp(0.5 + (outerEdge - dist) * u_dpr, 0.0, 1.0);
  if (outerAlpha <= 0.0) discard;

  float strokeMix = u_strokeWidth > 0.0
    ? clamp(0.5 + (dist - innerEdge) * u_dpr, 0.0, 1.0)
    : 0.0;

  vec4 col = mix(v_fill, v_stroke, strokeMix);
  float alpha = col.a * outerAlpha;
  fragColor = vec4(col.rgb * alpha, alpha);
}
`;

export function compileProgram(
  gl: WebGL2RenderingContext,
  vertexSrc: string,
  fragmentSrc: string,
): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) {
    throw new Error("Failed to allocate WebGL2 shaders");
  }
  gl.shaderSource(vs, vertexSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Vertex shader compile error: ${log}`);
  }

  gl.shaderSource(fs, fragmentSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Fragment shader compile error: ${log}`);
  }

  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("Failed to create WebGL2 program");
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${log}`);
  }
  return prog;
}
