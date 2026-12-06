import { Oklch } from './colorSpace';

export interface FilterParams {
  enabled: boolean;
  clashStrength: number; // 0..1 master multiplier for clash-adaptive grading
  ccdStrength: number;   // 0..1 DAZZ-CCD film base (slight desat, matte lift, vignette)
  desatSameHue: number;  // 0..1 selective desaturation around text hue
  huePull: number;       // 0..1 gentle Cohen-Or pull toward complement hue
  splitTone: number;     // 0..1 OKLab shadow/highlight split-toning opposing text
  grain: number;         // 0..1 monochrome film grain
  skinProtect: boolean;  // protect portrait skin tones from hue shift
}

export const DEFAULT_FILTER_PARAMS: FilterParams = {
  enabled: true,
  clashStrength: 0.48,
  ccdStrength: 0.38,
  desatSameHue: 0.65,
  huePull: 0.42,
  splitTone: 0.5,
  grain: 0.22,
  skinProtect: true,
};

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_image;
uniform vec2 u_resolution;
uniform vec3 u_textOklch;     // (L, C, H_deg)
uniform float u_enabled;      // 0 or 1
uniform float u_clash;        // 0..1 master adaptive clash strength
uniform float u_ccd;          // 0..1 CCD film base
uniform float u_desatSame;    // 0..1 same-hue background desaturation
uniform float u_huePull;      // 0..1 complementary hue attraction
uniform float u_splitTone;    // 0..1 OKLab split toning
uniform float u_grain;        // 0..1 luminance grain
uniform float u_skinProtect;  // 0 or 1

const float PI = 3.14159265359;

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(c, vec3(0.0031308)));
}

vec3 linearRgbToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);

  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinearRgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

float shortestAngleDiff(float a, float b) {
  float d = mod(a - b + 540.0, 360.0) - 180.0;
  return d;
}

float skinMaskYCbCr(vec3 srgb) {
  float cb = 128.0 - 37.797 * srgb.r - 74.203 * srgb.g + 112.0 * srgb.b;
  float cr = 128.0 + 112.0 * srgb.r - 93.786 * srgb.g - 18.214 * srgb.b;
  float cbMask = smoothstep(72.0, 92.0, cb) * (1.0 - smoothstep(122.0, 134.0, cb));
  float crMask = smoothstep(130.0, 142.0, cr) * (1.0 - smoothstep(168.0, 180.0, cr));
  return clamp(cbMask * crMask, 0.0, 1.0);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 tex = texture(u_image, v_uv);
  vec3 srgb = tex.rgb;

  if (u_enabled < 0.5) {
    outColor = vec4(srgb, tex.a);
    return;
  }

  vec3 lin = srgbToLinear(srgb);
  vec3 lab = linearRgbToOklab(lin);

  float L = lab.x;
  float C = length(lab.yz);
  float H = C > 0.0005 ? mod(degrees(atan(lab.z, lab.y)) + 360.0, 360.0) : 0.0;

  float skin = u_skinProtect > 0.5 ? skinMaskYCbCr(srgb) : 0.0;
  float nonSkin = 1.0 - skin * 0.78;

  float textL = u_textOklch.x;
  float textC = u_textOklch.y;
  float textH = u_textOklch.z;
  float isChromaticText = smoothstep(0.03, 0.09, textC);

  float clashAmt = u_clash;

  // 1. Same-hue selective desaturation: mute background pixels competing with the text hue
  if (isChromaticText > 0.01 && clashAmt > 0.001 && u_desatSame > 0.001) {
    float dh = abs(shortestAngleDiff(H, textH));
    float sameHueWeight = exp(-(dh * dh) / (2.0 * 38.0 * 38.0));
    float reduction = sameHueWeight * clashAmt * u_desatSame * 0.68 * isChromaticText * nonSkin;
    C *= (1.0 - reduction);
  }

  // 2. Simplified Cohen-Or complementary hue attraction
  float compH = mod(textH + 180.0, 360.0);
  if (isChromaticText > 0.01 && clashAmt > 0.001 && u_huePull > 0.001 && C > 0.015) {
    float diffToComp = shortestAngleDiff(compH, H); // signed -180..180
    // Gentle smooth pull strongest on mid-chroma non-skin colors
    float pullMask = smoothstep(0.015, 0.07, C) * nonSkin;
    float shift = clamp(diffToComp, -90.0, 90.0) * 0.28 * clashAmt * u_huePull * isChromaticText * pullMask;
    H = mod(H + shift + 360.0, 360.0);
  }

  // Reconstruct a, b
  float rad = radians(H);
  vec2 ab = vec2(cos(rad), sin(rad)) * C;

  // 3. OKLab Split-Toning opposing the text color
  if (clashAmt > 0.001 && u_splitTone > 0.001) {
    float shadowMask = 1.0 - smoothstep(0.12, 0.62, L);
    float highlightMask = smoothstep(0.45, 0.92, L);

    float compRad = radians(compH);
    vec2 compDir = vec2(cos(compRad), sin(compRad));

    // For achromatic black/white text, give subtle cinematic cool-shadow / warm-highlight split
    vec2 shadowDir = mix(vec2(-0.35, -0.94), compDir, isChromaticText);
    vec2 highlightDir = mix(vec2(0.25, 0.85), -compDir * 0.35 + compDir * 0.65, isChromaticText);

    float splitAmt = clashAmt * u_splitTone * nonSkin;
    // If text is bright, deepen & tint shadows stronger; if text is deep, tint mid/highlights cleaner
    float brightText = smoothstep(0.45, 0.72, textL);
    ab += shadowDir * shadowMask * (0.024 + 0.018 * brightText) * splitAmt;
    ab += highlightDir * highlightMask * (0.014 + 0.012 * (1.0 - brightText)) * splitAmt;

    // Slight complementary luminance counter-push to sharpen text pop
    float lPush = mix(0.032, -0.042, brightText) * clashAmt * 0.7;
    L = clamp(L + lPush * (0.3 + 0.7 * (1.0 - highlightMask)), 0.0, 1.0);
  }

  // 4. DAZZ-CCD film base: subtle global desaturation, matte black lift, gentle S-curve, vignette
  if (u_ccd > 0.001) {
    // Global saturation trim so flat digital pop text leaps off the analog photo
    ab *= (1.0 - 0.24 * u_ccd);

    // Gentle S-curve contrast + subtle matte black lift
    float sCurve = L - 0.055 * sin(2.0 * PI * L);
    L = mix(L, sCurve, u_ccd * 0.75);
    L = mix(L, L * 0.94 + 0.028, u_ccd * 0.65);

    // Subtle nostalgic warm-neutral CCD cast when text isn't overriding
    ab += vec2(0.004, 0.008) * u_ccd * (1.0 - clashAmt * 0.5);

    // Soft radial vignette
    vec2 d = v_uv - 0.5;
    float vig = smoothstep(0.32, 0.86, length(d));
    L *= (1.0 - vig * 0.16 * u_ccd);
  }

  // 5. Fine monochrome luminance film grain
  if (u_grain > 0.001) {
    vec2 px = v_uv * min(u_resolution, vec2(1400.0));
    float n = (hash12(floor(px)) - 0.5) * 0.085 * u_grain;
    // Grain is slightly stronger in midtones, gentle in pure highlights/blacks
    float midMask = 1.0 - abs(L * 2.0 - 1.0) * 0.55;
    L = clamp(L + n * midMask, 0.0, 1.0);
  }

  vec3 outLin = oklabToLinearRgb(vec3(L, ab.x, ab.y));
  vec3 outSrgb = linearToSrgb(outLin);
  outColor = vec4(outSrgb, tex.a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('Shader compile error:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export class ClashFilterRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private uploadedSource: HTMLImageElement | HTMLCanvasElement | null = null;

  constructor(canvas?: HTMLCanvasElement) {
    this.canvas = canvas ?? document.createElement('canvas');
    this.gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      antialias: false,
    });
    if (this.gl) {
      this.initPipeline(this.gl);
    }
  }

  private initPipeline(gl: WebGL2RenderingContext) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Program link error:', gl.getProgramInfoLog(prog));
      return;
    }
    this.program = prog;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.texture = tex;

    const uNames = [
      'u_image',
      'u_resolution',
      'u_textOklch',
      'u_enabled',
      'u_clash',
      'u_ccd',
      'u_desatSame',
      'u_huePull',
      'u_splitTone',
      'u_grain',
      'u_skinProtect',
    ];
    for (const name of uNames) {
      this.uniforms[name] = gl.getUniformLocation(prog, name);
    }
  }

  public isWebGLReady(): boolean {
    return Boolean(this.gl && this.program && this.texture);
  }

  public setImage(source: HTMLImageElement | HTMLCanvasElement) {
    if (!this.gl || !this.texture) return;
    const w = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const h = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    if (w === 0 || h === 0) return;

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.uploadedSource = source;
  }

  public render(
    source: HTMLImageElement | HTMLCanvasElement,
    textOklch: Oklch,
    params: FilterParams
  ): HTMLCanvasElement {
    const w = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const h = source instanceof HTMLImageElement ? source.naturalHeight : source.height;

    if (!this.gl || !this.program || !this.texture) {
      // Canvas2D fallback if WebGL2 unavailable
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      const ctx = this.canvas.getContext('2d');
      ctx?.drawImage(source, 0, 0, w, h);
      return this.canvas;
    }

    if (this.uploadedSource !== source) {
      this.setImage(source);
    }

    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    gl.uniform1i(this.uniforms.u_image, 0);
    gl.uniform2f(this.uniforms.u_resolution, this.canvas.width, this.canvas.height);
    gl.uniform3f(this.uniforms.u_textOklch, textOklch.L, textOklch.C, textOklch.H);
    gl.uniform1f(this.uniforms.u_enabled, params.enabled ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.u_clash, params.clashStrength);
    gl.uniform1f(this.uniforms.u_ccd, params.ccdStrength);
    gl.uniform1f(this.uniforms.u_desatSame, params.desatSameHue);
    gl.uniform1f(this.uniforms.u_huePull, params.huePull);
    gl.uniform1f(this.uniforms.u_splitTone, params.splitTone);
    gl.uniform1f(this.uniforms.u_grain, params.grain);
    gl.uniform1f(this.uniforms.u_skinProtect, params.skinProtect ? 1.0 : 0.0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  public dispose() {
    if (this.gl && this.texture) {
      this.gl.deleteTexture(this.texture);
    }
    if (this.gl && this.program) {
      this.gl.deleteProgram(this.program);
    }
    this.uploadedSource = null;
  }
}
