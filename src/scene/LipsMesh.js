import * as THREE from 'three';
import { createLabialMaterial } from './TextureGenerator.js';
import { moveWithJaw, sampleVestibule, setJawMotion } from './OralGeometry.js';
import { createLipStencil, updateLipStencil } from './LipStencil.js';

/**
 * LipsMesh — Unified Continuous Sculpted 3D Orbicularis Oris Lip Ring + Solid Sagittal Cut Caps
 *
 * Replaces disconnected tube halves with ONE continuous anatomical lip ring wrapping cleanly
 * around the mouth aperture (upper lip Cupid's bow -> seamless lateral commissures -> lower lip):
 *  - Teardrop anatomical cross-section (rounded outer vermilion crest, smooth inner mucosal wall
 *    hugging closely in front of the real MRI incisors at Z ≈ 0.785)
 *  - The same stencil cap as the normal head, including cuts on the other axes.
 *  - Calibrated articulation for all 4 Asy-Syafatan letters:
 *      ب / م (lipClose): firm watertight bilabial compression seal
 *      ف (lipLabiodental): lower lip tucks cleanly inward & upward flush onto upper incisor edge
 *      و (lipRound): unified, seamless, rounded protruding "O" lip purse!
 */

const SEG_LOOP = 44;    // Smooth perimeter loop (optimized for 60 FPS)
const SEG_RING = 14;    // Sculpted anatomical lip cross-section

export class LipsMesh {
  constructor(parentGroup, sagittalClipPlane) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);
    this.sagittalClipPlane = sagittalClipPlane;

    const materials = [false, true].map((wet) => createLabialMaterial(sagittalClipPlane, wet));
    this._restJaw = setJawMotion({}, 0.22);
    this._gum = new THREE.Vector3();
    this._lowerLipRest = new THREE.Vector3();
    this._lp = {};
    this._cs = new THREE.Vector3();
    this.geometry = this._createRingGeometry();
    this.mesh = new THREE.Mesh(this.geometry, materials);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 3;
    this.group.add(this.mesh);
    this.stencil = createLipStencil(this.mesh, this.group, this.sagittalClipPlane);
    this._lastSig = null;

    this.updatePose(
      { jawOpen: 0.22, lipClose: 0, lipRound: 0, lipLabiodental: 0 },
      0,
      0
    );
  }

  _createRingGeometry() {
    const vertCount = (SEG_LOOP + 1) * (SEG_RING + 1);
    const positions = new Float32Array(vertCount * 3);
    const dry = [];
    const wet = [];

    for (let il = 0; il < SEG_LOOP; il++) {
      for (let ir = 0; ir < SEG_RING; ir++) {
        const a = il * (SEG_RING + 1) + ir;
        const b = (il + 1) * (SEG_RING + 1) + ir;
        const c = (il + 1) * (SEG_RING + 1) + (ir + 1);
        const d = il * (SEG_RING + 1) + (ir + 1);
        const theta = ((ir + 0.5) / SEG_RING) * Math.PI * 2;
        const indices = Math.cos(theta) < 0 ? wet : dry;
        indices.push(a, d, b);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(dry.concat(wet));
    geo.addGroup(0, dry.length, 0);
    geo.addGroup(dry.length, wet.length, 1);
    return geo;
  }

  setVisible(flag) {
    this.group.visible = flag;
  }

  /**
   * Evaluates lip centerline & sculpted cross-section radii at mouth-loop angle `phi`
   *   phi = 0       -> left commissure (+X)
   *   phi = pi/2    -> upper lip midline (X = 0)
   *   phi = pi      -> right commissure (-X)
   *   phi = 3*pi/2  -> lower lip midline (X = 0)
   */
  _evalLoopPoint(phi, params) {
    const {
      halfWidth,
      jawDropY,
      jawBackZ,
      lipClose,
      lipRound,
      lipLabio,
      breath,
    } = params;

    const cosP = Math.cos(phi); // +1 left corner, 0 midline, -1 right corner
    const sinP = Math.sin(phi); // +1 upper lip, 0 corners, -1 lower lip
    const isUpper = sinP >= 0;
    const absS = Math.abs(cosP); // 0 at midline, 1 at corners
    const centerWeight = Math.max(0, Math.abs(sinP));
    const fullness = Math.pow(centerWeight, 0.72);

    // Slight smooth horizontal curve matching real dental arch
    const x = cosP * halfWidth;
    const cornerY = -0.022 + jawDropY * 0.34;
    const cornerZ = 0.59 + jawBackZ * 0.24;

    let yCenter;
    let zCenter;
    let radY;
    let radZ;

    if (isUpper) {
      const cupidDip =
        -0.008 * Math.exp(-Math.pow(cosP * 6.5, 2.0)) +
        0.006 * Math.exp(-Math.pow((absS - 0.16) * 8.0, 2.0));

      const midY =
        0.072 +
        cupidDip +
        breath +
        lipLabio * 0.030 -
        lipClose * 0.040 +
        lipRound * 0.005;

      const midZ =
        0.816 +
        lipRound * 0.088 +
        lipClose * 0.012 +
        lipLabio * 0.014;

      yCenter = THREE.MathUtils.lerp(cornerY, midY, fullness);
      zCenter = THREE.MathUtils.lerp(cornerZ, midZ, Math.pow(centerWeight, 0.82));

      radY = (0.044 * (1.0 - lipClose * 0.16)) * (0.34 + 0.66 * fullness);
      radZ = (0.044 * (1.0 + lipRound * 0.20)) * (0.40 + 0.60 * fullness);
    } else {
      const openBaseY = -0.056 + jawDropY * 0.84;
      const midY =
        THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(openBaseY, -0.030, lipLabio),
          -0.014,
          lipClose
        ) -
        lipRound * 0.008 -
        breath;

      const openBaseZ = 0.802 + jawBackZ * 0.54;
      const midZ =
        openBaseZ +
        lipRound * 0.092 +
        lipClose * 0.020 -
        lipLabio * 0.068;

      yCenter = THREE.MathUtils.lerp(cornerY, midY, fullness);
      zCenter = THREE.MathUtils.lerp(cornerZ, midZ, Math.pow(centerWeight, 0.82));

      radY = (0.048 * (1.0 - lipClose * 0.14)) * (0.34 + 0.66 * fullness);
      radZ = (0.046 * (1.0 + lipRound * 0.18)) * (0.40 + 0.60 * fullness);
    }

    const lp = this._lp;
    lp.x = x;
    lp.yCenter = yCenter;
    lp.zCenter = zCenter;
    lp.radY = radY;
    lp.radZ = radZ;
    lp.isUpper = isUpper;
    lp.fullness = fullness;
    lp.cosP = cosP;
    lp.sinP = sinP;
    return lp;
  }

  _evalCrossSection(theta, lp, lipClose, lipLabio, gum) {
    const cosT = Math.cos(theta); // +1 outer labial front, -1 inner mucosal side
    const radial = Math.sin(theta);
    const sinT = radial * (lp.isUpper ? 1 : -1);

    let dy = radial * lp.sinP * lp.radY;
    let dz = cosT * lp.radZ;

    // Flatten inner mucosal face slightly so it hugs the incisors cleanly instead of looking cylindrical
    if (cosT < 0) {
      dz *= 0.78;
    }

    if (lp.isUpper) {
      if (sinT < 0 && lipClose > 0.05) dy *= 1.0 - lipClose * 0.24;
      if (sinT > 0.15) dz -= sinT * 0.018 * lp.fullness; // Smooth philtrum taper
    } else {
      if (sinT > 0 && lipClose > 0.05) dy *= 1.0 - lipClose * 0.24;
      if (sinT > 0 && lipLabio > 0.1) dz -= sinT * lipLabio * 0.018 * lp.fullness;
      if (sinT < -0.15) dz += sinT * 0.018 * lp.fullness; // Smooth mentolabial taper
    }

    // Pull only the vestibular return into the gum. The inner free edge
    // remains available for the labiodental gesture.
    const returnWeight = THREE.MathUtils.smoothstep(-cosT, 0.08, 0.97) *
      THREE.MathUtils.smoothstep(sinT * (lp.isUpper ? 1 : -1), -0.36, 0.42);
    return this._cs.set(
      THREE.MathUtils.lerp(lp.x + lp.cosP * radial * lp.radY, gum.x, returnWeight * 0.65),
      THREE.MathUtils.lerp(lp.yCenter + dy, gum.y, returnWeight),
      THREE.MathUtils.lerp(lp.zCenter + dz, gum.z, returnWeight),
    );
  }

  updatePose(pose, _time = 0, _audioLevel = 0, jaw = this._restJaw) {
    updateLipStencil(this.stencil, this.group, this.sagittalClipPlane,
      this.sagittalClipPlane.constant < 1.35);
    const jawOpen = jaw.angle / 0.23;
    const lipClose = THREE.MathUtils.clamp(pose.lipClose || 0, 0, 1);
    const lipRound = THREE.MathUtils.clamp(pose.lipRound || 0, 0, 1);
    const lipLabio = THREE.MathUtils.clamp(pose.lipLabiodental || 0, 0, 1);

    // Dirty-check: zero vertex rebuilds or normal recalculations when lips & clip plane are static!
    const q = (v) => Math.round(v * 1500);
    const sig = `${q(jawOpen)}|${q(lipClose)}|${q(lipRound)}|${q(lipLabio)}`;
    if (sig === this._lastSig) return false;
    this._lastSig = sig;

    const breath = 0;

    const halfWidth = 0.34 * (1.0 - lipRound * 0.40);
    const restLip = moveWithJaw(this._lowerLipRest.set(0, -0.056, 0.802), jaw);
    const jawDropY = restLip.y + 0.056;
    const jawBackZ = restLip.z - 0.802;

    const params = {
      halfWidth,
      jawDropY,
      jawBackZ,
      lipClose,
      lipRound,
      lipLabio,
      breath,
    };

    const attr = this.geometry.attributes.position;
    const arr = attr.array;

    for (let il = 0; il <= SEG_LOOP; il++) {
      const phi = (il / SEG_LOOP) * Math.PI * 2.0;
      const lp = this._evalLoopPoint(phi, params);
      const gum = sampleVestibule(this._gum, lp.x * 0.88,
        THREE.MathUtils.smoothstep(Math.sin(phi), -0.29, 0.29), jaw);

      for (let ir = 0; ir <= SEG_RING; ir++) {
        const theta = (ir / SEG_RING) * Math.PI * 2.0;
        const point = this._evalCrossSection(theta, lp, lipClose, lipLabio, gum);
        const idx = (il * (SEG_RING + 1) + ir) * 3;
        arr[idx] = point.x;
        arr[idx + 1] = point.y;
        arr[idx + 2] = point.z;
      }
    }

    attr.needsUpdate = true;
    this.geometry.computeVertexNormals();

    this.geometry.computeBoundingSphere();
    return true;
  }
}
