import * as THREE from 'three';
import {
  applySubsurfaceScattering,
  applySolidCutInterior,
  createTongueTextures,
  createTongueMuscleCapTexture,
} from './TextureGenerator.js';

/**
 * TongueMesh — True Volumetric Floor-to-Dorsum Anatomical Human Tongue (VocalTractLab / Netter Style)
 *
 * Unlike parametric "floating tube" tongues, this mesh is bounded by TWO anatomical sagittal surfaces:
 *   1. Upper/Posterior Dorsal Contour (vallecula -> vertical pharyngeal root -> full rounded dome -> plump tip)
 *   2. Lower Ventral/Floor Contour (hyoid -> mylohyoid/geniohyoid floor -> inner chin -> sublingual recess -> tip)
 *
 * Key Realism Features:
 *  - Fills the oral cavity solidly down to the floor of mouth (zero floating gap, zero detached rear bulb)
 *  - Flush midline sagittal slicing (`X = 0`) matching the rest of the cutaway head, revealing a
 *    coordinate-calibrated 1024x1024 Genioglossus Fan + Geniohyoid striated muscle cross-section cap
 *  - Automatic bilateral Coronal cross-section texture (Lingual Septum + transverse/vertical muscle) in Depan mode
 *  - 1024x1024 velvety matte-moist papillary dorsum PBR surface visible inside the 3D left dental arch
 *  - Hydrostatic volume conservation + real-time soft-tissue Palate Vault Contact Squish
 */

const SEGMENTS_U = 48;
const SEGMENTS_V = 58;

// Analytical hard/soft palate ceiling matching VocalTract._palateOralCurve 1:1
const PALATE_Z = [-0.295, -0.17, 0.0, 0.24, 0.46, 0.615];
const PALATE_Y = [0.215, 0.265, 0.295, 0.295, 0.245, 0.165];

function evalPalateCeilingY(x, z) {
  if (z <= PALATE_Z[0] || z >= PALATE_Z[PALATE_Z.length - 1] + 0.03) return 1.0;

  let centerY = PALATE_Y[PALATE_Y.length - 1];
  if (z <= PALATE_Z[0]) {
    centerY = PALATE_Y[0];
  } else if (z < PALATE_Z[PALATE_Z.length - 1]) {
    for (let i = 0; i < PALATE_Z.length - 1; i++) {
      if (z >= PALATE_Z[i] && z <= PALATE_Z[i + 1]) {
        const t = (z - PALATE_Z[i]) / (PALATE_Z[i + 1] - PALATE_Z[i]);
        const s = t * t * (3.0 - 2.0 * t);
        centerY = PALATE_Y[i] + (PALATE_Y[i + 1] - PALATE_Y[i]) * s;
        break;
      }
    }
  }

  const normX = Math.min(1.0, Math.abs(x) / 0.34);
  const archDrop = normX * normX * 0.095;
  return centerY - archDrop;
}

export class TongueMesh {
  constructor(parentGroup) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);

    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 10.0);

    const { map, normalMap, roughnessMap } = createTongueTextures();
    this._capTextures = createTongueMuscleCapTexture();

    this.geometry = this._createLoftGeometry();
    this.material = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          map,
          normalMap,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughnessMap,
          color: new THREE.Color('#ffffff'),
          roughness: 1.0, // Driven by anatomically zoned roughnessMap (velvety matte dorsum vs wet ventral)
          metalness: 0.0,
          clearcoat: 0.28,
          clearcoatRoughness: 0.58,
          clearcoatRoughnessMap: roughnessMap,
          sheen: 0.26,
          sheenRoughness: 0.70,
          sheenColor: new THREE.Color('#f7cfd8'),
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#b8223c', intensity: 0.42, power: 2.2, wrap: 0.48 }
      ),
      { tint: '#963448', mixFactor: 0.52, darken: 0.74 }
    );

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);

    // WebGL2 Stencil-Buffer Solid Cross-Section Cap (renderOrder 9->10, flush with anatomical cutaway!)
    this._setupStencilCap();

    // Dual sagittal anatomical boundary curves (Dorsal arch + Ventral floor-to-tip contour)
    this._dorsalPts = Array.from({ length: 7 }, () => new THREE.Vector3());
    this._ventralPts = Array.from({ length: 6 }, () => new THREE.Vector3());
    this._dorsalCurve = new THREE.CatmullRomCurve3(this._dorsalPts, false, 'centripetal', 0.5);
    this._ventralCurve = new THREE.CatmullRomCurve3(this._ventralPts, false, 'centripetal', 0.5);

    this._dPt = new THREE.Vector3();
    this._bPt = new THREE.Vector3();
    this._mid = new THREE.Vector3();
    this._halfH = new THREE.Vector3();
    this._lastSig = null;

    this.updatePose(
      {
        tipY: 0,
        tipZ: 0,
        bladeY: 0,
        midY: 0,
        backY: 0,
        backZ: 0,
        sideLift: 0,
        curl: 0,
        groove: 0,
        jawOpen: 0.22,
        throatPinch: 0,
        throatZone: -1,
      },
      0,
      0
    );
  }

  _setupStencilCap() {
    this.stencilGroup = new THREE.Group();

    const baseStencilMat = {
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      clippingPlanes: [this.clipPlane],
    };

    const backMat = new THREE.MeshBasicMaterial({
      ...baseStencilMat,
      side: THREE.BackSide,
      stencilFail: THREE.IncrementWrapStencilOp,
      stencilZFail: THREE.IncrementWrapStencilOp,
      stencilZPass: THREE.IncrementWrapStencilOp,
    });
    const frontMat = new THREE.MeshBasicMaterial({
      ...baseStencilMat,
      side: THREE.FrontSide,
      stencilFail: THREE.DecrementWrapStencilOp,
      stencilZFail: THREE.DecrementWrapStencilOp,
      stencilZPass: THREE.DecrementWrapStencilOp,
    });

    const backMesh = new THREE.Mesh(this.geometry, backMat);
    const frontMesh = new THREE.Mesh(this.geometry, frontMat);
    backMesh.renderOrder = 9;
    frontMesh.renderOrder = 9;
    this.stencilGroup.add(backMesh, frontMesh);
    this.stencilGroup.visible = false;
    this.group.add(this.stencilGroup);

    this.capMat = new THREE.MeshStandardMaterial({
      map: this._capTextures.sagittal.map,
      normalMap: this._capTextures.sagittal.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      color: '#ffffff',
      roughness: 0.48,
      metalness: 0.0,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp,
      stencilZFail: THREE.ReplaceStencilOp,
      stencilZPass: THREE.ReplaceStencilOp,
      side: THREE.DoubleSide,
    });
    // 1.4x1.4 plane calibrated 1:1 to TextureGenerator.createTongueMuscleCapTexture() chin/hyoid UVs
    this.capPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), this.capMat);
    this.capPlane.renderOrder = 10;
    this.capPlane.visible = false;
    this.group.add(this.capPlane);
  }

  /**
   * Synchronizes multi-axis slicing on the tongue flush with the rest of the anatomical cutaway head:
   * - Samping (Sagittal): slices cleanly at the midline, displaying the radiating Genioglossus Fan
   *   & Geniohyoid striated muscle cross-section on the cut face + 3D velvety half-tongue inside the arch!
   * - Depan (Coronal): slices coronally with the symmetric bilateral Lingual Septum muscle cross-section!
   */
  setCutPlane(enabled, normal, constant, axis = 'sagittal', headOffsetY = 0.16) {
    if (!enabled) {
      this.clipPlane.set(normal, 10.0);
      this.stencilGroup.visible = false;
      this.capPlane.visible = false;
      return;
    }

    this.clipPlane.set(normal, constant);
    this.stencilGroup.visible = true;
    this.capPlane.visible = true;

    // Select anatomically matching cross-section texture (Sagittal Genioglossus Fan vs Coronal Lingual Septum)
    const texSet = axis === 'coronal' ? this._capTextures.coronal : this._capTextures.sagittal;
    if (this.capMat.map !== texSet.map) {
      this.capMat.map = texSet.map;
      this.capMat.normalMap = texSet.normalMap;
      this.capMat.needsUpdate = true;
    }

    // Keep chin/genioglossus fan aligned forward even when the user flips Sagittal left/right
    if (axis === 'sagittal') {
      const flipped = normal.x > 0;
      texSet.map.repeat.x = flipped ? -1 : 1;
      texSet.map.offset.x = flipped ? 1 : 0;
      texSet.normalMap.repeat.x = flipped ? -1 : 1;
      texSet.normalMap.offset.x = flipped ? 1 : 0;
    }

    // Orient & position capPlane cleanly on the world clipping plane (converted to headGroup local coords)
    const capNormal = normal.clone().negate().normalize();
    this.capPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), capNormal);

    // Exact calibrated reference center matching TextureGenerator.createTongueMuscleCapTexture()
    const refWorld = new THREE.Vector3(0, headOffsetY - 0.04, 0.18);
    const coplanarWorld = new THREE.Vector3();
    this.clipPlane.projectPoint(refWorld, coplanarWorld);
    // Offset 0.0005 inward (closer to camera than mucosa 0.0012 so tongue cap renders cleanly on top with zero z-fighting!)
    coplanarWorld.addScaledVector(normal, 0.0005);
    this.capPlane.position.set(coplanarWorld.x, coplanarWorld.y - headOffsetY, coplanarWorld.z);
  }

  setVisible(flag) {
    this.group.visible = flag;
  }

  _createLoftGeometry() {
    const vertCount = (SEGMENTS_V + 1) * (SEGMENTS_U + 1);
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices = [];

    for (let iv = 0; iv <= SEGMENTS_V; iv++) {
      const v = iv / SEGMENTS_V;
      for (let iu = 0; iu <= SEGMENTS_U; iu++) {
        const u = iu / SEGMENTS_U;
        const idx = iv * (SEGMENTS_U + 1) + iu;
        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = v;
      }
    }

    // Outward-facing CCW winding everywhere: (d - a) x (b - a) points strictly OUTWARD!
    for (let iv = 0; iv < SEGMENTS_V; iv++) {
      for (let iu = 0; iu < SEGMENTS_U; iu++) {
        const a = iv * (SEGMENTS_U + 1) + iu;
        const b = (iv + 1) * (SEGMENTS_U + 1) + iu;
        const c = (iv + 1) * (SEGMENTS_U + 1) + (iu + 1);
        const d = iv * (SEGMENTS_U + 1) + (iu + 1);
        indices.push(a, d, b);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  updatePose(pose, time = 0, audioLevel = 0) {
    // Cheap transform-level micro-breathing (zero vertex rebuild cost when idle!)
    this.group.position.y = Math.sin(time * 1.8) * 0.0018;

    const trill =
      pose.curl > 0.5 ? Math.sin(time * 28.0) * 0.012 * (0.35 + audioLevel * 1.2) : 0;

    // Dirty-check: skip vertex loft + computeVertexNormals() whenever pose is unchanged!
    const q = (v) => Math.round((v || 0) * 1500);
    const sig = `${q(pose.tipY)}|${q(pose.tipZ)}|${q(pose.bladeY)}|${q(pose.midY)}|${q(pose.backY)}|${q(pose.backZ)}|${q(pose.sideLift)}|${q(pose.curl)}|${q(pose.groove)}|${q(pose.jawOpen)}|${q(pose.throatPinch)}|${pose.throatZone}|${q(trill)}|${q(audioLevel)}`;
    if (sig === this._lastSig) return false;
    this._lastSig = sig;

    const jawDrop = (pose.jawOpen - 0.22) * 0.13;
    const backZ = pose.backZ || 0;
    const tipZ = pose.tipZ || 0;
    const throatRetract = pose.throatZone === 1 ? (pose.throatPinch || 0) : 0;

    // Muscular Hydrostat volume conservation
    const stretch = THREE.MathUtils.clamp(
      tipZ * 0.65 - backZ * 0.50 + throatRetract * 0.35,
      -0.42,
      0.52
    );
    const hydroWidth = 1.0 - stretch * 0.09;
    const backBulge = Math.max(0.0, -backZ * 0.50 + throatRetract * 0.60);

    // ---- 1. DORSAL + POSTERIOR PHARYNGEAL ARCH CONTOUR (7 MRI-calibrated stations) ----
    // Sleek, authentic real-human tongue proportions:
    // Smooth rounded curve from vallecula -> agile arched oral body -> supple thin blade & rounded tip!
    const d0Y = -0.275;
    const d0Z = -0.115 - throatRetract * 0.055;
    this._dorsalPts[0].set(0, d0Y, d0Z);
    this._dorsalPts[1].set(
      0,
      -0.125 + pose.backY * 0.34,
      -0.145 + backZ * 0.62 - throatRetract * 0.070 - backBulge * 0.012
    );
    const d2Y = 0.048 + pose.backY * 0.86 + backBulge * 0.014;
    this._dorsalPts[2].set(
      0,
      d2Y,
      -0.062 + backZ * 0.78 - throatRetract * 0.032
    );
    const d3Y = 0.078 + pose.midY * 0.78 + Math.max(0, pose.backY) * 0.12 - jawDrop * 0.24;
    this._dorsalPts[3].set(
      0,
      d3Y,
      0.142 + backZ * 0.20
    );
    const d4Y = 0.048 + pose.bladeY * 0.78 - jawDrop * 0.28 + trill * 0.45;
    const d4Z = 0.355 + tipZ * 0.32;
    this._dorsalPts[4].set(0, d4Y, d4Z);

    const d5Y = 0.014 + pose.tipY * 0.80 + pose.bladeY * 0.16 + pose.curl * 0.032 - jawDrop * 0.24 + trill * 0.8;
    const d5Z = 0.515 + tipZ * 0.70 - pose.curl * 0.020;
    this._dorsalPts[5].set(0, d5Y, d5Z);

    const tipTopY = -0.008 + pose.tipY * 0.88 + pose.curl * 0.048 - jawDrop * 0.20 + trill;
    const tipTopZ = 0.586 + tipZ * 0.80 - pose.curl * 0.032;
    this._dorsalPts[6].set(0, tipTopY, tipTopZ);

    // ---- 2. VENTRAL UNDERSIDE CONTOUR (6 MRI-calibrated stations — SLEEK HUMAN THICKNESS!) ----
    // The underside rises smoothly together with the tongue body on Isti'la / Qaf / Zha so the tongue
    // maintains authentic ~1.6-2.0 cm human muscular thickness (never balloons into a giant thick slab!)
    // and forms a clean, rounded posterior root with ZERO sharp 90-degree corner at the epiglottis!
    this._ventralPts[0].set(0, d0Y, d0Z);
    const b1Y = Math.min(d2Y - 0.145, -0.228 + Math.max(0, pose.backY) * 0.36 - jawDrop * 0.18);
    this._ventralPts[1].set(0, b1Y, -0.015 + backZ * 0.24);

    const b2Y = Math.min(
      d3Y - 0.140,
      -0.182 + Math.max(0, pose.midY) * 0.38 + Math.max(0, pose.backY) * 0.22 - jawDrop * 0.30
    );
    this._ventralPts[2].set(0, b2Y, 0.175 + backZ * 0.12);

    // Anterior sublingual floor attachment tucked cleanly behind lower gum
    const b3Y = Math.min(
      d4Y - 0.092,
      -0.150 - jawDrop * 0.28 + Math.max(0, pose.tipY) * 0.20 + Math.max(0, pose.bladeY) * 0.22
    );
    this._ventralPts[3].set(0, b3Y, 0.328 + tipZ * 0.22);

    // Supple, slim free anterior blade (~5-7mm thick fleshy tongue ribbon!)
    const bladeUnderY = Math.max(-0.165 - jawDrop * 0.28, d5Y - 0.056);
    this._ventralPts[4].set(0, bladeUnderY, 0.484 + tipZ * 0.58);

    // Soft rounded fleshy underside of apex just behind the semicircular tip
    this._ventralPts[5].set(0, tipTopY - 0.036, tipTopZ - 0.018);

    const posAttr = this.geometry.attributes.position;
    const arr = posAttr.array;

    // Smooth semicircular rounding at BOTH posterior root (v < 0.07) and anterior tip (v > 0.915)
    const ROOT_ROUND_END = 0.065;
    const TIP_ROUND_START = 0.915;

    for (let iv = 0; iv <= SEGMENTS_V; iv++) {
      const v = iv / SEGMENTS_V;

      let vSample = v;
      let endRoundCos = 1.0;
      let tipAdvance = 0.0;
      if (v < ROOT_ROUND_END) {
        const rr = v / ROOT_ROUND_END; // 0..1 across rounded posterior root base
        vSample = ROOT_ROUND_END * (0.25 + 0.75 * Math.sin(rr * Math.PI * 0.5));
        endRoundCos = iv === 0 ? 0.0 : Math.sin(rr * Math.PI * 0.5);
      } else if (v > TIP_ROUND_START) {
        const tr = (v - TIP_ROUND_START) / (1.0 - TIP_ROUND_START); // 0..1 across rounded apex cap
        vSample = TIP_ROUND_START + (1.0 - TIP_ROUND_START) * Math.sin(tr * Math.PI * 0.5) * 0.75;
        endRoundCos = iv === SEGMENTS_V ? 0.0 : Math.cos(tr * Math.PI * 0.5);
        tipAdvance = Math.sin(tr * Math.PI * 0.5) * 0.018;
      }

      this._dorsalCurve.getPoint(vSample, this._dPt);
      this._ventralCurve.getPoint(vSample, this._bPt);

      // Center & half-span vector between dorsal arch and ventral underside
      this._mid.addVectors(this._dPt, this._bPt).multiplyScalar(0.5);
      this._halfH.subVectors(this._dPt, this._bPt).multiplyScalar(0.5);

      // Apply smooth semicircular rounding at root & apex
      this._mid.z += tipAdvance;
      this._halfH.multiplyScalar(endRoundCos);

      // Ensure watertight pole closure at vallecula (iv = 0) and tip (iv = SEGMENTS_V)
      const rootCap = iv === 0 ? 0.0 : Math.pow(Math.min(1.0, v * 5.2), 0.45);
      const tipWidthCap =
        iv === SEGMENTS_V
          ? 0.0
          : Math.pow(Math.max(0.0, 1.0 - Math.pow(v, 6.8)), 0.42);

      // Lateral spread (Hafatul Lisan reaches inner upper molars on Dhad!)
      const sideEnvelope = Math.sin(THREE.MathUtils.clamp((v - 0.14) / 0.76, 0, 1) * Math.PI);
      const rootBulgeEnv = Math.sin(THREE.MathUtils.clamp(v / 0.52, 0, 1) * Math.PI);

      // Broad natural horseshoe width filling inner dental arch snugly
      const archWidthCurve = 1.0 - 0.28 * Math.pow(v, 2.0) + 0.07 * Math.sin(v * Math.PI);
      const halfWidth =
        (0.242 * rootCap * archWidthCurve * hydroWidth +
          pose.sideLift * 0.128 * sideEnvelope +
          backBulge * 0.020 * rootBulgeEnv) *
        tipWidthCap;

      // Free anterior blade zone (v > 0.68)
      const freeBlade = THREE.MathUtils.smoothstep(v, 0.66, 0.94);

      for (let iu = 0; iu <= SEGMENTS_U; iu++) {
        const u = iu / SEGMENTS_U;
        // UV-aligned angle: u=0.0/1.0 -> -PI/2 (ventral floor midline), u=0.5 -> +PI/2 (EXACT top dorsal midline!)
        const theta = u * Math.PI * 2.0 - Math.PI * 0.5;
        const cosT = Math.cos(theta); // +1 right (+X), -1 left (-X)
        const sinT = Math.sin(theta); // +1 dorsal top, -1 ventral floor
        const absCos = Math.abs(cosT);

        // Lateral width tapers slightly inward at the deep ventral floor so muscle nests cleanly inside mandible!
        const ventralMandibleTuck = sinT < 0 ? 1.0 - 0.30 * Math.pow(-sinT, 1.35) * (1.0 - 0.4 * freeBlade) : 1.0;
        const dorsalBroaden = sinT > 0 ? 1.0 + 0.08 * sinT * Math.pow(absCos, 0.7) : 1.0;
        // Subtle organic dental margin scalloping along lateral body
        const marginScallop =
          1.0 +
          0.012 *
            Math.sin(v * 24.0) *
            Math.pow(absCos, 4.0) *
            sideEnvelope *
            (1.0 - Math.abs(sinT));

        let localX =
          Math.sign(cosT) *
          Math.pow(absCos, 0.88) *
          halfWidth *
          ventralMandibleTuck *
          dorsalBroaden *
          marginScallop;

        // Smooth superellipse dorsal profile (broad gently-arched table, NOT a narrow semicircle)
        let hFactor = sinT;
        if (sinT > 0) {
          hFactor = Math.pow(sinT, 0.84);
        } else if (sinT < 0) {
          hFactor = -Math.pow(-sinT, 0.92);
        }

        let wx = this._mid.x + localX;
        let wy = this._mid.y + this._halfH.y * hFactor;
        let wz = this._mid.z + this._halfH.z * hFactor;

        // Median dorsal sulcus (u = 0.50) + deep sibilant U-groove on Sin / Shad / Zay
        if (sinT > 0.12 && v > 0.24 && v < 0.95) {
          const sulcusEnv =
            THREE.MathUtils.smoothstep(v, 0.24, 0.38) *
            (1.0 - THREE.MathUtils.smoothstep(v, 0.86, 0.95));
          const centerFactor = Math.exp(-Math.pow(cosT * 3.0, 2.0));
          const grooveDepth = (0.020 * sulcusEnv + pose.groove * 0.064 * sideEnvelope) * sinT;
          wy -= centerFactor * grooveDepth;
        }

        // Lateral margin elevation flush to inner upper molar cusps (Hafatul Lisan on Dhad / Lam!)
        if (pose.sideLift > 0.01 && sinT > -0.1) {
          const edgeFactor = Math.pow(absCos, 1.9);
          wy += edgeFactor * pose.sideLift * 0.072 * sideEnvelope;
        }

        // Subtle apex curl for Ra'
        if (pose.curl > 0.01 && v > 0.78) {
          const tipFactor = (v - 0.78) / 0.22;
          wy += tipFactor * tipFactor * pose.curl * 0.032;
        }

        // Soft-tissue Palate Vault Contact Squish:
        // Conforms dorsal mucosa smoothly flush against hard/soft palate without poking through roof!
        if (sinT > 0.05 && wz > -0.26 && wz < 0.62) {
          const ceilingY = evalPalateCeilingY(wx, wz) - 0.003;
          const cushion = 0.018;
          if (wy > ceilingY - cushion) {
            const pen = wy - (ceilingY - cushion);
            const compressed = (cushion * pen) / (cushion + pen);
            const newY = ceilingY - cushion + compressed;
            const squishDelta = wy - newY;
            wy = newY;
            if (squishDelta > 0.0005) {
              wx += Math.sign(wx) * squishDelta * 0.26 * Math.pow(absCos, 0.6);
            }
          }
        }

        const idx = (iv * (SEGMENTS_U + 1) + iu) * 3;
        arr[idx] = wx;
        arr[idx + 1] = wy;
        arr[idx + 2] = wz;
      }
    }

    posAttr.needsUpdate = true;
    this.geometry.computeVertexNormals();
    return true;
  }
}
