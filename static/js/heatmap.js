/**
 * static/js/heatmap.js
 * GPU-accelerated MapLibre GL CustomLayer heatmap renderer.
 *
 * Architecture:
 *   - Loads /data/solar-grid.json once into compact Float32Arrays for instant hover lookup.
 *   - Precomputes Catmull-Rom bicubic interpolation tables for a world-spanning
 *     1440x720 equirectangular projection (lon -180..180, lat -85..85).
 *   - Lazily builds and caches 12 monthly WebGL textures (all 3 layers packed into RGB)
 *     in idle time, keeping the previous ready texture visible so months never flash blank.
 *   - On zoom, pan, layer switch, or month scrub, zero CPU grid work occurs: the fragment
 *     shader projects Mercator -> equirectangular, blends months, and crossfades layers on GPU.
 */

(function (global) {
  "use strict";

  const TEX_W = 1440;
  const TEX_H = 720;
  const TEX_LAT_MIN = -85.0;
  const TEX_LAT_MAX = 85.0;
  const TEX_LON_MIN = -180.0;
  const TEX_LON_MAX = 180.0;

  // Encoding bounds for WebGL1 RGBA8 fallback (WebGL2 uses exact RGBA16F floats)
  const ENCODE_MIN  = [0.0, 0.0, -70.0, 0.0];
  const ENCODE_SPAN = [12.0, 100.0, 115.0, 65.0];

  function mercatorY(latDeg) {
    const rad = (latDeg * Math.PI) / 180;
    return (1 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / Math.PI) / 2;
  }

  function catmullRomWeights(t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return [
      -0.5 * t + t2 - 0.5 * t3,
      1.0 - 2.5 * t2 + 1.5 * t3,
      0.5 * t + 2.0 * t2 - 1.5 * t3,
      -0.5 * t2 + 0.5 * t3,
    ];
  }

  // Strictly non-negative C² cubic B-spline weights for step-like fields (Snow),
  // preventing Catmull-Rom overshoot / blocky coastal halos.
  function bsplineWeights(t) {
    const omt = 1.0 - t;
    const t2 = t * t;
    const t3 = t2 * t;
    return [
      (omt * omt * omt) / 6.0,
      (3.0 * t3 - 6.0 * t2 + 4.0) / 6.0,
      (-3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0) / 6.0,
      t3 / 6.0,
    ];
  }

  // GLSL ES 3.00 (WebGL2 — native fwidth() isolines + hardware RGBA16F filtering)
  function buildVertSource(shaderData, isWebGL2) {
    const prelude = (shaderData && shaderData.vertexShaderPrelude) || "";
    const define = (shaderData && shaderData.define) || "";
    if (isWebGL2) {
      return `#version 300 es
        ${prelude}
        ${define}
        in vec2 a_pos;
        uniform float u_worldOffsetX;
        uniform float u_globeBlend;
        out vec2 v_merc;
        void main() {
          v_merc = a_pos;
          float py = a_pos.y;
          if (u_globeBlend > 0.01) {
            if (py <= 0.0001) py = mix(0.0, -1.2, u_globeBlend);
            else if (py >= 0.9999) py = mix(1.0, 2.2, u_globeBlend);
          }
          gl_Position = projectTile(vec2(a_pos.x + u_worldOffsetX, py));
        }
      `;
    }
    return `
      ${prelude}
      ${define}
      attribute vec2 a_pos;
      uniform float u_worldOffsetX;
      uniform float u_globeBlend;
      varying vec2 v_merc;
      void main() {
        v_merc = a_pos;
        float py = a_pos.y;
        if (u_globeBlend > 0.01) {
          if (py <= 0.0001) py = mix(0.0, -1.2, u_globeBlend);
          else if (py >= 0.9999) py = mix(1.0, 2.2, u_globeBlend);
        }
        gl_Position = projectTile(vec2(a_pos.x + u_worldOffsetX, py));
      }
    `;
  }

  const MESH_COLS = 144;
  const MESH_ROWS = 72;

  const FRAG_SRC_300 = `#version 300 es
    precision highp float;

    in vec2 v_merc;
    out vec4 fragColor;

    uniform sampler2D u_texA;
    uniform sampler2D u_texB;
    uniform sampler2D u_activeLut;
    uniform sampler2D u_prevLut;
    uniform sampler2D u_usTex;

    uniform float u_monthBlend;
    uniform float u_layerBlend;
    uniform int   u_activeField;
    uniform int   u_prevField;
    uniform vec2  u_activeDomain;
    uniform vec2  u_prevDomain;
    uniform float u_isFloatTex;
    uniform float u_showContours;
    uniform float u_contourStep;
    uniform vec2  u_texelSize;
    uniform float u_usReady;
    uniform float u_globeBlend;
    uniform vec2  u_camRad;
    uniform float u_zoom;

    float pickField(vec4 sampleVec, int fieldIdx) {
      float raw = (fieldIdx == 0) ? sampleVec.r
                : (fieldIdx == 1) ? sampleVec.g
                : (fieldIdx == 2) ? sampleVec.b
                : sampleVec.a;
      if (u_isFloatTex < 0.5) {
        if (fieldIdx == 0) return raw * 12.0;
        if (fieldIdx == 1) return raw * 100.0;
        if (fieldIdx == 2) return raw * 115.0 - 70.0;
        return raw * 65.0;
      }
      return raw;
    }

    // Gentle 5-tap blur so grid/cell transitions stay silky smooth at any zoom
    vec4 sampleSoft(sampler2D tex, vec2 uv) {
      vec2 d = u_texelSize * 1.15;
      vec4 c = texture(tex, uv) * 0.44;
      c += texture(tex, uv + vec2( d.x, 0.0)) * 0.14;
      c += texture(tex, uv + vec2(-d.x, 0.0)) * 0.14;
      c += texture(tex, uv + vec2(0.0,  d.y)) * 0.14;
      c += texture(tex, uv + vec2(0.0, -d.y)) * 0.14;
      return c;
    }

    float evalScalar(vec4 sA, vec4 sB, int fieldIdx) {
      return mix(pickField(sA, fieldIdx), pickField(sB, fieldIdx), u_monthBlend);
    }

    vec4 evalColor(float val, vec2 domain, sampler2D lut) {
      float t = clamp((val - domain.x) / max(0.0001, domain.y - domain.x), 0.0, 1.0);
      return texture(lut, vec2(t, 0.5));
    }

    vec4 evalUsStateColor(float lonDeg, float latDeg, int fieldIdx, vec2 domain, sampler2D lut) {
      if (u_usReady < 0.5) return vec4(0.0);
      float usU = (lonDeg + 180.0) / 116.0;
      float usV = (72.0 - latDeg) / 55.0;
      if (usU < 0.0 || usU > 1.0 || usV < 0.0 || usV > 1.0) return vec4(0.0);
      vec4 sUs = texture(u_usTex, vec2(usU, usV));
      if (sUs.b < 0.5) return vec4(0.0);
      float val = (fieldIdx == 3) ? sUs.r : sUs.g;
      if (u_isFloatTex < 0.5) {
        val = (fieldIdx == 3) ? (sUs.r * 60.0) : (sUs.g * 100.0);
      }
      return evalColor(val, domain, lut);
    }

    vec4 evalAnyLayer(float lonDeg, float latDeg, vec4 sA, vec4 sB, int fieldIdx, vec2 domain, sampler2D lut) {
      if (fieldIdx == 3 || fieldIdx == 4) {
        return evalUsStateColor(lonDeg, latDeg, fieldIdx, domain, lut);
      }
      float val = evalScalar(sA, sB, fieldIdx);
      return evalColor(val, domain, lut);
    }

    void main() {
      float mercT = 3.14159265359 * (1.0 - 2.0 * v_merc.y);
      float latDeg = degrees(atan(sinh(mercT)));
      float lonDeg = fract(v_merc.x) * 360.0 - 180.0;

      float v = clamp((85.0 - latDeg) / 170.0, 0.0, 1.0);

      vec2 uv = vec2(fract(v_merc.x), v);
      vec4 sA = sampleSoft(u_texA, uv);
      vec4 sB = sampleSoft(u_texB, uv);

      vec4 col = evalAnyLayer(lonDeg, latDeg, sA, sB, u_activeField, u_activeDomain, u_activeLut);

      if (u_layerBlend < 0.999) {
        vec4 colPrev = evalAnyLayer(lonDeg, latDeg, sA, sB, u_prevField, u_prevDomain, u_prevLut);
        col = mix(colPrev, col, u_layerBlend);
      }

      // Subtle anti-aliased isoline contours on continuous global layers
      if (u_activeField != 3 && u_activeField != 4 && u_showContours > 0.5 && u_contourStep > 0.001) {
        float valActive = evalScalar(sA, sB, u_activeField);
        if (u_activeField != 5 || valActive >= 1.0) {
          float scaled = valActive / u_contourStep;
          float distToLine = abs(fract(scaled - 0.5) - 0.5) / max(1e-5, fwidth(scaled));
          float lineMask = 1.0 - smoothstep(0.0, 1.25, distToLine);
          float contourAlpha = lineMask * 0.18 * u_layerBlend;
          col.rgb = mix(col.rgb, vec3(0.95, 0.96, 1.0), contourAlpha);
          col.a = max(col.a, contourAlpha * 0.75);
        }
      }

      // 3D spherical Rayleigh Fresnel rim glow on the globe limb
      if (u_globeBlend > 0.01) {
        float latR = radians(latDeg);
        float lonR = radians(lonDeg);
        vec3 nP = vec3(cos(latR) * cos(lonR), cos(latR) * sin(lonR), sin(latR));
        vec3 vCam = vec3(cos(u_camRad.y) * cos(u_camRad.x), cos(u_camRad.y) * sin(u_camRad.x), sin(u_camRad.y));
        float ndotv = clamp(dot(nP, vCam), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.5) * u_globeBlend * smoothstep(6.0, 2.3, u_zoom);
        vec3 atmoColor = vec3(0.32, 0.62, 1.0);
        col.rgb = mix(col.rgb, atmoColor, fresnel * 0.48);
        col.a = clamp(col.a + fresnel * 0.50, 0.0, 0.94);
      }

      if (col.a < 0.002) discard;
      fragColor = vec4(col.rgb * col.a, col.a);
    }
  `;

  // GLSL ES 1.00 (WebGL1 fallback)
  const FRAG_SRC_100 = `
    precision highp float;

    varying vec2 v_merc;

    uniform sampler2D u_texA;
    uniform sampler2D u_texB;
    uniform sampler2D u_activeLut;
    uniform sampler2D u_prevLut;
    uniform sampler2D u_usTex;

    uniform float u_monthBlend;
    uniform float u_layerBlend;
    uniform int   u_activeField;
    uniform int   u_prevField;
    uniform vec2  u_activeDomain;
    uniform vec2  u_prevDomain;
    uniform float u_isFloatTex;
    uniform float u_showContours;
    uniform float u_contourStep;
    uniform vec2  u_texelSize;
    uniform float u_usReady;
    uniform float u_globeBlend;
    uniform vec2  u_camRad;
    uniform float u_zoom;

    float pickField(vec4 sampleVec, int fieldIdx) {
      float raw = (fieldIdx == 0) ? sampleVec.r
                : (fieldIdx == 1) ? sampleVec.g
                : (fieldIdx == 2) ? sampleVec.b
                : sampleVec.a;
      if (u_isFloatTex < 0.5) {
        if (fieldIdx == 0) return raw * 12.0;
        if (fieldIdx == 1) return raw * 100.0;
        if (fieldIdx == 2) return raw * 115.0 - 70.0;
        return raw * 65.0;
      }
      return raw;
    }

    vec4 evalLayer(float lonDeg, float latDeg, vec4 sA, vec4 sB, int fieldIdx, vec2 domain, sampler2D lut) {
      if (fieldIdx == 3 || fieldIdx == 4) {
        if (u_usReady < 0.5) return vec4(0.0);
        float usU = (lonDeg + 180.0) / 116.0;
        float usV = (72.0 - latDeg) / 55.0;
        if (usU < 0.0 || usU > 1.0 || usV < 0.0 || usV > 1.0) return vec4(0.0);
        vec4 sUs = texture2D(u_usTex, vec2(usU, usV));
        if (sUs.b < 0.5) return vec4(0.0);
        float val = (fieldIdx == 3) ? sUs.r : sUs.g;
        if (u_isFloatTex < 0.5) {
          val = (fieldIdx == 3) ? (sUs.r * 60.0) : (sUs.g * 100.0);
        }
        float tUs = clamp((val - domain.x) / max(0.0001, domain.y - domain.x), 0.0, 1.0);
        return texture2D(lut, vec2(tUs, 0.5));
      }
      float vA = pickField(sA, fieldIdx);
      float vB = pickField(sB, fieldIdx);
      float val = mix(vA, vB, u_monthBlend);
      float t = clamp((val - domain.x) / max(0.0001, domain.y - domain.x), 0.0, 1.0);
      return texture2D(lut, vec2(t, 0.5));
    }

    void main() {
      float mercT = 3.14159265359 * (1.0 - 2.0 * v_merc.y);
      float sinhT = 0.5 * (exp(mercT) - exp(-mercT));
      float latDeg = atan(sinhT) * 57.295779513;
      float lonDeg = fract(v_merc.x) * 360.0 - 180.0;

      float v = clamp((85.0 - latDeg) / 170.0, 0.0, 1.0);

      vec2 uv = vec2(fract(v_merc.x), v);
      vec2 d = u_texelSize * 1.15;
      vec4 sA = texture2D(u_texA, uv) * 0.44
              + texture2D(u_texA, uv + vec2(d.x, 0.0)) * 0.14
              + texture2D(u_texA, uv - vec2(d.x, 0.0)) * 0.14
              + texture2D(u_texA, uv + vec2(0.0, d.y)) * 0.14
              + texture2D(u_texA, uv - vec2(0.0, d.y)) * 0.14;
      vec4 sB = texture2D(u_texB, uv) * 0.44
              + texture2D(u_texB, uv + vec2(d.x, 0.0)) * 0.14
              + texture2D(u_texB, uv - vec2(d.x, 0.0)) * 0.14
              + texture2D(u_texB, uv + vec2(0.0, d.y)) * 0.14
              + texture2D(u_texB, uv - vec2(0.0, d.y)) * 0.14;

      vec4 col = evalLayer(lonDeg, latDeg, sA, sB, u_activeField, u_activeDomain, u_activeLut);
      if (u_layerBlend < 0.999) {
        vec4 colPrev = evalLayer(lonDeg, latDeg, sA, sB, u_prevField, u_prevDomain, u_prevLut);
        col = mix(colPrev, col, u_layerBlend);
      }

      if (u_globeBlend > 0.01) {
        float latR = radians(latDeg);
        float lonR = radians(lonDeg);
        vec3 nP = vec3(cos(latR) * cos(lonR), cos(latR) * sin(lonR), sin(latR));
        vec3 vCam = vec3(cos(u_camRad.y) * cos(u_camRad.x), cos(u_camRad.y) * sin(u_camRad.x), sin(u_camRad.y));
        float ndotv = clamp(dot(nP, vCam), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.5) * u_globeBlend * smoothstep(6.0, 2.3, u_zoom);
        vec3 atmoColor = vec3(0.32, 0.62, 1.0);
        col.rgb = mix(col.rgb, atmoColor, fresnel * 0.48);
        col.a = clamp(col.a + fresnel * 0.50, 0.0, 0.94);
      }

      if (col.a < 0.002) discard;
      gl_FragColor = vec4(col.rgb * col.a, col.a);
    }
  `;

  function compileShader(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    return shader;
  }

  class SolarHeatmapLayer {
    constructor(options = {}) {
      this.id = options.id || "ecogrid-solar-heatmap";
      this.type = "custom";
      this.renderingMode = "3d";

      this._map = null;
      this._gl = null;
      this._isWebGL2 = false;
      this._useFloatTex = false;

      this._gridMeta = null;
      this._fields = null; // [fieldIdx][monthIdx] -> Float32Array(rows * cols)
      this._bicubic = null;
      this._ready = false;

      this._monthTex = new Array(12).fill(null); // WebGLTexture per month
      this._monthInFlight = new Set();
      this._displayedA = 5;
      this._displayedB = 5;
      this._displayedBlend = 0.0;

      this._lutTex = new Map(); // layerId -> WebGLTexture(256x1)
      this._activeLayerId = options.layerId || "irradiance";
      this._prevLayerId = null;
      this._layerBlend = 1.0;
      this._blendRaf = null;
      this._monthFloat = options.monthFloat ?? 5.0;
      this._showContours = options.showContours ?? true;

      this._shaderCache = new Map(); // variantName -> { program, aPosLoc, uLoc }
      this._vbo = null;
      this._ibo = null;
      this._indexCount = 0;
      this._idleHandle = null;
      this._preloadQueue = [];
      this._onStatusChange = options.onStatusChange || null;
      this._usEnergy = options.usEnergy || null;
      this._usTex = null;
      this._usDummyTex = null;
      this._usTexReady = false;
    }

    _getOrCompileShader(gl, shaderData) {
      const variant = (shaderData && shaderData.variantName) || "default";
      if (this._shaderCache.has(variant)) {
        return this._shaderCache.get(variant);
      }

      const vs = compileShader(gl, gl.VERTEX_SHADER, buildVertSource(shaderData, this._isWebGL2));
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, this._isWebGL2 ? FRAG_SRC_300 : FRAG_SRC_100);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      const entry = {
        program: prog,
        aPosLoc: gl.getAttribLocation(prog, "a_pos"),
        uLoc: {
          projMatrix:   gl.getUniformLocation(prog, "u_projection_matrix"),
          projFallback: gl.getUniformLocation(prog, "u_projection_fallback_matrix"),
          projTile:     gl.getUniformLocation(prog, "u_projection_tile_mercator_coords"),
          projClip:     gl.getUniformLocation(prog, "u_projection_clipping_plane"),
          projTrans:    gl.getUniformLocation(prog, "u_projection_transition"),
          worldOffsetX: gl.getUniformLocation(prog, "u_worldOffsetX"),
          globeBlend:   gl.getUniformLocation(prog, "u_globeBlend"),
          camRad:       gl.getUniformLocation(prog, "u_camRad"),
          zoom:         gl.getUniformLocation(prog, "u_zoom"),
          texA:         gl.getUniformLocation(prog, "u_texA"),
          texB:         gl.getUniformLocation(prog, "u_texB"),
          activeLut:    gl.getUniformLocation(prog, "u_activeLut"),
          prevLut:      gl.getUniformLocation(prog, "u_prevLut"),
          monthBlend:   gl.getUniformLocation(prog, "u_monthBlend"),
          layerBlend:   gl.getUniformLocation(prog, "u_layerBlend"),
          activeField:  gl.getUniformLocation(prog, "u_activeField"),
          prevField:    gl.getUniformLocation(prog, "u_prevField"),
          activeDomain: gl.getUniformLocation(prog, "u_activeDomain"),
          prevDomain:   gl.getUniformLocation(prog, "u_prevDomain"),
          isFloatTex:   gl.getUniformLocation(prog, "u_isFloatTex"),
          showContours: gl.getUniformLocation(prog, "u_showContours"),
          contourStep:  gl.getUniformLocation(prog, "u_contourStep"),
          texelSize:    gl.getUniformLocation(prog, "u_texelSize"),
          usTex:        gl.getUniformLocation(prog, "u_usTex"),
          usReady:      gl.getUniformLocation(prog, "u_usReady"),
        },
      };
      this._shaderCache.set(variant, entry);
      return entry;
    }

    /* ------------------------------------------------------------------
       MapLibre CustomLayerInterface hooks (Globe + Mercator v5)
       ------------------------------------------------------------------ */
    onAdd(map, gl) {
      this._map = map;
      this._gl = gl;
      this._isWebGL2 =
        typeof WebGL2RenderingContext !== "undefined" &&
        gl instanceof WebGL2RenderingContext;
      // WebGL2 guarantees RGBA16F creation + hardware LINEAR filtering
      this._useFloatTex = this._isWebGL2;

      // Latitude-uniform subdivided mesh [0..1] in x, full polar cap [0.0..1.0] in y so poles close cleanly on 3D Globe
      const verts = new Float32Array((MESH_COLS + 1) * (MESH_ROWS + 1) * 2);
      let vi = 0;
      for (let r = 0; r <= MESH_ROWS; r++) {
        let y;
        if (r === 0) {
          y = 0.0;
        } else if (r === MESH_ROWS) {
          y = 1.0;
        } else {
          const lat = TEX_LAT_MAX - ((r - 1) / (MESH_ROWS - 2)) * (TEX_LAT_MAX - TEX_LAT_MIN);
          y = mercatorY(lat);
        }
        for (let c = 0; c <= MESH_COLS; c++) {
          verts[vi++] = c / MESH_COLS;
          verts[vi++] = y;
        }
      }

      const indices = new Uint16Array(MESH_COLS * MESH_ROWS * 6);
      let ii = 0;
      const stride = MESH_COLS + 1;
      for (let r = 0; r < MESH_ROWS; r++) {
        for (let c = 0; c < MESH_COLS; c++) {
          const tl = r * stride + c;
          const tr = tl + 1;
          const bl = (r + 1) * stride + c;
          const br = bl + 1;
          indices[ii++] = tl;
          indices[ii++] = bl;
          indices[ii++] = tr;
          indices[ii++] = tr;
          indices[ii++] = bl;
          indices[ii++] = br;
        }
      }
      this._indexCount = indices.length;

      this._vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

      this._ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      // Build LUT textures for all registered layers
      this._uploadAllLayerLuts();

      // 1x1 transparent fallback texture for US unit until us-energy loads
      const dummy = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, dummy);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      this._usDummyTex = dummy;
      if (this._usEnergy && this._usEnergy.isReady()) {
        this.uploadUsTexture();
      }

      // If data already arrived before WebGL context init, build current month now
      if (this._ready) {
        this._ensureMonthReady(Math.floor(this._monthFloat) % 12);
        this._scheduleRemainingPreload();
      }
    }

    onRemove(map, gl) {
      if (this._blendRaf) cancelAnimationFrame(this._blendRaf);
      if (this._idleHandle && global.cancelIdleCallback) {
        global.cancelIdleCallback(this._idleHandle);
      }
      this._monthTex.forEach((t) => t && gl.deleteTexture(t));
      this._lutTex.forEach((t) => t && gl.deleteTexture(t));
      if (this._usTex) gl.deleteTexture(this._usTex);
      if (this._usDummyTex) gl.deleteTexture(this._usDummyTex);
      if (this._vbo) gl.deleteBuffer(this._vbo);
      if (this._ibo) gl.deleteBuffer(this._ibo);
      this._shaderCache.forEach((entry) => entry && entry.program && gl.deleteProgram(entry.program));
      this._shaderCache.clear();
      this._monthTex.fill(null);
      this._lutTex.clear();
      this._usTex = null;
      this._usDummyTex = null;
      this._usTexReady = false;
    }

    render(gl, options) {
      if (!this._ready || !options || !options.shaderData || !options.defaultProjectionData) return;

      const targetA = Math.floor(this._monthFloat) % 12;
      const targetB = (targetA + 1) % 12;
      const targetBlend = this._monthFloat - Math.floor(this._monthFloat);

      // Keep old texture visible until new month texture(s) are cached on GPU
      if (this._monthTex[targetA] && (targetBlend < 0.001 || this._monthTex[targetB])) {
        this._displayedA = targetA;
        this._displayedB = targetBlend < 0.001 ? targetA : targetB;
        this._displayedBlend = targetBlend;
      } else {
        if (!this._monthTex[targetA]) this._queuePriorityMonth(targetA);
        if (targetBlend >= 0.001 && !this._monthTex[targetB]) this._queuePriorityMonth(targetB);
      }

      const texA = this._monthTex[this._displayedA];
      const texB = this._monthTex[this._displayedB] || texA;
      if (!texA) return;

      const activeLayer = global.AtlasLayers.get(this._activeLayerId);
      const prevLayer = this._prevLayerId
        ? global.AtlasLayers.get(this._prevLayerId)
        : activeLayer;

      const activeLut = this._lutTex.get(activeLayer.id);
      const prevLut = this._lutTex.get(prevLayer.id) || activeLut;
      if (!activeLut) return;

      const shader = this._getOrCompileShader(gl, options.shaderData);
      const { program, aPosLoc, uLoc } = shader;
      const proj = options.defaultProjectionData;

      gl.useProgram(program);

      // Keep depth-buffer occlusion against far side of globe without overwriting depth for labels
      gl.depthMask(false);

      // Screen blend: light glowing on dark surface rather than opaque paint
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._ibo);
      gl.enableVertexAttribArray(aPosLoc);
      gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);

      if (uLoc.projMatrix) gl.uniformMatrix4fv(uLoc.projMatrix, false, proj.mainMatrix);
      if (uLoc.projFallback) gl.uniformMatrix4fv(uLoc.projFallback, false, proj.fallbackMatrix);
      if (uLoc.projClip && proj.clippingPlane) gl.uniform4fv(uLoc.projClip, proj.clippingPlane);
      const globeBlend = proj.projectionTransition ?? 0.0;
      if (uLoc.projTrans) gl.uniform1f(uLoc.projTrans, globeBlend);
      if (uLoc.globeBlend) gl.uniform1f(uLoc.globeBlend, globeBlend);
      if (uLoc.camRad && this._map) {
        const ctr = this._map.getCenter();
        gl.uniform2f(uLoc.camRad, (ctr.lng * Math.PI) / 180, (ctr.lat * Math.PI) / 180);
      }
      if (uLoc.zoom && this._map) {
        gl.uniform1f(uLoc.zoom, this._map.getZoom());
      }

      gl.uniform1f(uLoc.monthBlend, this._displayedBlend);
      gl.uniform1f(uLoc.layerBlend, this._layerBlend);
      gl.uniform1i(uLoc.activeField, activeLayer.fieldIndex);
      gl.uniform1i(uLoc.prevField, prevLayer.fieldIndex);
      gl.uniform2f(uLoc.activeDomain, activeLayer.domain[0], activeLayer.domain[1]);
      gl.uniform2f(uLoc.prevDomain, prevLayer.domain[0], prevLayer.domain[1]);
      gl.uniform1f(uLoc.isFloatTex, this._useFloatTex ? 1.0 : 0.0);
      gl.uniform1f(uLoc.showContours, this._showContours ? 1.0 : 0.0);
      gl.uniform1f(uLoc.contourStep, activeLayer.contourStep || 1.0);
      gl.uniform2f(uLoc.texelSize, 1.0 / TEX_W, 1.0 / TEX_H);
      gl.uniform1f(uLoc.usReady, this._usTexReady ? 1.0 : 0.0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texA);
      gl.uniform1i(uLoc.texA, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texB);
      gl.uniform1i(uLoc.texB, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, activeLut);
      gl.uniform1i(uLoc.activeLut, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, prevLut);
      gl.uniform1i(uLoc.prevLut, 3);

      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this._usTexReady && this._usTex ? this._usTex : this._usDummyTex);
      gl.uniform1i(uLoc.usTex, 4);

      const tc = proj.tileMercatorCoords || [0, 0, 1, 1];
      if (uLoc.projTile) {
        gl.uniform4f(uLoc.projTile, tc[0], tc[1], tc[2], tc[3]);
      }

      const isFlatMercator = (proj.projectionTransition ?? 0.0) < 0.001;
      const worldOffsets = isFlatMercator ? [-3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0] : [0.0];

      for (let i = 0; i < worldOffsets.length; i++) {
        if (uLoc.worldOffsetX) {
          gl.uniform1f(uLoc.worldOffsetX, worldOffsets[i]);
        }
        gl.drawElements(gl.TRIANGLES, this._indexCount, gl.UNSIGNED_SHORT, 0);
      }

      // Restore standard MapLibre depth & premultiplied-alpha blend state
      gl.depthMask(true);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    /* ------------------------------------------------------------------
       Data loading & bicubic precomputation
       ------------------------------------------------------------------ */
    async loadData(url = "/data/solar-grid.json") {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to load ${url} (${res.status})`);
      const json = await res.json();

      const meta = json.meta;
      const nCells = meta.rows * meta.cols;
      const nFields = meta.fields.length;

      const fields = Array.from({ length: nFields }, () =>
        Array.from({ length: 12 }, () => new Float32Array(nCells))
      );

      for (let m = 0; m < 12; m++) {
        const cells = json.months[m].cells;
        for (let i = 0; i < nCells; i++) {
          const tuple = cells[i];
          for (let f = 0; f < nFields; f++) {
            fields[f][m][i] = tuple[f];
          }
        }
      }

      this._gridMeta = meta;
      this._fields = fields;
      this._sortedMonthly = this._buildSortedPercentiles(fields);
      this._logDatasetDistribution(meta, fields);
      this._bicubic = this._precomputeBicubicTables(meta);
      this._ready = true;

      if (this._gl) {
        const startM = Math.floor(this._monthFloat) % 12;
        this._ensureMonthReady(startM);
        this._ensureMonthReady((startM + 1) % 12);
        if (this._map) this._map.triggerRepaint();
        this._scheduleRemainingPreload();
      }
      return meta;
    }

    _buildSortedPercentiles(fields) {
      return fields.map((monthList) =>
        monthList.map((arr) => {
          const copy = new Float32Array(arr);
          copy.sort();
          return copy;
        })
      );
    }

    /**
     * Fast O(log N) percentile rank (0..100) for `value` in the given field & month.
     */
    getPercentileRank(fieldIndex, value, monthFloat = this._monthFloat) {
      if (value === null || value === undefined || Number.isNaN(value)) return null;
      if (fieldIndex === 3 || fieldIndex === 4) {
        if (!this._usEnergy || !this._usEnergy.isReady()) return null;
        const states = Object.values(this._usEnergy.getSummary().states || {});
        if (states.length === 0) return null;
        const key = fieldIndex === 3 ? "price_cents" : "clean_pct";
        const below = states.filter((s) => s[key] < value).length;
        return Math.round((below / Math.max(1, states.length - 1)) * 100);
      }
      if (!this._sortedMonthly) return null;
      const gridIdx = fieldIndex === 5 ? 3 : fieldIndex;
      const sortedList = this._sortedMonthly[gridIdx];
      if (!sortedList) return null;
      const mIdx = Math.round(monthFloat) % 12;
      const sorted = sortedList[mIdx];
      if (gridIdx === 3 && value < 0.05) return 0;
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] <= value) lo = mid + 1;
        else hi = mid;
      }
      return Math.round((lo / sorted.length) * 100);
    }

    _logDatasetDistribution(meta, fields) {
      const stats = {};
      meta.fields.forEach((fieldName, fIdx) => {
        const nCells = meta.rows * meta.cols;
        const all = new Float32Array(12 * nCells);
        for (let m = 0; m < 12; m++) {
          all.set(fields[fIdx][m], m * nCells);
        }
        all.sort();
        const len = all.length;
        stats[fieldName] = {
          min: Number(all[0].toFixed(2)),
          p2: Number(all[Math.floor(len * 0.02)].toFixed(2)),
          p50: Number(all[Math.floor(len * 0.50)].toFixed(2)),
          p98: Number(all[Math.floor(len * 0.98)].toFixed(2)),
          max: Number(all[len - 1].toFixed(2)),
        };
      });
      this._datasetStats = stats;
      console.info("[EcoGrid] 12-month global dataset distribution:", stats);
    }

    _precomputeBicubicTables(meta) {
      const { rows, cols, resolution_deg: step, lat_min: latMin, lon_min: lonMin } = meta;

      const cIdx = new Int16Array(TEX_W * 4);
      const cWt  = new Float32Array(TEX_W * 4);
      const cWtSmooth = new Float32Array(TEX_W * 4);
      for (let x = 0; x < TEX_W; x++) {
        const lon = TEX_LON_MIN + ((x + 0.5) / TEX_W) * (TEX_LON_MAX - TEX_LON_MIN);
        let fx = (lon - lonMin) / step;
        if (fx < 0) fx += cols;
        const c0 = ((Math.floor(fx) % cols) + cols) % cols;
        const tx = fx - Math.floor(fx);
        const w = catmullRomWeights(tx);
        const ws = bsplineWeights(tx);

        const base = x * 4;
        cIdx[base]     = (c0 - 1 + cols) % cols;
        cIdx[base + 1] = c0;
        cIdx[base + 2] = (c0 + 1) % cols;
        cIdx[base + 3] = (c0 + 2) % cols;
        cWt[base]     = w[0];
        cWt[base + 1] = w[1];
        cWt[base + 2] = w[2];
        cWt[base + 3] = w[3];
        cWtSmooth[base]     = ws[0];
        cWtSmooth[base + 1] = ws[1];
        cWtSmooth[base + 2] = ws[2];
        cWtSmooth[base + 3] = ws[3];
      }

      const rIdx = new Int16Array(TEX_H * 4);
      const rWt  = new Float32Array(TEX_H * 4);
      const rWtSmooth = new Float32Array(TEX_H * 4);
      for (let y = 0; y < TEX_H; y++) {
        // Row 0 = +85 deg, Row TEX_H-1 = -85 deg
        const lat = TEX_LAT_MAX - ((y + 0.5) / TEX_H) * (TEX_LAT_MAX - TEX_LAT_MIN);
        const fy = Math.max(0, Math.min(rows - 1.0001, (lat - latMin) / step));
        const r0 = Math.floor(fy);
        const ty = fy - r0;
        const w = catmullRomWeights(ty);
        const ws = bsplineWeights(ty);

        const base = y * 4;
        rIdx[base]     = Math.max(0, r0 - 1);
        rIdx[base + 1] = r0;
        rIdx[base + 2] = Math.min(rows - 1, r0 + 1);
        rIdx[base + 3] = Math.min(rows - 1, r0 + 2);
        rWt[base]     = w[0];
        rWt[base + 1] = w[1];
        rWt[base + 2] = w[2];
        rWt[base + 3] = w[3];
        rWtSmooth[base]     = ws[0];
        rWtSmooth[base + 1] = ws[1];
        rWtSmooth[base + 2] = ws[2];
        rWtSmooth[base + 3] = ws[3];
      }

      return { cIdx, cWt, rIdx, rWt, cWtSmooth, rWtSmooth };
    }

    _buildMonthTexture(monthIdx) {
      if (!this._ready || !this._gl || this._monthTex[monthIdx]) return;
      const gl = this._gl;
      const cols = this._gridMeta.cols;
      const { cIdx, cWt, rIdx, rWt, cWtSmooth, rWtSmooth } = this._bicubic;

      const fIrr = this._fields[0][monthIdx];
      const fCld = this._fields[1][monthIdx];
      const fTmp = this._fields[2][monthIdx];
      const fSno = this._fields[3] ? this._fields[3][monthIdx] : null;

      const useFloat = this._useFloatTex;
      const pixels = useFloat
        ? new Float32Array(TEX_W * TEX_H * 4)
        : new Uint8Array(TEX_W * TEX_H * 4);

      const invSpan0 = 255 / ENCODE_SPAN[0];
      const invSpan1 = 255 / ENCODE_SPAN[1];
      const invSpan2 = 255 / ENCODE_SPAN[2];
      const invSpan3 = 255 / ENCODE_SPAN[3];

      let out = 0;
      for (let y = 0; y < TEX_H; y++) {
        const rb = y * 4;
        const r0 = rIdx[rb] * cols;
        const r1 = rIdx[rb + 1] * cols;
        const r2 = rIdx[rb + 2] * cols;
        const r3 = rIdx[rb + 3] * cols;
        const wy0 = rWt[rb];
        const wy1 = rWt[rb + 1];
        const wy2 = rWt[rb + 2];
        const wy3 = rWt[rb + 3];
        const wys0 = rWtSmooth[rb];
        const wys1 = rWtSmooth[rb + 1];
        const wys2 = rWtSmooth[rb + 2];
        const wys3 = rWtSmooth[rb + 3];

        for (let x = 0; x < TEX_W; x++) {
          const cb = x * 4;
          const c0 = cIdx[cb];
          const c1 = cIdx[cb + 1];
          const c2 = cIdx[cb + 2];
          const c3 = cIdx[cb + 3];
          const wx0 = cWt[cb];
          const wx1 = cWt[cb + 1];
          const wx2 = cWt[cb + 2];
          const wx3 = cWt[cb + 3];
          const wxs0 = cWtSmooth[cb];
          const wxs1 = cWtSmooth[cb + 1];
          const wxs2 = cWtSmooth[cb + 2];
          const wxs3 = cWtSmooth[cb + 3];

          // Horizontal Catmull-Rom passes per row, then vertical blend
          const irr =
            wy0 * (wx0 * fIrr[r0 + c0] + wx1 * fIrr[r0 + c1] + wx2 * fIrr[r0 + c2] + wx3 * fIrr[r0 + c3]) +
            wy1 * (wx0 * fIrr[r1 + c0] + wx1 * fIrr[r1 + c1] + wx2 * fIrr[r1 + c2] + wx3 * fIrr[r1 + c3]) +
            wy2 * (wx0 * fIrr[r2 + c0] + wx1 * fIrr[r2 + c1] + wx2 * fIrr[r2 + c2] + wx3 * fIrr[r2 + c3]) +
            wy3 * (wx0 * fIrr[r3 + c0] + wx1 * fIrr[r3 + c1] + wx2 * fIrr[r3 + c2] + wx3 * fIrr[r3 + c3]);

          const cld =
            wy0 * (wx0 * fCld[r0 + c0] + wx1 * fCld[r0 + c1] + wx2 * fCld[r0 + c2] + wx3 * fCld[r0 + c3]) +
            wy1 * (wx0 * fCld[r1 + c0] + wx1 * fCld[r1 + c1] + wx2 * fCld[r1 + c2] + wx3 * fCld[r1 + c3]) +
            wy2 * (wx0 * fCld[r2 + c0] + wx1 * fCld[r2 + c1] + wx2 * fCld[r2 + c2] + wx3 * fCld[r2 + c3]) +
            wy3 * (wx0 * fCld[r3 + c0] + wx1 * fCld[r3 + c1] + wx2 * fCld[r3 + c2] + wx3 * fCld[r3 + c3]);

          const tmp =
            wy0 * (wx0 * fTmp[r0 + c0] + wx1 * fTmp[r0 + c1] + wx2 * fTmp[r0 + c2] + wx3 * fTmp[r0 + c3]) +
            wy1 * (wx0 * fTmp[r1 + c0] + wx1 * fTmp[r1 + c1] + wx2 * fTmp[r1 + c2] + wx3 * fTmp[r1 + c3]) +
            wy2 * (wx0 * fTmp[r2 + c0] + wx1 * fTmp[r2 + c1] + wx2 * fTmp[r2 + c2] + wx3 * fTmp[r2 + c3]) +
            wy3 * (wx0 * fTmp[r3 + c0] + wx1 * fTmp[r3 + c1] + wx2 * fTmp[r3 + c2] + wx3 * fTmp[r3 + c3]);

          const sno = fSno
            ? wys0 * (wxs0 * fSno[r0 + c0] + wxs1 * fSno[r0 + c1] + wxs2 * fSno[r0 + c2] + wxs3 * fSno[r0 + c3]) +
              wys1 * (wxs0 * fSno[r1 + c0] + wxs1 * fSno[r1 + c1] + wxs2 * fSno[r1 + c2] + wxs3 * fSno[r1 + c3]) +
              wys2 * (wxs0 * fSno[r2 + c0] + wxs1 * fSno[r2 + c1] + wxs2 * fSno[r2 + c2] + wxs3 * fSno[r2 + c3]) +
              wys3 * (wxs0 * fSno[r3 + c0] + wxs1 * fSno[r3 + c1] + wxs2 * fSno[r3 + c2] + wxs3 * fSno[r3 + c3])
            : 0.0;

          const irrClamped = irr < 0 ? 0 : irr;
          const cldClamped = cld < 0 ? 0 : cld > 100 ? 100 : cld;
          const snoClamped = sno < 0 ? 0 : sno;

          if (useFloat) {
            pixels[out]     = irrClamped;
            pixels[out + 1] = cldClamped;
            pixels[out + 2] = tmp;
            pixels[out + 3] = snoClamped;
          } else {
            pixels[out]     = Math.max(0, Math.min(255, Math.round((irrClamped - ENCODE_MIN[0]) * invSpan0)));
            pixels[out + 1] = Math.max(0, Math.min(255, Math.round((cldClamped - ENCODE_MIN[1]) * invSpan1)));
            pixels[out + 2] = Math.max(0, Math.min(255, Math.round((tmp - ENCODE_MIN[2]) * invSpan2)));
            pixels[out + 3] = Math.max(0, Math.min(255, Math.round((snoClamped - ENCODE_MIN[3]) * invSpan3)));
          }
          out += 4;
        }
      }

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      if (useFloat) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, TEX_W, TEX_H, 0, gl.RGBA, gl.FLOAT, pixels);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TEX_W, TEX_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      }

      this._monthTex[monthIdx] = tex;
      if (this._onStatusChange) {
        const cachedCount = this._monthTex.filter(Boolean).length;
        this._onStatusChange(cachedCount, 12);
      }
    }

    _ensureMonthReady(monthIdx) {
      const m = ((monthIdx % 12) + 12) % 12;
      if (!this._monthTex[m] && this._ready && this._gl) {
        this._buildMonthTexture(m);
      }
    }

    _queuePriorityMonth(monthIdx) {
      const m = ((monthIdx % 12) + 12) % 12;
      if (this._monthTex[m] || this._monthInFlight.has(m)) return;
      this._monthInFlight.add(m);
      requestAnimationFrame(() => {
        this._monthInFlight.delete(m);
        this._ensureMonthReady(m);
        if (this._map) this._map.triggerRepaint();
      });
    }

    _scheduleRemainingPreload() {
      const start = Math.floor(this._monthFloat) % 12;
      const order = [];
      for (let d = 0; d <= 6; d++) {
        const a = (start + d) % 12;
        const b = (start - d + 12) % 12;
        if (!order.includes(a)) order.push(a);
        if (!order.includes(b)) order.push(b);
      }
      this._preloadQueue = order.filter((m) => !this._monthTex[m]);

      const stepIdle = (deadline) => {
        if (this._preloadQueue.length === 0) return;
        const nextM = this._preloadQueue.shift();
        this._ensureMonthReady(nextM);
        if (this._map) this._map.triggerRepaint();
        if (this._preloadQueue.length > 0) {
          scheduleNext();
        }
      };

      const scheduleNext = () => {
        if (global.requestIdleCallback) {
          this._idleHandle = global.requestIdleCallback(stepIdle, { timeout: 250 });
        } else {
          this._idleHandle = setTimeout(() => stepIdle(), 20);
        }
      };

      scheduleNext();
    }

    _uploadAllLayerLuts() {
      if (!this._gl || !global.AtlasLayers) return;
      const gl = this._gl;
      global.AtlasLayers.list().forEach((layer) => {
        let tex = this._lutTex.get(layer.id);
        if (!tex) {
          tex = gl.createTexture();
          this._lutTex.set(layer.id, tex);
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, layer.lut);
      });
    }

    /* ------------------------------------------------------------------
       Public state & sampling API
       ------------------------------------------------------------------ */
    isReady() {
      return this._ready;
    }

    setShowContours(enabled) {
      this._showContours = Boolean(enabled);
      if (this._map) this._map.triggerRepaint();
    }

    getShowContours() {
      return this._showContours;
    }

    refreshLayerLuts() {
      this._uploadAllLayerLuts();
      if (this._map) this._map.triggerRepaint();
    }

    getLayerId() {
      return this._activeLayerId;
    }

    getMonthFloat() {
      return this._monthFloat;
    }

    setMonthFloat(val) {
      this._monthFloat = ((val % 12) + 12) % 12;
      if (this._map) this._map.triggerRepaint();
    }

    setLayer(layerId) {
      if (layerId === this._activeLayerId) return;
      if (this._blendRaf) cancelAnimationFrame(this._blendRaf);

      this._prevLayerId = this._activeLayerId;
      this._activeLayerId = layerId;
      this._layerBlend = 0.0;

      const duration = 360;
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / duration);
        this._layerBlend = t * t * (3 - 2 * t);
        if (this._map) this._map.triggerRepaint();
        if (t < 1) {
          this._blendRaf = requestAnimationFrame(step);
        } else {
          this._prevLayerId = null;
          this._layerBlend = 1.0;
          this._blendRaf = null;
        }
      };
      this._blendRaf = requestAnimationFrame(step);
    }

    setUsEnergy(usEnergy) {
      this._usEnergy = usEnergy;
      if (this._gl && usEnergy && usEnergy.isReady()) {
        this.uploadUsTexture();
        if (this._map) this._map.triggerRepaint();
      }
    }

    uploadUsTexture() {
      if (!this._gl || !this._usEnergy || !this._usEnergy.isReady()) return;
      const gl = this._gl;
      const texW = 2048;
      const texH = 1024;
      const pixels = this._usEnergy.rasterizeTexture(texW, texH, this._useFloatTex);
      if (!pixels) return;

      if (!this._usTex) this._usTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this._usTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      if (this._useFloatTex) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, texW, texH, 0, gl.RGBA, gl.FLOAT, pixels);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, texW, texH, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      }
      this._usTexReady = true;
    }

    sampleFieldAt(lat, lon, fieldIndex, monthFloat = this._monthFloat) {
      if (fieldIndex === 3 || fieldIndex === 4) {
        if (!this._usEnergy || !this._usEnergy.isReady()) return null;
        const st = this._usEnergy.lookupAt(lat, lon);
        if (!st) return null;
        return fieldIndex === 3 ? st.price_cents : st.clean_pct;
      }
      if (!this._ready) return null;
      const gridIdx = fieldIndex === 5 ? 3 : fieldIndex;
      const meta = this._gridMeta;
      const step = meta.resolution_deg;
      const rows = meta.rows;
      const cols = meta.cols;

      const nLon = ((((lon + 180) % 360) + 360) % 360) - 180;
      const clampedLat = Math.max(meta.lat_min, Math.min(meta.lat_max, lat));

      const fy = (clampedLat - meta.lat_min) / step;
      const r0 = Math.max(0, Math.min(rows - 1, Math.floor(fy)));
      const r1 = Math.min(rows - 1, r0 + 1);
      const ty = fy - r0;

      let fx = (nLon - meta.lon_min) / step;
      if (fx < 0) fx += cols;
      const c0 = ((Math.floor(fx) % cols) + cols) % cols;
      const c1 = (c0 + 1) % cols;
      const tx = fx - Math.floor(fx);

      const m0 = Math.floor(monthFloat) % 12;
      const m1 = (m0 + 1) % 12;
      const tm = monthFloat - Math.floor(monthFloat);

      const monthArr = this._fields[gridIdx];
      if (!monthArr) return null;
      const arr0 = monthArr[m0];
      const arr1 = monthArr[m1];

      const i00 = r0 * cols + c0;
      const i01 = r0 * cols + c1;
      const i10 = r1 * cols + c0;
      const i11 = r1 * cols + c1;

      const v0 =
        (arr0[i00] * (1 - tx) + arr0[i01] * tx) * (1 - ty) +
        (arr0[i10] * (1 - tx) + arr0[i11] * tx) * ty;

      if (tm < 0.001) return v0;

      const v1 =
        (arr1[i00] * (1 - tx) + arr1[i01] * tx) * (1 - ty) +
        (arr1[i10] * (1 - tx) + arr1[i11] * tx) * ty;

      return v0 + (v1 - v0) * tm;
    }

    sampleAllAt(lat, lon) {
      if (!this._ready) return null;
      return {
        irradiance: this.sampleFieldAt(lat, lon, 0),
        cloud: this.sampleFieldAt(lat, lon, 1),
        temp: this.sampleFieldAt(lat, lon, 2),
        snow: this.sampleFieldAt(lat, lon, 5),
      };
    }
  }

  global.SolarHeatmapLayer = SolarHeatmapLayer;
})(window);
