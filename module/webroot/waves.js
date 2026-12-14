(() => {
  "use strict";

  const canvas = document.getElementById("waves");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const ranges = [
    ['density',   7.0, 22.0, 0.0230],
    ['thick',     0.20, 0.50, 0.0180],
    ['feather',   0.08, 0.34, 0.0260],
    ['warp',      0.10, 0.55, 0.0140],
    ['merge',     0.15, 0.75, 0.0110],
    ['core',      0.15, 0.90, 0.0165],
    ['bleed',     0.30, 0.90, 0.0200],
    ['bloom',     0.25, 0.85, 0.0150],
    ['speck',     0.15, 0.75, 0.0240],
    ['grain',     0.10, 0.40, 0.0300],
    ['zoom',      0.80, 1.50, 0.0085],
    ['vig',       0.08, 0.22, 0.0120],
    ['sat',       0.66, 0.99, 0.0130],
    ['lum',       0.34, 0.52, 0.0105],
    ['spin',     -0.28, 0.28, 0.0060],
    ['panx',     -0.18, 0.18, 0.0075],
    ['pany',     -0.14, 0.14, 0.0068],
    ['flow',     -0.055,0.055,0.0090]
  ];

  const vertex = `
attribute vec2 aPos;
void main(){ gl_Position = vec4(aPos,0.0,1.0); }
  `;

  const fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;
uniform vec2 uPan;
uniform vec4 uP1;
uniform vec4 uP2;
uniform vec4 uP3;
uniform vec4 uP4;
uniform vec3 uDeep;
uniform vec3 uBase;
uniform vec3 uLight;
uniform vec3 uVein;
uniform vec4 uC[12];
float hash21(vec2 p){
  vec3 p3 = fract(vec3(p.xyx)*0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0-2.0*f);
  float a = hash21(i);
  float b = hash21(i+vec2(1.0,0.0));
  float c = hash21(i+vec2(0.0,1.0));
  float d = hash21(i+vec2(1.0,1.0));
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for(int i=0;i<4;i++){
    v += a*vnoise(p);
    p = p*2.03 + vec2(19.7,7.3);
    a *= 0.5;
  }
  return v/0.9375;
}
void main(){
  vec2 frag = gl_FragCoord.xy;
  float mn = min(uRes.x,uRes.y);
  vec2 p = (frag - 0.5*uRes)/mn;
  float cr = cos(uP4.x), sr = sin(uP4.x);
  p = vec2(p.x*cr - p.y*sr, p.x*sr + p.y*cr);
  p = p/uP3.z + uPan;
  float t = uP4.w;
  vec2 sp = p + uP4.y*vec2(21.3,9.7);
  float n1 = fbm(sp*2.3 + vec2(t*0.050, t*0.017));
  float n2 = fbm(sp*2.3 + vec2(31.7,-17.3) - vec2(t*0.013, t*0.043));
  vec2 q = p + (vec2(n1,n2)-0.5)*2.0*uP1.w*0.19;
  float k = uP2.x*0.5 + 0.006;
  float f = 1024.0;
  for(int i=0;i<12;i++){
    vec4 c = uC[i];
    float d = length(q - c.xy) - c.z;
    float h = clamp(0.5 + 0.5*(d-f)/k, 0.0, 1.0);
    f = mix(d, f, h) - k*h*(1.0-h);
  }
  float tt = (f >= 0.0 ? f : f*uP2.y)*uP1.x + uP3.w;
  float fr = fract(tt);
  float e = min(fr, 1.0-fr)*2.0;
  float th = uP1.y;
  float fe = max(0.012, uP1.z);
  float vein = 1.0 - smoothstep(th, th+fe, e);
  float halo = 1.0 - smoothstep(th, th+fe*1.8, e);
  float glow = 1.0 - smoothstep(th, th+fe*3.5+0.22, e);
  float mot = fbm(sp*3.4 + vec2(5.1,9.7));
  vec3 col = mot < 0.5 ? mix(uDeep,uBase,mot*2.0) : mix(uBase,uLight,(mot-0.5)*2.0);
  col = mix(col, uVein, halo*uP2.z*0.45*(1.0-vein));
  col = mix(col, uVein, vein);
  col += uVein*glow*glow*uP2.w*0.22*(1.0-vein);
  float clu = vnoise(sp*13.0 + vec2(2.2,7.4));
  float spk = hash21(floor(q*620.0) + uP4.y*7.7);
  float thr = 1.0 - uP3.x*0.020*(0.25 + clu*1.6);
  if(spk > thr){ col *= mix(0.62, 0.30, vein); }
  else if(spk < uP3.x*0.0022){ col += (vec3(1.0)-col)*0.45; }
  col += (hash21(frag*0.75 + uP4.y) - 0.5)*uP3.y*0.10;
  vec2 sv = frag/uRes - 0.5;
  col *= 1.0 - uP4.z*dot(sv,sv)*1.6;
  gl_FragColor = vec4(clamp(col,0.0,1.0), 1.0);
}
  `;

  // The seed, channel ranges, drift, and centre motion come from New Text Document.html.
  function createSpecimen(seed) {
    let randomState = seed || 1;
    function random() {
      randomState = (randomState + 0x6D2B79F5) | 0;
      let bits = Math.imul(randomState ^ randomState >>> 15, 1 | randomState);
      bits = (bits + Math.imul(bits ^ bits >>> 7, 61 | bits)) ^ bits;
      return ((bits ^ bits >>> 14) >>> 0) / 4294967296;
    }

    const channels = ranges.map(([name, low, high, rate], index) => ({
      name, low, high, rate, offset: random() * 900, seed: (seed + index * 7919) | 0
    }));
    const values = { phase: random() };
    const hueStart = 0.30 + random() * 0.14;
    const textureSeed = random() * 64;
    const centers = Array.from({ length: 12 }, (_, i) => ({
      x: -1.2 + (i % 4 + 0.5) * 0.6 + (random() - 0.5) * 0.42,
      y: -0.72 + (Math.floor(i / 4) + 0.5) * 0.48 + (random() - 0.5) * 0.34,
      radius: 0.09 + random() * 0.19,
      xAmplitude: 0.10 + random() * 0.20,
      yAmplitude: 0.08 + random() * 0.16,
      xRate: 0.011 + random() * 0.013,
      yRate: 0.010 + random() * 0.013,
      radiusRate: 0.013 + random() * 0.017,
      xOffset: random() * 800,
      yOffset: random() * 800,
      radiusOffset: random() * 800
    }));
    const positions = new Float32Array(centers.length * 4);

    function advance(time, delta) {
      for (const channel of channels) {
        values[channel.name] = channel.low + (channel.high - channel.low) *
          drift(time * channel.rate + channel.offset, channel.seed);
      }
      values.phase = unit(values.phase + delta * values.flow);
      values.hue = unit(hueStart + 0.55 * (drift(time * 0.0045, seed + 31) - 0.5) + time * 0.0021);
      for (let i = 0; i < centers.length; i++) {
        const center = centers[i];
        const offset = i * 4;
        const key = seed + i * 1013;
        positions[offset] = center.x + (drift(time * center.xRate + center.xOffset, key + 17) - 0.5) * 2 * center.xAmplitude;
        positions[offset + 1] = center.y + (drift(time * center.yRate + center.yOffset, key + 541) - 0.5) * 2 * center.yAmplitude;
        positions[offset + 2] = center.radius * (0.30 + 1.10 * drift(time * center.radiusRate + center.radiusOffset, key + 977));
      }
      return values;
    }

    return { advance, positions, textureSeed, seed };
  }

  function hash(index, seed) {
    const value = Math.imul(index, 374761393) ^ Math.imul(seed, 668265263);
    const mixed = Math.imul(value ^ value >>> 13, 1274126177);
    return ((mixed ^ mixed >>> 16) >>> 0) / 4294967296;
  }

  function noise(value, seed) {
    const index = Math.floor(value);
    const f = value - index;
    const weight = f * f * f * (f * (f * 6 - 15) + 10);
    const start = hash(index, seed);
    return start + (hash(index + 1, seed) - start) * weight;
  }

  function drift(value, seed) {
    return 0.66 * noise(value, seed) + 0.34 * noise(value * 2.31 + 41.7, seed + 911);
  }

  const unit = value => value - Math.floor(value);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function hsl(hue, saturation, light) {
    const h = unit(hue);
    const chroma = saturation * Math.min(light, 1 - light);
    return [0, 8, 4].map(n => {
      const k = (n + h * 12) % 12;
      return light - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    });
  }

  async function createRenderer() {
    const gl = canvas.getContext("webgl", {
      alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power"
    });
    if (!gl) throw new Error("WebGL unavailable");

    function shader(type, source) {
      const result = gl.createShader(type);
      gl.shaderSource(result, source);
      gl.compileShader(result);
      if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result));
      return result;
    }

    const program = gl.createProgram();
    const vert = shader(gl.VERTEX_SHADER, vertex);
    const frag = shader(gl.FRAGMENT_SHADER, fragment);
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const point = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(point);
    gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);

    const names = ["uRes", "uPan", "uP1", "uP2", "uP3", "uP4", "uDeep", "uBase", "uLight", "uVein", "uC[0]"];
    const uniforms = Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program, name)]));
    const specimen = createSpecimen(Math.floor(Math.random() * 2147483647));
    const theme = document.documentElement.style;
    let themeTime = -1;

    function resize() {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const scale = Math.min(1, Math.sqrt(128000 / (width * height)));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.uRes, canvas.width, canvas.height);
    }

    function draw(seconds, delta) {
      // Run the source's slow drift faster so a colour change is visible within a session.
      const time = seconds * 3;
      const p = specimen.advance(time, delta * 3);
      gl.uniform2f(uniforms.uPan, p.panx, p.pany);
      gl.uniform4f(uniforms.uP1, p.density, p.thick, p.feather, p.warp);
      gl.uniform4f(uniforms.uP2, p.merge, p.core, p.bleed, p.bloom);
      gl.uniform4f(uniforms.uP3, p.speck, p.grain, p.zoom, p.phase);
      gl.uniform4f(uniforms.uP4, p.spin, specimen.textureSeed, p.vig, time);
      gl.uniform3f(uniforms.uDeep, ...hsl(p.hue - .02, clamp(p.sat * 1.05, 0, 1), clamp(p.lum * .78, .03, .9)));
      gl.uniform3f(uniforms.uBase, ...hsl(p.hue, p.sat, p.lum));
      gl.uniform3f(uniforms.uLight, ...hsl(p.hue + .022, clamp(p.sat * .95, 0, 1), clamp(p.lum * 1.35 + .06, 0, .82)));
      gl.uniform3f(uniforms.uVein, ...hsl(p.hue + .03, .1 + .1 * drift(time * .02, specimen.seed + 77), .965));
      gl.uniform4fv(uniforms["uC[0]"], specimen.positions);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Keep controls in phase with the same values at a lower update rate than the shader.
      if (seconds - themeTime >= .25) {
        themeTime = seconds;
        theme.setProperty("--wave-hue", (p.hue * 360).toFixed(1) + "deg");
        theme.setProperty("--wave-angle", (144 + p.spin * 57.3).toFixed(1) + "deg");
        theme.setProperty("--wave-sheen", (.12 + p.bloom * .14).toFixed(3));
        theme.setProperty("--wave-travel", (4 + p.warp * 11).toFixed(1) + "px");
      }
    }
    return { resize, draw };
  }

  let setup;
  let renderer;
  let unavailable = false;
  let frame = 0;
  let timer = 0;
  let previous = 0;
  let elapsed = 0;
  let needsResize = true;

  function tick(now) {
    if (needsResize) {
      renderer.resize();
      needsResize = false;
    }
    const delta = previous ? Math.min((now - previous) / 1000, 0.14) : 0;
    elapsed += delta;
    previous = now;
    renderer.draw(elapsed, delta);
    if (!delta) canvas.classList.add("is-ready");
    frame = 0;
    timer = setTimeout(() => {
      timer = 0;
      frame = requestAnimationFrame(tick);
    }, 42);
  }

  function stop() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    timer = 0;
    previous = 0;
  }

  function showStill() {
    canvas.classList.remove("is-ready");
    const style = document.documentElement.style;
    for (const name of ["--wave-hue", "--wave-angle", "--wave-sheen", "--wave-travel"]) {
      style.removeProperty(name);
    }
  }

  function shouldPause() {
    return document.hidden || document.documentElement.classList.contains("interaction-paused");
  }

  async function update() {
    if (reducedMotion.matches || shouldPause() || unavailable) {
      stop();
      if (reducedMotion.matches) showStill();
      return;
    }
    try {
      setup ??= createRenderer();
      renderer = await setup;
      if (!frame && !timer && !reducedMotion.matches && !shouldPause() && !unavailable) {
        frame = requestAnimationFrame(tick);
      }
    } catch {
      fallback();
    }
  }

  function fallback() {
    unavailable = true;
    stop();
    showStill();
  }

  window.addEventListener("resize", () => { needsResize = true; }, { passive: true });
  document.addEventListener("visibilitychange", update);
  document.addEventListener("dcc:interaction", update);
  reducedMotion.addEventListener("change", update);
  canvas.addEventListener("webglcontextlost", fallback);
  update();
})();
