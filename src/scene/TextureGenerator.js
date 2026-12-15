import * as THREE from 'three';

/**
 * High-Resolution Procedural PBR Texture & Real-Time Subsurface Scattering (SSS) Module
 *
 * Generates 512px-1024px Diffuse, Tangent-Space Normal, and Roughness maps for:
 *  - Organic wet tongue mucosa (central sulcus, circumvallate & filiform micro-papillae)
 *  - Cortical bone micro-porosity (cranium, cervical spine C1-C6, mandible, hyoid)
 *  - Striated pharyngeal muscle fibers (superior/middle/inferior constrictors & soft palate)
 *  - Architectural obsidian-graphite studio pedestal with hairline Rub el Hizb etching
 * Plus a real-time Fast Subsurface Scattering (Barré-Brisebois translucency) material modifier.
 */

function createCanvas(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext('2d') };
}

function heightCanvasToNormalTexture(heightCanvas, strength = 2.0) {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d');
  const srcData = srcCtx.getImageData(0, 0, w, h).data;

  const { canvas: outCanvas, ctx: outCtx } = createCanvas(w);
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x, y) => {
    const cx = (x + w) % w;
    const cy = (y + h) % h;
    return srcData[(cy * w + cx) * 4] / 255.0;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const nz = 1.0;
      const len = Math.hypot(dx, dy, nz);

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const tex = new THREE.CanvasTexture(outCanvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Injects real-time Fast Subsurface Scattering (wrap lighting + view-dependent
 * backlit translucency) into any MeshPhysicalMaterial / MeshStandardMaterial
 * so organic tongue, gums, muscle, and dental enamel react to light like real tissue.
 */
export function applySubsurfaceScattering(material, {
  color = '#d9384a',
  intensity = 0.42,
  power = 2.4,
  wrap = 0.45,
} = {}) {
  const sssCol = new THREE.Color(color);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSssColor = { value: sssCol };
    shader.uniforms.uSssIntensity = { value: intensity };
    shader.uniforms.uSssPower = { value: power };
    shader.uniforms.uSssWrap = { value: wrap };

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSssColor;
        uniform float uSssIntensity;
        uniform float uSssPower;
        uniform float uSssWrap;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Real-time Fast Subsurface Scattering (wrap diffuse + grazing rim translucency)
        vec3 sssViewDir = normalize(vViewPosition);
        float sssFresnel = pow(1.0 - clamp(abs(dot(normal, sssViewDir)), 0.0, 1.0), uSssPower);
        vec3 sssKeyDir = normalize(vec3(0.58, 0.72, 0.48));
        float sssWrapLight = clamp((dot(normal, sssKeyDir) + uSssWrap) / (1.0 + uSssWrap), 0.0, 1.0);
        float sssBack = pow(clamp(dot(sssViewDir, -normalize(sssKeyDir + normal * 0.45)), 0.0, 1.0), 3.0);
        reflectedLight.directDiffuse += uSssColor * (sssWrapLight * 0.24 + sssFresnel * 0.55 + sssBack * 0.65) * uSssIntensity;`
      );
  };
  material.customProgramCacheKey = () => `sss_${color}_${intensity}_${power}`;
  return material;
}

/**
 * Shades interior back-faces (!gl_FrontFacing) exposed by the sagittal clipping plane
 * with warm, matte solid cross-section tone so sliced bones, gums & lips look solid,
 * never like hollow paper shells. Safely chains onto existing onBeforeCompile (e.g. SSS).
 */
export function applySolidCutInterior(material, {
  tint = '#b9ac96',
  mixFactor = 0.42,
  darken = 0.68,
} = {}) {
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey ? material.customProgramCacheKey() : 'base';
  const cutCol = new THREE.Color(tint);

  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    shader.uniforms.uCutInteriorCol = { value: cutCol };
    shader.uniforms.uCutInteriorMix = { value: mixFactor };
    shader.uniforms.uCutInteriorDark = { value: darken };

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCutInteriorCol;
        uniform float uCutInteriorMix;
        uniform float uCutInteriorDark;`
      )
      .replace(
        '#include <tonemapping_fragment>',
        `if (!gl_FrontFacing) {
          gl_FragColor.rgb = mix(gl_FragColor.rgb * uCutInteriorDark, uCutInteriorCol, uCutInteriorMix);
        }
        #include <tonemapping_fragment>`
      );
  };
  material.customProgramCacheKey = () => `${prevKey}_cut_${tint}_${mixFactor}_${darken}`;
  return material;
}

/**
 * High-resolution 1024x1024 anatomical human tongue PBR textures.
 *
 * UV Contract (matches TongueMesh.js with flipY = true):
 *   u = 0.50 -> exact TOP dorsal midline (median sulcus + foramen cecum)
 *   u in [0.24, 0.76] -> dorsal surface (velvety filiform/fungiform/circumvallate papillae)
 *   u < 0.24 or u > 0.76 -> smooth moist ventral underside + sublingual veins + frenulum AO
 *   v = 1.0 (canvas top, py = 0) -> anterior apex / tip
 *   v = 0.0 (canvas bottom, py = size) -> posterior pharyngeal root (lingual tonsil)
 */
export function createTongueTextures() {
  const size = 1024;
  const { canvas: diffCanvas, ctx: diffCtx } = createCanvas(size);
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);
  const { canvas: roughCanvas, ctx: rCtx } = createCanvas(size);

  // 1. Base circumferential mucosa gradient (u = 0 ventral -> u = 0.5 dorsal midline -> u = 1 ventral)
  // Calibrated under bright studio key light for rich, living healthy coral-rose (never washed-out pastel!)
  const uGrad = diffCtx.createLinearGradient(0, 0, size, 0);
  uGrad.addColorStop(0.00, '#862e42'); // ventral midline AO (frenulum junction)
  uGrad.addColorStop(0.14, '#a64156'); // ventral sublingual mucosa
  uGrad.addColorStop(0.24, '#bc5167'); // right lateral margin (rich vascular coral-rose)
  uGrad.addColorStop(0.35, '#cc677a'); // right dorsum
  uGrad.addColorStop(0.46, '#d4798a'); // healthy velvety central dorsum
  uGrad.addColorStop(0.50, '#b24f63'); // median dorsal sulcus shadow
  uGrad.addColorStop(0.54, '#d4798a');
  uGrad.addColorStop(0.65, '#cc677a'); // left dorsum
  uGrad.addColorStop(0.76, '#bc5167'); // left lateral margin
  uGrad.addColorStop(0.86, '#a64156'); // ventral sublingual mucosa
  uGrad.addColorStop(1.00, '#862e42'); // ventral midline AO
  diffCtx.fillStyle = uGrad;
  diffCtx.fillRect(0, 0, size, size);

  // 2. Longitudinal tone (py = 0 is tip v=1, py = size is posterior root v=0)
  const vGrad = diffCtx.createLinearGradient(0, 0, 0, size);
  vGrad.addColorStop(0.00, 'rgba(196, 72, 96, 0.26)');  // rosy-coral vascular apex
  vGrad.addColorStop(0.18, 'rgba(238, 186, 198, 0.08)'); // very subtle velvety anterior dorsum
  vGrad.addColorStop(0.55, 'rgba(232, 178, 190, 0.10)'); // gentle physiological sheen on mid-dorsum
  vGrad.addColorStop(0.72, 'rgba(130, 36, 54, 0.28)');  // sulcus terminalis transition
  vGrad.addColorStop(1.00, 'rgba(88, 20, 34, 0.54)');   // deep pharyngeal root & vallecula
  diffCtx.fillStyle = vGrad;
  diffCtx.fillRect(0, 0, size, size);

  // Neutral height baseline
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  // 3. Anatomically zoned roughness: velvety-matte papillary dorsum vs slick wet ventral/margins
  const rGrad = rCtx.createLinearGradient(0, 0, size, 0);
  rGrad.addColorStop(0.00, '#3e3e3e'); // wet glossy ventral underside
  rGrad.addColorStop(0.18, '#4c4c4c');
  rGrad.addColorStop(0.25, '#787878'); // lateral margin transition
  rGrad.addColorStop(0.34, '#b0b0b0'); // velvety filiform papillae dorsum (matte-moist, not plastic!)
  rGrad.addColorStop(0.50, '#969696'); // slight saliva pooling in median sulcus
  rGrad.addColorStop(0.66, '#b0b0b0');
  rGrad.addColorStop(0.75, '#787878');
  rGrad.addColorStop(0.82, '#4c4c4c');
  rGrad.addColorStop(1.00, '#3e3e3e');
  rCtx.fillStyle = rGrad;
  rCtx.fillRect(0, 0, size, size);

  // Deterministic PRNG
  let seed = 4219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // 4. Organic vascular mottling across mucosa (breaks up uniform CG gradients)
  for (let i = 0; i < 160; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rad = 18 + rand() * 54;
    const isLight = rand() > 0.45 && x > size * 0.28 && x < size * 0.72 && y > size * 0.12 && y < size * 0.66;
    const g = diffCtx.createRadialGradient(x, y, 2, x, y, rad);
    if (isLight) {
      g.addColorStop(0, 'rgba(248, 224, 229, 0.09)');
      g.addColorStop(1, 'rgba(248, 224, 229, 0)');
    } else {
      g.addColorStop(0, 'rgba(136, 36, 56, 0.08)');
      g.addColorStop(1, 'rgba(136, 36, 56, 0)');
    }
    diffCtx.fillStyle = g;
    diffCtx.beginPath();
    diffCtx.arc(x, y, rad, 0, Math.PI * 2);
    diffCtx.fill();
  }

  // 5. Median dorsal sulcus (u = 0.50, running from near apex py=0.07*size to foramen cecum py=0.70*size)
  const sulcusGrad = hCtx.createLinearGradient(size * 0.465, 0, size * 0.535, 0);
  sulcusGrad.addColorStop(0.0, 'rgba(128,128,128,0)');
  sulcusGrad.addColorStop(0.5, 'rgba(24,24,24,0.88)');
  sulcusGrad.addColorStop(1.0, 'rgba(128,128,128,0)');
  hCtx.fillStyle = sulcusGrad;
  hCtx.fillRect(size * 0.465, size * 0.07, size * 0.07, size * 0.63);

  const sulcusDiff = diffCtx.createLinearGradient(size * 0.472, 0, size * 0.528, 0);
  sulcusDiff.addColorStop(0.0, 'rgba(120, 32, 48, 0)');
  sulcusDiff.addColorStop(0.5, 'rgba(120, 32, 48, 0.28)');
  sulcusDiff.addColorStop(1.0, 'rgba(120, 32, 48, 0)');
  diffCtx.fillStyle = sulcusDiff;
  diffCtx.fillRect(size * 0.472, size * 0.07, size * 0.056, size * 0.63);

  // 6. Dense velvety filiform papillae micro-relief on anterior 2/3 dorsum (u in [0.24, 0.76], py in [0.02, 0.68])
  for (let i = 0; i < 11500; i++) {
    const u = 0.235 + rand() * 0.53;
    const py = (0.015 + rand() * 0.675) * size;
    const px = u * size;
    const centerBias = 1.0 - Math.min(1, Math.abs(u - 0.5) / 0.265);
    const r = 1.0 + rand() * 2.2;
    const alpha = (0.05 + rand() * 0.09) * (0.45 + 0.55 * centerBias);

    // Subtle pale keratinized tips on central filiform papillae (authentic lifelike tongue sheen)
    diffCtx.fillStyle =
      rand() < 0.58 * (0.6 + 0.4 * centerBias)
        ? `rgba(248, 222, 228, ${alpha})`
        : `rgba(148, 44, 64, ${alpha * 0.85})`;
    diffCtx.beginPath();
    diffCtx.arc(px, py, r, 0, Math.PI * 2);
    diffCtx.fill();

    // Raised micro-bump in height map for velvety normal grain
    hCtx.fillStyle = `rgba(225, 225, 225, ${0.14 + rand() * 0.22})`;
    hCtx.beginPath();
    hCtx.arc(px, py, r * 1.12, 0, Math.PI * 2);
    hCtx.fill();

    // Fine micro-roughness speckle
    rCtx.fillStyle = rand() > 0.35 ? 'rgba(218, 218, 218, 0.16)' : 'rgba(84, 84, 84, 0.12)';
    rCtx.beginPath();
    rCtx.arc(px, py, r * 1.15, 0, Math.PI * 2);
    rCtx.fill();
  }

  // 7. Scattered fungiform papillae (distinct small rosy-red taste buds concentrated near tip & margins)
  for (let i = 0; i < 220; i++) {
    const edgeChoice = rand();
    let u;
    let pyFrac;
    if (edgeChoice < 0.45) {
      // Anterior tip & blade cluster
      u = 0.27 + rand() * 0.46;
      pyFrac = 0.02 + rand() * 0.26;
    } else {
      // Lateral dorsal borders
      const side = rand() > 0.5 ? 1 : -1;
      u = 0.5 + side * (0.12 + rand() * 0.13);
      pyFrac = 0.06 + rand() * 0.56;
    }
    const px = u * size;
    const py = pyFrac * size;
    const r = 2.4 + rand() * 2.1;

    diffCtx.fillStyle = 'rgba(182, 56, 76, 0.36)';
    diffCtx.beginPath();
    diffCtx.arc(px, py, r, 0, Math.PI * 2);
    diffCtx.fill();

    diffCtx.fillStyle = 'rgba(242, 152, 168, 0.26)';
    diffCtx.beginPath();
    diffCtx.arc(px - 0.5, py - 0.5, r * 0.55, 0, Math.PI * 2);
    diffCtx.fill();

    hCtx.fillStyle = 'rgba(242, 242, 242, 0.48)';
    hCtx.beginPath();
    hCtx.arc(px, py, r * 1.08, 0, Math.PI * 2);
    hCtx.fill();
  }

  // 8. Lateral foliate papillae vertical mucosal folds near posterior margins
  for (const side of [-1, 1]) {
    const baseU = 0.5 + side * 0.235;
    for (let k = 0; k < 6; k++) {
      const py = size * (0.56 + k * 0.022);
      const px = baseU * size;
      diffCtx.strokeStyle = 'rgba(130, 36, 54, 0.28)';
      diffCtx.lineWidth = 3.2;
      diffCtx.beginPath();
      diffCtx.moveTo(px - 12, py);
      diffCtx.lineTo(px + 12, py + 3);
      diffCtx.stroke();

      hCtx.strokeStyle = 'rgba(42, 42, 42, 0.55)';
      hCtx.lineWidth = 3.5;
      hCtx.beginPath();
      hCtx.moveTo(px - 12, py);
      hCtx.lineTo(px + 12, py + 3);
      hCtx.stroke();
    }
  }

  // 9. Sulcus terminalis + subtle V-shaped row of 11 circumvallate papillae (apex pointing posteriorly at py = 0.72*size)
  for (let i = -5; i <= 5; i++) {
    const px = size * (0.5 + i * 0.034);
    const py = size * (0.72 - Math.abs(i) * 0.017);
    const rad = i === 0 ? 6.8 : 6.0 - Math.abs(i) * 0.22;

    // Surrounding trench (vallum moat)
    diffCtx.beginPath();
    diffCtx.arc(px, py, rad * 1.24, 0, Math.PI * 2);
    diffCtx.fillStyle = 'rgba(112, 28, 44, 0.24)';
    diffCtx.fill();

    // Central raised papilla dome
    diffCtx.beginPath();
    diffCtx.arc(px, py, rad * 0.84, 0, Math.PI * 2);
    diffCtx.fillStyle = 'rgba(222, 126, 144, 0.30)';
    diffCtx.fill();

    hCtx.beginPath();
    hCtx.arc(px, py, rad * 1.26, 0, Math.PI * 2);
    hCtx.fillStyle = 'rgba(56, 56, 56, 0.44)';
    hCtx.fill();

    hCtx.beginPath();
    hCtx.arc(px, py, rad * 0.85, 0, Math.PI * 2);
    hCtx.fillStyle = 'rgba(226, 226, 226, 0.62)';
    hCtx.fill();
  }

  // 10. Posterior pharyngeal root: cobblestone lingual tonsil nodules (py in [0.74, 0.98])
  for (let i = 0; i < 145; i++) {
    const u = 0.25 + rand() * 0.50;
    const py = (0.74 + rand() * 0.24) * size;
    const px = u * size;
    const rad = 7 + rand() * 9;

    diffCtx.beginPath();
    diffCtx.arc(px, py, rad, 0, Math.PI * 2);
    diffCtx.fillStyle = 'rgba(128, 36, 54, 0.22)';
    diffCtx.fill();

    diffCtx.beginPath();
    diffCtx.arc(px - 1, py - 1, rad * 0.65, 0, Math.PI * 2);
    diffCtx.fillStyle = 'rgba(202, 92, 112, 0.18)';
    diffCtx.fill();

    hCtx.beginPath();
    hCtx.arc(px, py, rad, 0, Math.PI * 2);
    hCtx.fillStyle = 'rgba(218, 218, 218, 0.42)';
    hCtx.fill();
  }

  // 11. Ventral underside: delicate branching sublingual (ranine) veins near u < 0.21 & u > 0.79
  const drawVein = (startX, startY, dirX) => {
    diffCtx.save();
    diffCtx.strokeStyle = 'rgba(92, 54, 96, 0.24)';
    diffCtx.lineWidth = 4.0;
    diffCtx.lineCap = 'round';
    diffCtx.beginPath();
    let x = startX;
    let y = startY;
    diffCtx.moveTo(x, y);
    for (let s = 0; s < 10; s++) {
      x += dirX * (3 + rand() * 9) + (rand() - 0.5) * 8;
      y -= 44 + rand() * 24;
      diffCtx.lineTo(x, y);
    }
    diffCtx.stroke();
    diffCtx.restore();
  };
  drawVein(size * 0.08, size * 0.72, 0.6);
  drawVein(size * 0.14, size * 0.66, 0.4);
  drawVein(size * 0.92, size * 0.72, -0.6);
  drawVein(size * 0.86, size * 0.66, -0.4);

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 8;

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 2.8);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;

  return { map, normalMap, roughnessMap };
}

/**
 * High-resolution 1024x1024 anatomical SAGITTAL tongue cross-section texture (Netter / MRI atlas style)
 * + 512x512 bilateral CORONAL tongue cross-section texture.
 *
 * Sagittal UV calibration (matches TongueMesh.capPlane 1.4x1.4 centered at local (0, -0.04, 0.18)):
 *   Inner chin / Genial tubercle (z=+0.41, y=-0.22) -> px = 0.336 * size, py = 0.629 * size
 *   Hyoid bone base              (z=-0.15, y=-0.32) -> px = 0.736 * size, py = 0.700 * size
 *   Palatal dorsum vault         (z=+0.15, y=+0.26) -> px = 0.521 * size, py = 0.286 * size
 *   Anterior apex                (z=+0.62, y=+0.15) -> px = 0.186 * size, py = 0.364 * size
 */
export function createTongueMuscleCapTexture() {
  // ---- A. 512x512 SOFT FLESHY SAGITTAL TONGUE TISSUE CROSS-SECTION ----
  const size = 512;
  const { canvas: sagCanvas, ctx } = createCanvas(size);
  const { canvas: sagHCanvas, ctx: hCtx } = createCanvas(size);

  const chinX = size * 0.34;
  const chinY = size * 0.63;

  // Natural warm fleshy rose-pink muscular interior (matches gums/palate/tongue mucosa harmoniously)
  const bg = ctx.createRadialGradient(chinX + 35, chinY - 40, 14, size * 0.50, size * 0.48, size * 0.54);
  bg.addColorStop(0.00, '#cb6b7e');
  bg.addColorStop(0.45, '#be586d');
  bg.addColorStop(0.82, '#ad485d');
  bg.addColorStop(1.00, '#9c3d51');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  let seed = 8821;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // Soft organic living tissue variation (subtle cloudy mottling)
  for (let i = 0; i < 140; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 14 + rand() * 38;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    if (rand() > 0.48) {
      g.addColorStop(0, 'rgba(226, 146, 162, 0.08)');
      g.addColorStop(1, 'rgba(226, 146, 162, 0)');
    } else {
      g.addColorStop(0, 'rgba(132, 42, 62, 0.08)');
      g.addColorStop(1, 'rgba(132, 42, 62, 0)');
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Very subtle, whisper-soft organic muscle fiber flow (natural depth without looking like a striped fan!)
  for (let i = 0; i < 64; i++) {
    const t = i / 63;
    const angle = (-162 + t * 176) * (Math.PI / 180);
    const len = size * (0.42 + 0.14 * Math.sin(t * Math.PI));
    const a = angle + (rand() - 0.5) * 0.03;
    const ex = chinX + Math.cos(a) * len;
    const ey = chinY + Math.sin(a) * len;
    const bend = (t - 0.45) * 32;
    const cx = chinX + Math.cos(a) * len * 0.52 + Math.sin(a) * bend * 0.35;
    const cy = chinY + Math.sin(a) * len * 0.52 - Math.cos(a) * bend * 0.40;

    ctx.strokeStyle = i % 2 === 0 ? 'rgba(228, 154, 168, 0.07)' : 'rgba(134, 46, 64, 0.09)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(chinX, chinY);
    ctx.quadraticCurveTo(cx, cy, ex, ey);
    ctx.stroke();

    hCtx.strokeStyle = i % 2 === 0 ? 'rgba(156, 156, 156, 0.18)' : 'rgba(108, 108, 108, 0.18)';
    hCtx.lineWidth = 3.0;
    hCtx.beginPath();
    hCtx.moveTo(chinX, chinY);
    hCtx.quadraticCurveTo(cx, cy, ex, ey);
    hCtx.stroke();
  }

  // Fine organic fleshy micro-grain across interior
  for (let i = 0; i < 1200; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const rad = 1.0 + rand() * 2.2;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(232, 162, 176, 0.07)' : 'rgba(126, 40, 58, 0.07)';
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  const sagMap = new THREE.CanvasTexture(sagCanvas);
  sagMap.colorSpace = THREE.SRGBColorSpace;
  sagMap.anisotropy = 4;
  const sagNormal = heightCanvasToNormalTexture(sagHCanvas, 0.80);

  // ---- B. 512x512 SOFT BILATERAL CORONAL CROSS-SECTION (Subtle Lingual Septum) ----
  const cSize = 512;
  const { canvas: corCanvas, ctx: cCtx } = createCanvas(cSize);
  const { canvas: corHCanvas, ctx: chCtx } = createCanvas(cSize);

  const cBg = cCtx.createRadialGradient(cSize * 0.5, cSize * 0.48, 14, cSize * 0.5, cSize * 0.48, cSize * 0.48);
  cBg.addColorStop(0.0, '#c8667a');
  cBg.addColorStop(0.58, '#ba556a');
  cBg.addColorStop(1.0, '#a64459');
  cCtx.fillStyle = cBg;
  cCtx.fillRect(0, 0, cSize, cSize);

  chCtx.fillStyle = '#808080';
  chCtx.fillRect(0, 0, cSize, cSize);

  // Whisper-soft organic bilateral tissue grain
  for (let i = 0; i < 900; i++) {
    const x = rand() * cSize;
    const y = rand() * cSize;
    const r = 1.2 + rand() * 2.4;
    cCtx.fillStyle = rand() > 0.5 ? 'rgba(232, 164, 178, 0.08)' : 'rgba(128, 42, 60, 0.08)';
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();
  }

  // Subtle central pale Lingual Septum hint (natural, not stark white)
  const sepGrad = cCtx.createLinearGradient(cSize * 0.488, 0, cSize * 0.512, 0);
  sepGrad.addColorStop(0.0, 'rgba(238, 194, 204, 0)');
  sepGrad.addColorStop(0.5, 'rgba(238, 194, 204, 0.24)');
  sepGrad.addColorStop(1.0, 'rgba(238, 194, 204, 0)');
  cCtx.fillStyle = sepGrad;
  cCtx.fillRect(cSize * 0.488, cSize * 0.28, cSize * 0.024, cSize * 0.40);

  const corMap = new THREE.CanvasTexture(corCanvas);
  corMap.colorSpace = THREE.SRGBColorSpace;
  corMap.anisotropy = 4;
  const corNormal = heightCanvasToNormalTexture(corHCanvas, 0.70);

  return {
    sagittal: { map: sagMap, normalMap: sagNormal },
    coronal: { map: corMap, normalMap: corNormal },
  };
}

/**
 * Cortical bone organic micro-grain normal & roughness maps (cranium, spine, mandible).
 */
export function createBoneTextures() {
  const size = 256;
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  let seed = 9001;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // Subtle organic bone mineral grain & fine pores
  for (let i = 0; i < 1600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 1 + rand() * 5;
    const ry = 0.8 + rand() * 2.5;
    const shade = rand() > 0.5 ? 150 : 108;
    hCtx.fillStyle = `rgba(${shade},${shade},${shade},0.22)`;
    hCtx.beginPath();
    hCtx.ellipse(x, y, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
    hCtx.fill();
  }

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 1.3);
  normalMap.repeat.set(3, 3);
  return { normalMap };
}

/**
 * Striated anatomical pharyngeal & soft-palate muscle fiber texture + normal map.
 */
export function createMuscleTextures() {
  const size = 256;
  const { canvas: diffCanvas, ctx: diffCtx } = createCanvas(size);
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);

  diffCtx.fillStyle = '#b45869';
  diffCtx.fillRect(0, 0, size, size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  let seed = 777;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  // Fine striated myofibril bands
  for (let y = 0; y < size; y += 3) {
    const alpha = 0.08 + rand() * 0.14;
    diffCtx.fillStyle = rand() > 0.5 ? `rgba(230,145,160,${alpha})` : `rgba(110,36,52,${alpha})`;
    diffCtx.fillRect(0, y, size, 1.5);

    const hVal = rand() > 0.5 ? 168 : 96;
    hCtx.fillStyle = `rgba(${hVal},${hVal},${hVal},0.35)`;
    hCtx.fillRect(0, y, size, 1.8);
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 1.6);
  normalMap.repeat.set(2, 2);
  return { map, normalMap };
}

/**
 * Palatal mucosa rugae PBR textures (512x512).
 */
export function createPalateTextures() {
  const size = 512;
  const { canvas: diffCanvas, ctx: diffCtx } = createCanvas(size);
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);

  const baseGrad = diffCtx.createLinearGradient(0, 0, 0, size);
  baseGrad.addColorStop(0.0, '#de9aa8');
  baseGrad.addColorStop(0.65, '#ce7e91');
  baseGrad.addColorStop(1.0, '#bc6b7f');
  diffCtx.fillStyle = baseGrad;
  diffCtx.fillRect(0, 0, size, size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 6; i++) {
    const y = 42 + i * 32;
    diffCtx.strokeStyle = 'rgba(176, 74, 96, 0.25)';
    diffCtx.lineWidth = 7;
    diffCtx.beginPath();
    diffCtx.moveTo(40, y + 12);
    diffCtx.quadraticCurveTo(size * 0.5, y - 16, size - 40, y + 12);
    diffCtx.stroke();

    hCtx.strokeStyle = 'rgba(215, 215, 215, 0.55)';
    hCtx.lineWidth = 8;
    hCtx.beginPath();
    hCtx.moveTo(40, y + 12);
    hCtx.quadraticCurveTo(size * 0.5, y - 16, size - 40, y + 12);
    hCtx.stroke();
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 1.8);
  return { map, normalMap };
}

/**
 * Monochrome obsidian-graphite studio pedestal with hairline Rub el Hizb etching (1024x1024).
 */
export function createPedestalTextures() {
  const size = 1024;
  const { canvas: diffCanvas, ctx } = createCanvas(size);
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);

  const cx = size / 2;
  const cy = size / 2;

  const bg = ctx.createRadialGradient(cx, cy, 30, cx, cy, size * 0.5);
  bg.addColorStop(0.0, '#1c1c1c');
  bg.addColorStop(0.55, '#121212');
  bg.addColorStop(0.92, '#0a0a0a');
  bg.addColorStop(1.0, '#070707');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  const drawEtching = (targetCtx, strokePrimary, strokeAccent, scaleW) => {
    targetCtx.save();
    targetCtx.translate(cx, cy);

    targetCtx.strokeStyle = strokePrimary;
    [130, 210, 295, 385, 456, 480].forEach((r, idx) => {
      targetCtx.lineWidth = (idx === 4 ? 3.2 : 1.5) * scaleW;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, r, 0, Math.PI * 2);
      targetCtx.stroke();
    });

    [220, 320].forEach((sq, idx) => {
      targetCtx.strokeStyle = idx === 0 ? strokeAccent : strokePrimary;
      targetCtx.lineWidth = (idx === 0 ? 2.0 : 1.5) * scaleW;
      for (let rot = 0; rot < 2; rot++) {
        targetCtx.save();
        targetCtx.rotate((rot * Math.PI) / 4);
        targetCtx.strokeRect(-sq / 2, -sq / 2, sq, sq);
        targetCtx.restore();
      }
    });

    targetCtx.strokeStyle = strokePrimary;
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const major = i % 6 === 0;
      const r1 = major ? 414 : 434;
      const r2 = 452;
      targetCtx.lineWidth = (major ? 2.2 : 1.1) * scaleW;
      targetCtx.beginPath();
      targetCtx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      targetCtx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      targetCtx.stroke();
    }

    targetCtx.restore();
  };

  drawEtching(ctx, 'rgba(255, 255, 255, 0.13)', 'rgba(255, 255, 255, 0.22)', 1.0);
  drawEtching(hCtx, '#c4c4c4', '#dedede', 1.3);

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 1.8);
  return { map, normalMap };
}

/**
 * Ceria Alam panorama backdrop (2048×1024 equirectangular).
 * Light: sunny blue sky, fluffy clouds, layered green hills & tiny flowers.
 * Dark: dreamy night sky with stars, a warm moon and deep green hills.
 */
export function createSkyBackdropTexture(theme = 'light') {
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const isLight = theme !== 'dark';
  const horizon = height * 0.57;

  if (isLight) {
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#4fb9ec');
    sky.addColorStop(0.5, '#93d9f8');
    sky.addColorStop(0.86, '#c9efff');
    sky.addColorStop(1, '#ecfbff');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, horizon);

    // Warm sun with a soft halo
    const sunX = width * 0.77;
    const sunY = height * 0.2;
    const halo = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 230);
    halo.addColorStop(0, 'rgba(255, 248, 200, 1)');
    halo.addColorStop(0.26, 'rgba(255, 226, 128, 0.85)');
    halo.addColorStop(1, 'rgba(255, 226, 128, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(sunX - 240, sunY - 240, 480, 480);
    ctx.fillStyle = '#fff6c2';
    ctx.beginPath();
    ctx.arc(sunX, sunY, 62, 0, Math.PI * 2);
    ctx.fill();

    const cloud = (x, y, scale, alpha) => {
      for (const offset of [-width, 0, width]) {
        ctx.save();
        ctx.translate(x + offset, y);
        ctx.scale(scale, scale);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(0, 0, 112, 36, 0, 0, Math.PI * 2);
        ctx.ellipse(-54, -16, 46, 40, 0, 0, Math.PI * 2);
        ctx.ellipse(22, -32, 58, 48, 0, 0, Math.PI * 2);
        ctx.ellipse(80, -6, 40, 32, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };
    cloud(width * 0.1, height * 0.33, 1.05, 0.92);
    cloud(width * 0.38, height * 0.2, 0.78, 0.8);
    cloud(width * 0.58, height * 0.38, 1.18, 0.88);
    cloud(width * 0.9, height * 0.27, 0.7, 0.74);

    const ground = ctx.createLinearGradient(0, horizon, 0, height);
    ground.addColorStop(0, '#b9e98e');
    ground.addColorStop(0.32, '#98d76d');
    ground.addColorStop(1, '#74bb4f');
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizon, width, height - horizon);

    const hill = (baseY, amplitude, color, phase) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let x = 0; x <= width; x += 8) {
        const wave =
          Math.sin((x / width) * Math.PI * 4 + phase) * amplitude +
          Math.sin((x / width) * Math.PI * 8 + phase * 2) * amplitude * 0.32;
        ctx.lineTo(x, baseY - wave);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fill();
    };
    hill(horizon + 18, 52, '#b4ea8a', 0.6);
    hill(horizon + 108, 74, '#8fd264', 1.9);
    hill(horizon + 224, 58, '#76c14f', 3.2);

    // Friendly little trees along the meadow
    const tree = (x, baseY, scale, leafColor) => {
      ctx.fillStyle = '#90643c';
      ctx.fillRect(x - 4 * scale, baseY - 30 * scale, 8 * scale, 34 * scale);
      ctx.fillStyle = leafColor;
      ctx.beginPath();
      ctx.arc(x, baseY - 44 * scale, 24 * scale, 0, Math.PI * 2);
      ctx.arc(x - 19 * scale, baseY - 32 * scale, 16 * scale, 0, Math.PI * 2);
      ctx.arc(x + 19 * scale, baseY - 32 * scale, 16 * scale, 0, Math.PI * 2);
      ctx.fill();
    };
    tree(width * 0.06, horizon + 96, 1.15, '#4f9e3a');
    tree(width * 0.16, horizon + 70, 0.85, '#63b34a');
    tree(width * 0.84, horizon + 88, 1.0, '#4f9e3a');
    tree(width * 0.94, horizon + 64, 0.8, '#6abe52');
    tree(width * 0.34, horizon + 64, 0.7, '#63b34a');
    tree(width * 0.7, horizon + 60, 0.65, '#6abe52');

    // Soft grass blades
    ctx.globalAlpha = 0.22;
    ctx.strokeStyle = '#4f9e3a';
    ctx.lineWidth = 2;
    for (let i = 0; i < 520; i += 1) {
      const x = Math.random() * width;
      const y = horizon + 50 + Math.random() * (height - horizon - 56);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + 4, y - 9, x + 1, y - 18);
      ctx.stroke();
    }

    // Tiny friendly flowers
    ctx.globalAlpha = 0.9;
    const petals = ['#fff6c9', '#ffd1dc', '#ffffff', '#ffe08a'];
    for (let i = 0; i < 150; i += 1) {
      const x = Math.random() * width;
      const y = horizon + 26 + Math.random() * (height - horizon - 60);
      const flowerColor = petals[i % petals.length];
      ctx.fillStyle = flowerColor;
      for (let p = 0; p < 4; p += 1) {
        const angle = (p / 4) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(x + Math.cos(angle) * 3.4, y + Math.sin(angle) * 3.4, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffc93c';
      ctx.beginPath();
      ctx.arc(x, y, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else {
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#070f26');
    sky.addColorStop(0.55, '#10254b');
    sky.addColorStop(1, '#254a66');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, horizon);

    // Stars
    for (let i = 0; i < 320; i += 1) {
      const x = Math.random() * width;
      const y = Math.random() * horizon * 0.92;
      const radius = Math.random() * 1.8 + 0.4;
      ctx.globalAlpha = 0.35 + Math.random() * 0.65;
      ctx.fillStyle = i % 9 === 0 ? '#ffe9a8' : '#ffffff';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Friendly full moon
    const moonX = width * 0.76;
    const moonY = height * 0.19;
    const halo = ctx.createRadialGradient(moonX, moonY, 10, moonX, moonY, 190);
    halo.addColorStop(0, 'rgba(255, 244, 198, 0.95)');
    halo.addColorStop(0.3, 'rgba(255, 236, 170, 0.4)');
    halo.addColorStop(1, 'rgba(255, 236, 170, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(moonX - 200, moonY - 200, 400, 400);
    ctx.fillStyle = '#fff3bf';
    ctx.beginPath();
    ctx.arc(moonX, moonY, 54, 0, Math.PI * 2);
    ctx.fill();

    const cloud = (x, y, scale, alpha) => {
      for (const offset of [-width, 0, width]) {
        ctx.save();
        ctx.translate(x + offset, y);
        ctx.scale(scale, scale);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#7fa7d6';
        ctx.beginPath();
        ctx.ellipse(0, 0, 112, 34, 0, 0, Math.PI * 2);
        ctx.ellipse(-48, -16, 42, 34, 0, 0, Math.PI * 2);
        ctx.ellipse(26, -28, 52, 42, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };
    cloud(width * 0.16, height * 0.4, 1.05, 0.28);
    cloud(width * 0.62, height * 0.33, 0.9, 0.22);

    const ground = ctx.createLinearGradient(0, horizon, 0, height);
    ground.addColorStop(0, '#1e4a37');
    ground.addColorStop(0.5, '#173a2c');
    ground.addColorStop(1, '#0e251d');
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizon, width, height - horizon);

    const hill = (baseY, amplitude, color, phase) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let x = 0; x <= width; x += 8) {
        const wave =
          Math.sin((x / width) * Math.PI * 4 + phase) * amplitude +
          Math.sin((x / width) * Math.PI * 8 + phase * 2) * amplitude * 0.32;
        ctx.lineTo(x, baseY - wave);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fill();
    };
    hill(horizon + 12, 34, '#245540', 0.6);
    hill(horizon + 84, 52, '#1d4836', 1.9);
    hill(horizon + 178, 44, '#173b2d', 3.2);

    // Fireflies among the grass
    for (let i = 0; i < 70; i += 1) {
      const x = Math.random() * width;
      const y = horizon + 40 + Math.random() * (height - horizon - 70);
      ctx.globalAlpha = 0.4 + Math.random() * 0.5;
      ctx.fillStyle = i % 3 === 0 ? '#ffd166' : '#9ff0c8';
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
