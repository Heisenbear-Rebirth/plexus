// Liquid Glass for the island, drawn with WebGL 2 over a picture of the
// screen behind it. A transparent window cannot blur or bend what is behind
// it on Windows, so the desktop app gives the island the screen behind it
// (the island itself is excluded from capture): the region under it from the
// native reader, or Chromium's capture of the display. This renderer draws the
// glass from that:
//  - lensing: a circular bevel of `thickness` px bends the backdrop at the
//    rim, gathering what lies just outside the shape;
//  - frost: a golden-angle blur over a mipmapped backdrop;
//  - dispersion: red and blue split slightly where the rim bends most;
//  - specular: a thin rim line, brightest on edges facing the light, with a
//    fainter echo on the opposite edge, and a soft glow inside the rim;
//  - tint and darkening, so white content stays legible on any backdrop.
// Without a backdrop it draws a smoky glass of the same shape.
const VERTEX = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;

const GLASS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcSize;
uniform float u_srcScale;      // texels per DIP
uniform vec2 u_srcOrigin;      // where the backdrop texture starts on the display, DIP
uniform float u_bgra;          // 1 when the pixels arrived as BGRA
uniform vec2 u_origin;         // shape's top-left on the captured display, DIP
uniform vec2 u_size;           // shape size, DIP
uniform float u_radius, u_dpr, u_bufferH, u_hasSource;
uniform float u_thickness, u_refraction, u_dispersion, u_blur, u_specular, u_dim, u_tintAmount, u_press;
uniform vec3 u_tint;
uniform vec2 u_light;          // unit vector towards the light, y down
out vec4 outColor;

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
vec3 backdrop(vec2 dip, float lod) {
  vec2 uv = (u_origin + dip - u_srcOrigin) * u_srcScale / u_srcSize;
  vec4 texel = textureLod(u_src, clamp(uv, vec2(0.0), vec2(1.0)), lod);
  return u_bgra > 0.5 ? texel.bgr : texel.rgb;
}
vec3 frosted(vec2 dip, float radius) {
  if (radius < 0.5) return backdrop(dip, 0.0);
  float lod = log2(max(1.0, radius * u_srcScale * 0.35));
  vec3 sum = vec3(0.0); float total = 0.0;
  for (int i = 0; i < 14; i++) {
    float f = float(i) + 0.5, angle = f * 2.39996, reach = sqrt(f / 14.0) * radius, weight = 1.0 - f / 15.0;
    sum += backdrop(dip + vec2(cos(angle), sin(angle)) * reach, lod) * weight; total += weight;
  }
  return sum / total;
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, u_bufferH - gl_FragCoord.y) / u_dpr;
  vec2 hs = u_size * 0.5, c = p - hs;
  float r = min(u_radius, min(hs.x, hs.y));
  float d = box(c, hs, r);
  if (d > 1.0) discard;
  vec2 n = vec2(box(c + vec2(0.5, 0.0), hs, r) - box(c - vec2(0.5, 0.0), hs, r), box(c + vec2(0.0, 0.5), hs, r) - box(c - vec2(0.0, 0.5), hs, r));
  n = length(n) > 1e-4 ? normalize(n) : vec2(0.0);
  float thick = max(1.0, min(u_thickness, min(hs.x, hs.y)));
  float rim = 1.0 - clamp(-d / thick, 0.0, 1.0);
  float bend = 1.0 - sqrt(max(0.0, 1.0 - rim * rim));
  vec2 offset = n * (u_refraction * thick * 1.6 + u_press * 5.0) * bend;
  vec3 color = vec3(0.11, 0.11, 0.12);
  if (u_hasSource > 0.5) {
    color = frosted(p + offset, u_blur);
    if (u_dispersion > 0.001) {
      float k = u_dispersion * 0.4, amount = clamp(bend * 2.2, 0.0, 1.0) * (u_blur < 0.5 ? 1.0 : 0.6);
      vec3 split = vec3(backdrop(p + offset * (1.0 + k), 0.0).r, color.g, backdrop(p + offset * (1.0 - k), 0.0).b);
      color = mix(color, split, amount);
    }
  }
  color = mix(color, u_tint, u_tintAmount);
  color *= 1.0 - u_dim;
  color += vec3(0.05) * bend;
  float inside = max(-d, 0.0), facing = dot(n, u_light);
  float line = exp(-inside / 1.1), glow = exp(-inside / (thick * 0.45));
  float spec = line * (0.12 + 0.88 * pow(max(facing, 0.0), 1.6)) + line * 0.38 * pow(max(-facing, 0.0), 2.2) + glow * 0.16 * max(facing, 0.0);
  color += vec3(u_specular * spec);
  float alpha = clamp(0.5 - d, 0.0, 1.0);
  outColor = vec4(color * alpha, alpha);
}`;

// Mean brightness of the backdrop under the shape, for adaptive darkening.
const AVERAGE = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcSize, u_origin, u_size;
uniform float u_srcScale, u_bgra;
uniform vec2 u_srcOrigin;
out vec4 outColor;
void main() {
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 3; y++) for (int x = 0; x < 6; x++) {
    vec2 dip = u_size * vec2((float(x) + 0.5) / 6.0, (float(y) + 0.5) / 3.0);
    sum += textureLod(u_src, clamp((u_origin + dip - u_srcOrigin) * u_srcScale / u_srcSize, vec2(0.0), vec2(1.0)), 3.0).rgb;
  }
  outColor = vec4(u_bgra > 0.5 ? (sum / 18.0).bgr : sum / 18.0, 1.0);
}`;

function compile(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Liquid Glass shader: ' + gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'a_position'); gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Liquid Glass program: ' + gl.getProgramInfoLog(program));
  const uniforms = {};
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(program, i); uniforms[name] = gl.getUniformLocation(program, name); }
  return { program, uniforms };
}

export function createLiquidGlass(canvas) {
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error('WebGL 2 is not available');
  const glass = compile(gl, VERTEX, GLASS), average = compile(gl, VERTEX, AVERAGE);
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  const probe = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, probe);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const probeBuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, probeBuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probe, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let source = { width: 0, height: 0, ready: false }, lost = false;
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); lost = true; });

  return {
    get lost() { return lost; },
    // Whether a backdrop has arrived; without one the glass is a flat grey.
    get hasSource() { return source.ready; },
    // A new frame of the backdrop: a video, image or canvas the size of the
    // captured display, at `scale` texels per DIP.
    // Raw pixels of a region of the display (the native backdrop reader):
    // `origin` is where the region starts on the display, in DIP.
    uploadPixels(pixels, width, height, { scale, origin, bgra = true }) {
      if (lost || !width || !height) return;
      gl.bindTexture(gl.TEXTURE_2D, texture); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      if (width !== source.width || height !== source.height) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.generateMipmap(gl.TEXTURE_2D);
      source = { width, height, scale, origin, bgra, ready: true };
    },
    upload(image, width, height, scale) {
      if (lost || !width || !height) return;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (width !== source.width || height !== source.height) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      source = { width, height, scale, origin: [0, 0], bgra: false, ready: true };
    },
    clearSource() { source = { width: 0, height: 0, ready: false }; },
    // state: { width, height, radius (DIP), origin [x, y] DIP on the captured
    // display, dpr, light [x, y], press 0–1, uniforms from glassUniforms() }
    render(state) {
      if (lost) return;
      const dpr = state.dpr, bufferW = canvas.width, bufferH = canvas.height;
      const w = Math.min(bufferW, Math.ceil(state.width * dpr)), h = Math.min(bufferH, Math.ceil(state.height * dpr));
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, bufferW, bufferH);
      gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, bufferH - h, w, h);
      const u = glass.uniforms, g = state.uniforms;
      gl.useProgram(glass.program);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture); gl.uniform1i(u.u_src, 0);
      gl.uniform2f(u.u_srcSize, Math.max(1, source.width), Math.max(1, source.height)); gl.uniform1f(u.u_srcScale, source.scale || 1);
      gl.uniform2f(u.u_srcOrigin, ...(source.origin || [0, 0])); gl.uniform1f(u.u_bgra, source.bgra ? 1 : 0);
      gl.uniform2f(u.u_origin, state.origin[0], state.origin[1]); gl.uniform2f(u.u_size, state.width, state.height);
      gl.uniform1f(u.u_radius, state.radius); gl.uniform1f(u.u_dpr, dpr); gl.uniform1f(u.u_bufferH, bufferH);
      gl.uniform1f(u.u_hasSource, source.ready ? 1 : 0);
      gl.uniform1f(u.u_thickness, g.thickness); gl.uniform1f(u.u_refraction, g.refraction); gl.uniform1f(u.u_dispersion, g.dispersion);
      gl.uniform1f(u.u_blur, g.blur); gl.uniform1f(u.u_specular, g.specular); gl.uniform1f(u.u_dim, state.dim ?? g.dim);
      gl.uniform1f(u.u_tintAmount, g.tintAmount); gl.uniform3f(u.u_tint, ...g.tint); gl.uniform1f(u.u_press, state.press || 0);
      gl.uniform2f(u.u_light, state.light[0], state.light[1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    // Mean luminance (0–1) of the backdrop under the shape, or null.
    luminance(state) {
      if (lost || !source.ready) return null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, probeBuffer); gl.viewport(0, 0, 1, 1); gl.disable(gl.SCISSOR_TEST);
      const u = average.uniforms; gl.useProgram(average.program);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture); gl.uniform1i(u.u_src, 0);
      gl.uniform2f(u.u_srcSize, source.width, source.height); gl.uniform1f(u.u_srcScale, source.scale || 1);
      gl.uniform2f(u.u_srcOrigin, ...(source.origin || [0, 0])); gl.uniform1f(u.u_bgra, source.bgra ? 1 : 0);
      gl.uniform2f(u.u_origin, state.origin[0], state.origin[1]); gl.uniform2f(u.u_size, state.width, state.height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const pixel = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return (0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2]) / 255;
    },
    resize(cssWidth, cssHeight, dpr) {
      const width = Math.ceil(cssWidth * dpr), height = Math.ceil(cssHeight * dpr);
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      canvas.style.width = cssWidth + 'px'; canvas.style.height = cssHeight + 'px';
    },
    destroy() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
