import * as THREE from 'three';
import {
  applySubsurfaceScattering,
  applySolidCutInterior,
  createTongueTextures,
  createTongueMuscleCapTexture,
} from './TextureGenerator.js';

/**
 * TongueMesh — Lifelike 1:1 MRI-Proportioned Anatomical Human Tongue
 *
 * Key Anatomical & Realism Features:
 *  - High-resolution lofted D-profile geometry (44x54) with flat-arched dorsal table,
 *    thin supple spatulate apex, median dorsal sulcus, and pharyngeal root curving to vallecula
 *  - Exact UV alignment (u=0.50 = top dorsal midline, v=1 = tip, v=0 = pharyngeal root)
 *    paired with 1024x1024 zoned PBR maps (velvety filiform/fungiform/circumvallate papillae
 *    dorsally vs slick vascular mucosa & ranine veins ventrally)
 *  - Integrated watertight Genioglossus Muscular Base + Lingual Frenulum web anchoring the
 *    underside of the tongue seamlessly into the floor of mouth & mandibular symphysis
 *  - Muscular Hydrostat volume conservation (protrusion thins; retraction domes posteriorly)
 *  - Soft-tissue Palate Vault Contact Squish (flattens flush against hard/soft palate without clipping)
 *  - WebGL2 Stencil-Buffer Solid Cross-Section Cap (renderOrder 9->10) textured with radiating
 *    genioglossus intrinsic muscle fibers
 */

const SEGMENTS_U = 44;
const SEGMENTS_V = 54;

const ROOT_SEG_U = 20;
const ROOT_SEG_V = 18;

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
        // Smooth hermite blend between anatomical control stations
        const s = t * t * (3.0 - 2.0 * t);
        centerY = PALATE_Y[i] + (PALATE_Y[i + 1] - PALATE_Y[i]) * s;
        break;
      }
    }
  }

  // Lateral palatal arch curves gently downward toward molar cusps
  const normX = Math.min(1.0, Math.abs(x) / 0.34);
  const archDrop = normX * normX * 0.095;
  return centerY - archDrop;
}

export class TongueMesh {
  constructor(parentGroup) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);

    // Independent clipping plane so default Samping view keeps the sculpted 3D tongue intact,
    // while Coronal (Depan) or deep Sagittal slicing cleanly cross-sections the tongue!
    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 10.0);

    const { map, normalMap, roughnessMap } = createTongueTextures();
    const muscleCapTex = createTongueMuscleCapTexture();

    this.geometry = this._createLoftGeometry();
    this.material = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          map,
          normalMap,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughnessMap,
          color: new THREE.Color('#ffffff'),
          roughness: 1.0, // Driven directly by anatomically zoned roughnessMap (matte papillary dorsum vs wet ventral)
          metalness: 0.0,
          clearcoat: 0.30, // Subtle natural saliva film, NOT plastic varnish
          clearcoatRoughness: 0.56,
          clearcoatRoughnessMap: roughnessMap,
          sheen: 0.28,
          sheenRoughness: 0.68,
          sheenColor: new THREE.Color('#f7cfd8'),
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#b8223c', intensity: 0.44, power: 2.2, wrap: 0.50 }
      ),
      { tint: '#963448', mixFactor: 0.52, darken: 0.74 }
    );

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);

    // Integrated Genioglossus Ventral Root & Lingual Frenulum anchoring tongue to floor of mouth
    this.rootGeometry = this._createRootFrenulumGeometry();
    this.rootMaterial = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#b65267'),
          roughness: 0.40,
          metalness: 0.0,
          clearcoat: 0.34,
          clearcoatRoughness: 0.38,
          sheen: 0.16,
          sheenRoughness: 0.60,
          sheenColor: new THREE.Color('#f0bac6'),
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#a81e36', intensity: 0.38, power: 2.3, wrap: 0.46 }
      ),
      { tint: '#963448', mixFactor: 0.52, darken: 0.74 }
    );

    this.rootMesh = new THREE.Mesh(this.rootGeometry, this.rootMaterial);
    this.rootMesh.castShadow = true;
    this.rootMesh.receiveShadow = true;
    this.group.add(this.rootMesh);

    // WebGL2 Stencil-Buffer Solid Cross-Section Cap (runs at renderOrder 9->10)
    this._setupStencilCap(muscleCapTex);

    this._ctrlPts = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ];
    this._curve = new THREE.CatmullRomCurve3(this._ctrlPts, false, 'centripetal', 0.5);
    this._pt = new THREE.Vector3();
    this._tan = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._right = new THREE.Vector3(1, 0, 0);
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

  _setupStencilCap(muscleCapTex) {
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

    // Both main tongue body & genioglossus frenulum root contribute to one seamless muscle solid!
    const backMesh = new THREE.Mesh(this.geometry, backMat);
    const frontMesh = new THREE.Mesh(this.geometry, frontMat);
    const rootBackMesh = new THREE.Mesh(this.rootGeometry, backMat);
    const rootFrontMesh = new THREE.Mesh(this.rootGeometry, frontMat);
    backMesh.renderOrder = 9;
    frontMesh.renderOrder = 9;
    rootBackMesh.renderOrder = 9;
    rootFrontMesh.renderOrder = 9;
    this.stencilGroup.add(backMesh, frontMesh, rootBackMesh, rootFrontMesh);
    this.stencilGroup.visible = false;
    this.group.add(this.stencilGroup);

    const capMat = new THREE.MeshStandardMaterial({
      map: muscleCapTex.map,
      normalMap: muscleCapTex.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      color: '#ffffff',
      roughness: 0.56,
      metalness: 0.0,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp,
      stencilZFail: THREE.ReplaceStencilOp,
      stencilZPass: THREE.ReplaceStencilOp,
      side: THREE.DoubleSide,
    });
    this.capPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), capMat);
    this.capPlane.renderOrder = 10;
    this.capPlane.visible = false;
    this.group.add(this.capPlane);
  }

  /**
   * Synchronizes multi-axis slicing on the tongue:
   * - In Coronal (Depan) mode, slices the tongue cleanly with a striated genioglossus muscle stencil cap.
   * - In Sagittal (Samping) mode, keeps the whole sculpted 3D tongue intact at standard midline cuts
   *   and cleanly cross-sections it with the muscle cap when sliced deeper past midline.
   */
  setCutPlane(enabled, normal, constant, axis = 'sagittal', headOffsetY = 0.16) {
    const sliceTongue = enabled && (axis !== 'sagittal' || constant < 0.02);

    if (!sliceTongue) {
      this.clipPlane.set(normal, 10.0);
      this.stencilGroup.visible = false;
      this.capPlane.visible = false;
      return;
    }

    this.clipPlane.set(normal, constant);
    this.stencilGroup.visible = true;
    this.capPlane.visible = true;

    // Orient & position capPlane cleanly on the world clipping plane (converted to headGroup local coords)
    const capNormal = normal.clone().negate().normalize();
    this.capPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), capNormal);

    // Closest point on world plane to the tongue center (0, headOffsetY - 0.04, 0.22)
    const refWorld = new THREE.Vector3(0, headOffsetY - 0.04, 0.22);
    const coplanarWorld = new THREE.Vector3();
    this.clipPlane.projectPoint(refWorld, coplanarWorld);
    // Offset slightly inward by 0.001 to avoid z-fighting, and subtract headGroup world Y offset
    coplanarWorld.addScaledVector(normal, 0.001);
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

    // Outward-facing CCW winding: (d - a) x (b - a) points strictly OUTWARD so tongue is 100% solid & opaque!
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

  /**
   * Builds a watertight vertical muscular loft (genioglossus base + anterior lingual frenulum web)
   * connecting the underside of the tongue seamlessly down into the concave floor of mouth.
   * Rows iv = 0..ROOT_SEG_V run from bottom floor-of-mouth pole (iv=0) up to tongue ventral core (iv=ROOT_SEG_V).
   */
  _createRootFrenulumGeometry() {
    const vertCount = (ROOT_SEG_V + 1) * (ROOT_SEG_U + 1);
    const positions = new Float32Array(vertCount * 3);
    const indices = [];

    for (let iv = 0; iv < ROOT_SEG_V; iv++) {
      for (let iu = 0; iu < ROOT_SEG_U; iu++) {
        const a = iv * (ROOT_SEG_U + 1) + iu;
        const b = (iv + 1) * (ROOT_SEG_U + 1) + iu;
        const c = (iv + 1) * (ROOT_SEG_U + 1) + (iu + 1);
        const d = iv * (ROOT_SEG_U + 1) + (iu + 1);
        // Outward-facing CCW winding for vertical column (iv goes bottom->top, iu goes around perimeter)
        indices.push(a, d, b);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  _updateRootFrenulum(jawDrop, backZ, tipZ, throatRetract) {
    const posAttr = this.rootGeometry.attributes.position;
    const arr = posAttr.array;

    // Sample 3 key anchor stations along the tongue underside (posterior root, mid body, sublingual frenulum)
    const pBack = new THREE.Vector3();
    const pMid = new THREE.Vector3();
    const pFront = new THREE.Vector3();
    this._curve.getPoint(0.22, pBack);
    this._curve.getPoint(0.46, pMid);
    this._curve.getPoint(0.68, pFront);

    // Bottom anchor embedded smoothly inside VocalTract's concave floor_of_mouth
    const floorYBase = -0.244 - jawDrop * 0.44;
    const botZMin = -0.045 + backZ * 0.14 - throatRetract * 0.02;
    const botZMax = 0.365 + tipZ * 0.07;

    // Top anchor tucked cleanly inside the tongue ventral belly
    const topZMin = pBack.z + 0.025;
    const topZMax = pFront.z + 0.005;

    for (let iv = 0; iv <= ROOT_SEG_V; iv++) {
      const h = iv / ROOT_SEG_V; // 0 = bottom floor pole, 1 = top tongue belly pole

      // Watertight cap closure at very bottom (iv=0) and very top (iv=ROOT_SEG_V)
      const capScale =
        iv === 0 || iv === ROOT_SEG_V
          ? 0.0
          : iv === 1 || iv === ROOT_SEG_V - 1
            ? 0.76
            : 1.0;

      // Soft organic concave hour-glass / crescent curve so the anterior lingual frenulum arches inward
      // naturally under the lifted blade instead of forming a straight polygonal fin!
      const concaveMid = Math.sin(h * Math.PI);
      const waist = (1.0 - 0.18 * concaveMid) * capScale;

      const zBack = THREE.MathUtils.lerp(botZMin, topZMin, h) + 0.015 * concaveMid;
      const zFront = THREE.MathUtils.lerp(botZMax, topZMax, h) - 0.052 * concaveMid;
      const zCenter = (zBack + zFront) * 0.5;
      const zHalf = Math.max(0.02, (zFront - zBack) * 0.5) * capScale;

      for (let iu = 0; iu <= ROOT_SEG_U; iu++) {
        // Angle around perimeter in XZ plane: theta=0 -> +Z (anterior frenulum), theta=PI -> -Z (posterior root)
        const theta = (iu / ROOT_SEG_U) * Math.PI * 2.0;
        const cosT = Math.cos(theta); // +1 front, -1 back
        const sinT = Math.sin(theta); // +1 right (+X), -1 left (-X)

        const z = zCenter + cosT * zHalf;
        // Normalized front-ness along the root [0 = back, 1 = front frenulum web]
        const frontFrac = THREE.MathUtils.clamp((cosT + 1.0) * 0.5, 0.0, 1.0);

        // Organic teardrop footprint: broad muscular genioglossus base posteriorly (~0.138 wide),
        // tapering smoothly into a delicate curved lingual frenulum web (~0.014 wide) anteriorly!
        const frenulumPinch = 1.0 - 0.90 * Math.pow(frontFrac, 1.45);
        const halfW = 0.138 * frenulumPinch * waist;
        const x = sinT * halfW;

        // Interpolate top Y along the tongue's actual articulated underside at this frontFrac
        const topY =
          frontFrac < 0.5
            ? THREE.MathUtils.lerp(pBack.y - 0.010, pMid.y - 0.012, frontFrac * 2.0)
            : THREE.MathUtils.lerp(pMid.y - 0.012, pFront.y - 0.008, (frontFrac - 0.5) * 2.0);

        // Floor slopes gently higher anteriorly behind lower incisors, deeper posteriorly toward hyoid
        const botY = floorYBase + frontFrac * 0.044;
        const y = THREE.MathUtils.lerp(botY, topY, h);

        const idx = (iv * (ROOT_SEG_U + 1) + iu) * 3;
        arr[idx] = x;
        arr[idx + 1] = y;
        arr[idx + 2] = z;
      }
    }

    posAttr.needsUpdate = true;
    this.rootGeometry.computeVertexNormals();
  }

  updatePose(pose, time = 0, audioLevel = 0) {
    // Cheap transform-level micro-breathing (zero vertex rebuild cost when idle!)
    this.group.position.y = Math.sin(time * 1.8) * 0.002;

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

    // Muscular Hydrostat volume conservation:
    // Protruding forward elongates & subtly thins the body; retracting backward compresses & domes it!
    const stretch = THREE.MathUtils.clamp(
      tipZ * 0.68 - backZ * 0.52 + throatRetract * 0.35,
      -0.42,
      0.52
    );
    const hydroWidth = 1.0 - stretch * 0.10;
    const hydroHeight = 1.0 - stretch * 0.13;
    const backBulge = Math.max(0.0, -backZ * 0.55 + throatRetract * 0.65);

    // 6-point Catmull-Rom spine calibrated 1:1 to Class I MRI dental arch, palate vault & epiglottis vallecula
    this._ctrlPts[0].set(0, -0.35, -0.095 - throatRetract * 0.068);
    this._ctrlPts[1].set(
      0,
      -0.155 + pose.backY * 0.44,
      -0.105 + backZ * 0.72 - throatRetract * 0.058
    );
    this._ctrlPts[2].set(
      0,
      0.015 + pose.backY * 0.78,
      -0.018 + backZ * 0.84
    );
    this._ctrlPts[3].set(
      0,
      0.038 + pose.midY * 0.78 - jawDrop * 0.26,
      0.175 + backZ * 0.20
    );
    this._ctrlPts[4].set(
      0,
      0.012 + pose.bladeY * 0.73 - jawDrop * 0.34 + trill * 0.5,
      0.382 + tipZ * 0.30
    );
    this._ctrlPts[5].set(
      0,
      -0.018 + pose.tipY * 0.85 + pose.curl * 0.045 - jawDrop * 0.22 + trill,
      0.578 + tipZ * 0.78 - pose.curl * 0.035
    );

    const posAttr = this.geometry.attributes.position;
    const arr = posAttr.array;

    for (let iv = 0; iv <= SEGMENTS_V; iv++) {
      const v = iv / SEGMENTS_V;

      this._curve.getPoint(v, this._pt);
      this._curve.getTangent(v, this._tan).normalize();

      this._up.crossVectors(this._tan, this._right).normalize();
      if (this._up.y < 0 && v > 0.22) {
        this._up.negate();
      }

      // Watertight pole closure at v=0 & v=1 + soft rounded fleshy human apex (never sharp/pointy!)
      const widthTipCap =
        iv === SEGMENTS_V
          ? 0.0
          : Math.pow(Math.max(0.0, 1.0 - Math.pow(v, 7.2)), 0.38);
      const heightTipCap =
        iv === SEGMENTS_V
          ? 0.0
          : Math.pow(Math.max(0.0, 1.0 - Math.pow(v, 7.0)), 0.42);
      const baseTaper = iv === 0 ? 0.0 : Math.pow(Math.min(1.0, v * 4.8), 0.46);

      // Lateral spread (Hafatul Lisan reaches inner upper molars at |X|=0.25..0.34 on Dhad!)
      const sideEnvelope = Math.sin(THREE.MathUtils.clamp((v - 0.16) / 0.74, 0, 1) * Math.PI);
      const rootBulgeEnv = Math.sin(THREE.MathUtils.clamp(v / 0.55, 0, 1) * Math.PI);

      // Broad natural human tongue width profile (fuller across mid-body & blade, gently curved apex)
      const bodyWidthCurve = 1.0 - 0.30 * Math.pow(v, 2.05) + 0.06 * Math.sin(v * Math.PI);
      const halfWidth =
        (0.232 * baseTaper * bodyWidthCurve * hydroWidth +
          pose.sideLift * 0.132 * sideEnvelope +
          backBulge * 0.022 * rootBulgeEnv) *
        widthTipCap;

      // Real human tongue is thick muscularly in posterior/mid body, thinning gracefully to a soft rounded cushion tip (~6mm)!
      const bodyHeightCurve = 1.0 - 0.62 * Math.pow(v, 1.12);
      const halfHeight =
        ((0.140 * bodyHeightCurve + 0.026) * hydroHeight +
          backBulge * 0.020 * rootBulgeEnv) *
        heightTipCap *
        baseTaper;

      // Anterior ventral undercut (under the free blade v > 0.64, tongue tapers flatter underneath!)
      const bladeUndercut = THREE.MathUtils.smoothstep(v, 0.62, 0.94);

      for (let iu = 0; iu <= SEGMENTS_U; iu++) {
        const u = iu / SEGMENTS_U;
        // UV-aligned angle: u=0.0/1.0 -> -PI/2 (ventral midline seam), u=0.5 -> +PI/2 (EXACT top dorsal midline!)
        const theta = u * Math.PI * 2.0 - Math.PI * 0.5;
        const cosT = Math.cos(theta); // +1 right (+X), -1 left (-X)
        const sinT = Math.sin(theta); // +1 dorsal top, -1 ventral bottom

        // Anatomical D-profile superellipse: broader, softly flat-arched dorsal table + gentle thin lateral rims
        const absCos = Math.abs(cosT);
        const dorsalWeight = Math.max(0.0, sinT);
        const marginBroaden = 1.0 + 0.10 * dorsalWeight * Math.pow(absCos, 0.7) * (1.0 - 0.4 * bladeUndercut);

        // Subtle natural dental impression scalloping along the lateral margins of mid-body
        const marginScallop =
          1.0 +
          0.014 *
            Math.sin(v * 26.0) *
            Math.pow(absCos, 4.0) *
            sideEnvelope *
            (1.0 - Math.abs(sinT));

        let localX = Math.sign(cosT) * Math.pow(absCos, 0.90) * halfWidth * marginBroaden * marginScallop;
        let localUp = sinT * halfHeight;

        if (sinT < 0) {
          // Ventral underside: fleshy genioglossus belly in rear/mid body, clean thin undercut under free blade & tip
          const belly =
            (0.76 + 0.30 * Math.sin(THREE.MathUtils.clamp((v - 0.06) / 0.62, 0, 1) * Math.PI)) *
            (1.0 - 0.46 * bladeUndercut);
          localUp *= belly;
        } else {
          // Authentic gently flattened dorsal table (replaces round cylindrical sausage profile!)
          const flatTable = 0.80 + 0.22 * Math.cos(absCos * Math.PI * 0.5);
          // Slight beveling down toward the thin lateral margins for organic silhouette
          const rimThin = 1.0 - 0.14 * Math.pow(absCos, 2.2) * (0.4 + 0.6 * bladeUndercut);
          localUp *= flatTable * rimThin;
        }

        // Authentic median dorsal sulcus (runs v = 0.26..0.95) + deeper sibilant groove (Sin, Shad, Zay)
        if (sinT > 0.08 && v > 0.24 && v < 0.97) {
          const sulcusEnv =
            THREE.MathUtils.smoothstep(v, 0.24, 0.38) *
            (1.0 - THREE.MathUtils.smoothstep(v, 0.88, 0.97));
          const centerFactor = Math.exp(-Math.pow(cosT * 3.1, 2.0));
          const grooveDepth = (0.022 * sulcusEnv + pose.groove * 0.056 * sideEnvelope) * sinT;
          localUp -= centerFactor * grooveDepth;
        }

        // Lateral margin elevation calibrated flush to inner upper molar cusps (Y=0.13..0.18 on Dhad!)
        if (pose.sideLift > 0.01) {
          const edgeFactor = Math.pow(absCos, 2.0);
          localUp += edgeFactor * pose.sideLift * 0.076 * sideEnvelope;
        }

        // Subtle apex curl for Ra'
        if (pose.curl > 0.01 && v > 0.78) {
          const tipFactor = (v - 0.78) / 0.22;
          localUp += tipFactor * tipFactor * pose.curl * 0.036;
        }

        let wx = this._pt.x + localX;
        let wy = this._pt.y + this._up.y * localUp;
        let wz = this._pt.z + this._up.z * localUp;

        // Soft-tissue Palate Vault Contact Squish:
        // When dorsal tissue presses into the hard/soft palate, smoothly flatten flush against the vault
        // and displace subtly outward laterally instead of poking through the roof of the mouth!
        if (sinT > 0.05 && wz > -0.26 && wz < 0.62) {
          const ceilingY = evalPalateCeilingY(wx, wz) - 0.003;
          const cushion = 0.016;
          if (wy > ceilingY - cushion) {
            const pen = wy - (ceilingY - cushion);
            // Smooth asymptotic saturation (never exceeds ceilingY)
            const compressed = (cushion * pen) / (cushion + pen);
            const newY = ceilingY - cushion + compressed;
            const squishDelta = wy - newY;
            wy = newY;
            if (squishDelta > 0.0005) {
              wx += Math.sign(wx) * squishDelta * 0.28 * Math.pow(absCos, 0.6);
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

    // Sync ventral genioglossus base & lingual frenulum seamlessly to the updated tongue spine!
    this._updateRootFrenulum(jawDrop, backZ, tipZ, throatRetract);

    return true;
  }
}
