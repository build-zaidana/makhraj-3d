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
 * 512x512 anatomical sagittal/coronal cross-section texture for the solid sliced tongue cap:
 * radiating genioglossus fan muscle fibers, fine pale fascial septa, and intrinsic striations.
 */
export function createTongueMuscleCapTexture() {
  const size = 512;
  const { canvas: diffCanvas, ctx } = createCanvas(size);
  const { canvas: heightCanvas, ctx: hCtx } = createCanvas(size);

  // Rich striated intrinsic tongue muscle base
  const bg = ctx.createRadialGradient(size * 0.68, size * 0.78, 18, size * 0.48, size * 0.46, size * 0.72);
  bg.addColorStop(0.0, '#c86a7a'); // tendinous genioglossus origin near genial tubercle
  bg.addColorStop(0.28, '#a94154');
  bg.addColorStop(0.72, '#9a3648');
  bg.addColorStop(1.0, '#852b3c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  // Fanning genioglossus muscle bundles radiating from anterior-inferior origin
  const ox = size * 0.70;
  const oy = size * 0.84;
  for (let i = 0; i < 64; i++) {
    const t = i / 63;
    const angle = Math.PI * (0.96 + t * 0.62); // fan upward and posteriorly
    const len = size * (0.85 + 0.25 * Math.sin(t * Math.PI));
    const ex = ox + Math.cos(angle) * len;
    const ey = oy + Math.sin(angle) * len;
    const isSeptum = i % 5 === 0;

    ctx.strokeStyle = isSeptum
      ? 'rgba(232, 166, 178, 0.26)'
      : i % 2 === 0
        ? 'rgba(122, 32, 48, 0.34)'
        : 'rgba(186, 86, 102, 0.24)';
    ctx.lineWidth = isSeptum ? 2.6 : 4.2;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.quadraticCurveTo(
      (ox + ex) * 0.5 + Math.sin(t * 4) * 18,
      (oy + ey) * 0.5 - 24,
      ex,
      ey
    );
    ctx.stroke();

    hCtx.strokeStyle = isSeptum ? 'rgba(60,60,60,0.55)' : 'rgba(210,210,210,0.40)';
    hCtx.lineWidth = isSeptum ? 2.4 : 4.0;
    hCtx.beginPath();
    hCtx.moveTo(ox, oy);
    hCtx.quadraticCurveTo(
      (ox + ex) * 0.5 + Math.sin(t * 4) * 18,
      (oy + ey) * 0.5 - 24,
      ex,
      ey
    );
    hCtx.stroke();
  }

  // Subtle intersecting transverse / vertical intrinsic muscle grain
  let seed = 8821;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < 600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.2 + rand() * 2.8;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(224, 152, 166, 0.11)' : 'rgba(98, 22, 36, 0.12)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const normalMap = heightCanvasToNormalTexture(heightCanvas, 1.8);
  return { map, normalMap };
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
