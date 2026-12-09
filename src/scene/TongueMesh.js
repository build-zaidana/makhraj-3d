import * as THREE from 'three';
import { FLOOR_SEGMENTS, sampleMouthFloor, setJawMotion } from './OralGeometry.js';
import {
  applySubsurfaceScattering,
  applySolidCutInterior,
  createTongueTextures,
} from './TextureGenerator.js';

/**
 * TongueMesh — 1:1 MRI-Proportioned Sculpted Solid 3D Deformable Tongue (36x44)
 *              + Compact Closed Sublingual Muscular Base (Genioglossus)
 *              + WebGL2 Stencil Solid Cross-Section Cap for Multi-Axis Slicing (Sagital/Koronal/Aksial)
 *
 * Calibrated directly into the real BodyParts3D MRI tongue volume:
 *   X in [-0.28, +0.28], Y in [-0.35, +0.18], Z in [-0.20, +0.66]
 */

const SEGMENTS_U = 36;
const SEGMENTS_V = 44;
const RING = Array.from({ length: SEGMENTS_U + 1 }, (_, i) => {
  const angle = i / SEGMENTS_U * Math.PI * 2;
  return [Math.cos(angle), Math.sin(angle)];
});

export class TongueMesh {
  constructor(parentGroup, palateCeiling = () => Infinity) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);
    this.palateCeiling = palateCeiling;
    this._floor = new THREE.Vector3();
    this._floorY = new Float32Array(FLOOR_SEGMENTS + 1);
    this._floorZ = new Float32Array(FLOOR_SEGMENTS + 1);
    this._restJaw = setJawMotion({}, 0.22);

    // Keep the full sculpted tongue in the default side view. Deeper sagittal,
    // coronal and axial cuts expose a section filled by the tongue stencil cap.
    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 10.0);

    const { map, normalMap, roughnessMap } = createTongueTextures();

    this.geometry = this._createLoftGeometry();
    this.material = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          map,
          normalMap,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughnessMap,
          color: new THREE.Color('#de6e82'),
          roughness: 0.36,
          metalness: 0.0,
          clearcoat: 0.68,
          clearcoatRoughness: 0.22,
          sheen: 0.38,
          sheenRoughness: 0.50,
          sheenColor: new THREE.Color('#ffd6df'),
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#c8243e', intensity: 0.46, power: 2.3, wrap: 0.48 }
      ),
      { tint: '#9f3649', mixFactor: 0.52, darken: 0.74 }
    );

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);

    // Tongue stencil and cap run at render orders 9 and 10.
    this._setupStencilCap();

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
    this._tangent = new THREE.Vector3();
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

    const capMat = new THREE.MeshStandardMaterial({
      color: '#b84b5f',
      roughness: 0.54,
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
   * - In Coronal (front) or Axial (top) modes, slices the tongue cleanly with a solid red stencil cap.
   * - Sagittal cuts slice only near or beyond the midline (constant < 0.02).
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
    // Offset slightly inward to avoid z-fighting, then subtract the group Y offset.
    coplanarWorld.addScaledVector(normal, 0.0004);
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

  updatePose(pose, time = 0, audioLevel = 0, jaw = this._restJaw, velumOpen = 0) {

    const trill =
      pose.curl > 0.5 ? Math.sin(time * 28.0) * 0.012 * (0.35 + audioLevel * 1.2) : 0;

    // Dirty-check: skip 3,200-tri vertex loft + computeVertexNormals() whenever pose is unchanged!
    const q = (v) => Math.round((v || 0) * 1500);
    const sig = `${q(pose.tipY)}|${q(pose.tipZ)}|${q(pose.bladeY)}|${q(pose.midY)}|${q(pose.backY)}|${q(pose.backZ)}|${q(pose.sideLift)}|${q(pose.curl)}|${q(pose.groove)}|${q(pose.jawOpen)}|${q(pose.throatPinch)}|${pose.throatZone}|${q(trill)}|${q(jaw.angle)}|${q(velumOpen)}`;
    if (sig === this._lastSig) return false;
    this._lastSig = sig;

    const jawDrop = (jaw.angle / 0.23 - 0.22) * 0.13;
    const backZ = pose.backZ || 0;
    const throatRetract = pose.throatZone === 1 ? (pose.throatPinch || 0) : 0;

    // The root follows a raised dorsum. Leaving it low while the back rises
    // creates a steep drop and a hanging lobe even with correctly ordered rings.
    const rootZ = -0.283 - throatRetract * 0.025;
    const restingShoulderZ = Math.max(rootZ + 0.078,
      -0.153 + backZ * 0.17 - throatRetract * 0.029);
    const backCenterZ = Math.max(restingShoulderZ + 0.041, -0.053 + backZ * 0.77);
    const backCenterY = 0.033 + pose.backY * 0.84;
    const rootLift = THREE.MathUtils.smoothstep(pose.backY, 0, 0.22);
    const rootY = Math.max(-0.185, backCenterY - 0.135) - throatRetract * 0.013;
    const rootShoulderY = THREE.MathUtils.lerp(rootY, backCenterY, 0.5);
    const rootShoulderZ = THREE.MathUtils.lerp(rootZ, backCenterZ, 0.5);
    this._ctrlPts[0].set(0, rootY, rootZ);
    this._ctrlPts[1].set(0, rootShoulderY, rootShoulderZ);
    this._ctrlPts[2].set(0, backCenterY, backCenterZ);
    this._ctrlPts[3].set(
      0,
      0.04 + pose.midY * 0.78 - jawDrop * 0.26 + 0.053 * rootLift,
      0.17 + backZ * 0.20
    );
    this._ctrlPts[4].set(
      0,
      0.01 + pose.bladeY * 0.72 - jawDrop * 0.34 + trill * 0.5,
      0.38 + pose.tipZ * 0.30
    );
    const interdental = THREE.MathUtils.smoothstep(pose.tipZ, 0.08, 0.16);
    const tipZ = 0.576 + pose.tipZ * 0.78 - pose.curl * 0.035;
    this._ctrlPts[5].set(
      0,
      -0.02 + pose.tipY * 0.84 + pose.curl * 0.045 - jawDrop * 0.22 + trill,
      THREE.MathUtils.lerp(Math.min(tipZ, 0.600), tipZ, interdental)
    );

    const posAttr = this.geometry.attributes.position;
    const arr = posAttr.array;
    const floorY = this._floorY;
    const floorZ = this._floorZ;
    for (let i = 0; i <= FLOOR_SEGMENTS; i++) {
      sampleMouthFloor(this._floor, i / FLOOR_SEGMENTS, 0, false, jaw);
      floorY[i] = this._floor.y;
      floorZ[i] = this._floor.z;
    }
    const front = floorZ[0];
    const rear = floorZ[FLOOR_SEGMENTS];
    let floorRow = FLOOR_SEGMENTS - 1;
    let previousZ = rootZ;
    let sweep = 0;
    for (let iv = 0; iv <= SEGMENTS_V; iv++) {
      const v = iv / SEGMENTS_V;

      this._curve.getPoint(v, this._pt);
      const z = this._pt.z;
      this._curve.getTangent(v, this._tangent);
      // Anatomically spatulate human tongue apex: wider rounded tip laterally, gently flattened vertically!
      const widthTipCap = Math.pow(Math.max(0, 1.0 - Math.pow(v, 8.2)), 0.36);
      const heightTipCap = Math.pow(Math.max(0, 1.0 - Math.pow(v, 4.6)), 0.52);
      const rootProgress = Math.min(1, v / 0.30);
      const baseTaper = Math.sqrt(rootProgress * (2 - rootProgress));

      // Lateral spread (Hafatul Lisan reaches inner upper molars at |X|=0.25..0.34 on Dhad!)
      const sideEnvelope = Math.sin(THREE.MathUtils.clamp((v - 0.16) / 0.74, 0, 1) * Math.PI);
      const halfWidth =
        (0.257 * baseTaper ** 1.45 * (1.0 - 0.44 * Math.pow(v, 1.85)) +
          pose.sideLift * 0.118 * sideEnvelope) *
        widthTipCap;

      const halfHeight = (0.177 - 0.117 * v) * heightTipCap * baseTaper;
      const rootTurn = THREE.MathUtils.smoothstep(z, rootZ, rootZ + 0.185);
      const tilt = -this._tangent.y * 0.33 * rootTurn *
        (1 - THREE.MathUtils.smoothstep(v, 0.50, 0.88));
      // Limit the change in tilt offset to less than the center advance so
      // the dorsal and ventral sides cannot fold across a neighboring ring.
      const maxSweepChange = 0.8 * Math.max(0, z - previousZ);
      sweep += THREE.MathUtils.clamp(halfHeight * tilt - sweep, -maxSweepChange, maxSweepChange);
      previousZ = z;
      const upY = halfHeight > 0 ? Math.sqrt(1 - (sweep / halfHeight) ** 2) : 1;
      const rootBelly = THREE.MathUtils.lerp(0.60, 1,
        THREE.MathUtils.smoothstep(v, 0.08, 0.34));
      const belly = rootBelly * (0.68 + 0.32 *
        Math.sin(THREE.MathUtils.clamp((v - 0.06) / 0.68, 0, 1) * Math.PI));
      while (floorRow > 0 && z > floorZ[floorRow]) floorRow--;
      const floorT = THREE.MathUtils.clamp(
        (floorZ[floorRow] - z) / (floorZ[floorRow] - floorZ[floorRow + 1]), 0, 1
      );
      const floorLimit = THREE.MathUtils.lerp(floorY[floorRow], floorY[floorRow + 1], floorT) - 0.010;
      const rearContact = THREE.MathUtils.smoothstep(z, rear, rear + 0.064);
      const frontRelease = 1 - THREE.MathUtils.smoothstep(z, front - 0.172, front + 0.006);
      const attachmentExponent = THREE.MathUtils.lerp(4.0, 12,
        THREE.MathUtils.smoothstep(z, front - 0.205, front - 0.035));
      const floorDepth = Math.max(0, this._pt.y - floorLimit);
      const floorGap = floorDepth - upY * halfHeight * belly;
      // Only blend into the floor near contact. Raised sections keep their
      // rounded loft instead of stretching down to the jaw.
      const floorContact = 1 - THREE.MathUtils.smoothstep(floorGap, 0, 0.045);
      const bellyAdjustment = floorGap * floorContact * rearContact * frontRelease;
      for (let iu = 0; iu <= SEGMENTS_U; iu++) {
        const [cosT, sinT] = RING[iu];

        const localX = cosT * halfWidth;
        let localUp = sinT * halfHeight;

        if (sinT < 0) {
          // Organic genioglossus muscular belly tapering smoothly at blade & apex
          localUp *= belly;
        } else {
          // Slightly flatter dorsal table for authentic tongue cross-section
          localUp *= 0.88 + 0.15 * Math.cos(cosT * Math.PI * 0.5);
        }

        // Median dorsal sulcus + sibilant groove (Sin, Shad, Zay)
        if (sinT > 0.08) {
          const centerFactor = Math.exp(-Math.pow(cosT * 2.6, 2.0));
          const grooveDepth = (0.017 + pose.groove * 0.052 * sideEnvelope) * sinT;
          localUp -= centerFactor * grooveDepth;
          // V-shaped sulcus: the median point faces back toward the root.
          const sulcusV = 0.48 + 0.085 * Math.abs(cosT);
          localUp -= 0.011 * Math.exp(-(((v - sulcusV) / 0.029) ** 2)) * sinT;
        }

        // Lateral margin elevation calibrated flush to inner upper molar cusps (Y=0.13..0.18 on Dhad!)
        if (pose.sideLift > 0.01) {
          const edgeFactor = Math.pow(Math.abs(cosT), 2.1);
          localUp += edgeFactor * pose.sideLift * 0.087 * sideEnvelope;
        }

        // Subtle apex curl for Ra'
        if (pose.curl > 0.01 && v > 0.78) {
          const tipFactor = (v - 0.78) / 0.22;
          localUp += tipFactor * tipFactor * pose.curl * 0.036;
        }

        const idx = (iv * (SEGMENTS_U + 1) + iu) * 3;
        const x = this._pt.x + localX;
        const vertexZ = z + sweep * sinT;
        let y = this._pt.y + upY * localUp;
        if (sinT < 0) {
          // Blend the underside into the floor through a rounded transverse
          // profile, then taper the attachment into the free blade.
          const taper = bellyAdjustment > 0 ? attachmentExponent : 1;
          y -= bellyAdjustment * (-sinT) ** taper;
        }

        // Raised anterior poses stop on the lingual side of the incisors. Deliberate
        // interdental gestures enter the gap below the upper incisal edge.
        if (vertexZ > 0.601 - 0.32 * x * x && Math.abs(x) < 0.19) {
          const toothContact = Math.max(interdental, THREE.MathUtils.smoothstep(vertexZ, 0.60, 0.62));
          y = THREE.MathUtils.lerp(y, Math.min(y, -0.009), toothContact);
        }

        // Lingual molar envelope. Preserve lateral contact for Dhad without entering the crowns.
        const molar = THREE.MathUtils.smoothstep(vertexZ, 0.123, 0.172) *
          (1 - THREE.MathUtils.smoothstep(vertexZ, 0.39, 0.48)) *
          THREE.MathUtils.smoothstep(y, 0.054, 0.090);
        const lingualLimit = 0.2455 + 0.014 * THREE.MathUtils.smoothstep(y, 0.09, 0.145);
        arr[idx] = x - Math.sign(x) * Math.max(0, Math.abs(x) - lingualLimit) * molar;
        arr[idx + 1] = Math.min(y, this.palateCeiling(arr[idx], vertexZ) - 0.001);
        arr[idx + 2] = vertexZ;
      }
    }

    posAttr.needsUpdate = true;
    this.geometry.computeVertexNormals();
    // The texture wraps at the lateral edge. Share shading across its duplicate vertices.
    const normals = this.geometry.attributes.normal;
    for (let row = 1; row < SEGMENTS_V; row++) {
      const first = row * (SEGMENTS_U + 1);
      const last = first + SEGMENTS_U;
      this._pt.set(normals.getX(first) + normals.getX(last),
        normals.getY(first) + normals.getY(last), normals.getZ(first) + normals.getZ(last)).normalize();
      normals.setXYZ(first, this._pt.x, this._pt.y, this._pt.z);
      normals.setXYZ(last, this._pt.x, this._pt.y, this._pt.z);
    }
    this.geometry.computeBoundingSphere();
    return true;
  }
}
