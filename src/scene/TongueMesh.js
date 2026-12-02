import * as THREE from 'three';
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
const STEM_U = 18;
const STEM_V = 10;

export class TongueMesh {
  constructor(parentGroup) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);

    // Independent clipping plane so default Samping view keeps the full sculpted 3D tongue intact,
    // while Coronal (Depan), Axial (Atas), or deep Sagital slicing cleanly cross-sections the tongue!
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

    // Compact, closed sculpted sublingual muscular base (genioglossus) strictly inside lower dental arch
    this.floorGeometry = this._createStemGeometry();
    this.floorMaterial = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#c66275'),
          roughness: 0.44,
          metalness: 0.0,
          clearcoat: 0.42,
          clearcoatRoughness: 0.32,
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#ad243b', intensity: 0.34, power: 2.4, wrap: 0.42 }
      ),
      { tint: '#943547', mixFactor: 0.50, darken: 0.72 }
    );
    this.floorMesh = new THREE.Mesh(this.floorGeometry, this.floorMaterial);
    this.floorMesh.receiveShadow = true;
    this.group.add(this.floorMesh);

    // WebGL2 Stencil-Buffer Solid Cross-Section Cap (runs at renderOrder 3->4, after mandible cap 1->2)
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
    backMesh.renderOrder = 3;
    frontMesh.renderOrder = 3;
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
    this.capPlane.renderOrder = 4;
    this.capPlane.visible = false;
    this.group.add(this.capPlane);
  }

  /**
   * Synchronizes multi-axis slicing on the tongue:
   * - In Coronal (front) or Axial (top) modes, slices the tongue cleanly with a solid red stencil cap.
   * - In Sagittal (side) mode, keeps the whole sculpted 3D tongue intact at standard midline cuts (depth >= 0)
   *   and cleanly cross-sections it with a solid cap when the user slices deeper past midline!
   */
  setCutPlane(enabled, normal, constant, axis = 'sagittal', headOffsetY = 0.16) {
    const sliceTongue =
      enabled && (axis !== 'sagittal' || constant < 0.02);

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

  _createStemGeometry() {
    const vertCount = (STEM_V + 1) * (STEM_U + 1);
    const positions = new Float32Array(vertCount * 3);
    const indices = [];

    for (let iv = 0; iv < STEM_V; iv++) {
      for (let iu = 0; iu < STEM_U; iu++) {
        const a = iv * (STEM_U + 1) + iu;
        const b = (iv + 1) * (STEM_U + 1) + iu;
        const c = (iv + 1) * (STEM_U + 1) + (iu + 1);
        const d = iv * (STEM_U + 1) + (iu + 1);
        indices.push(a, d, b);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  updatePose(pose, time = 0, audioLevel = 0) {
    // Cheap transform-level micro-breathing (zero vertex rebuild cost when idle!)
    this.group.position.y = Math.sin(time * 1.8) * 0.002;

    const trill =
      pose.curl > 0.5 ? Math.sin(time * 28.0) * 0.012 * (0.35 + audioLevel * 1.2) : 0;

    // Dirty-check: skip 3,200-tri vertex loft + computeVertexNormals() whenever pose is unchanged!
    const q = (v) => Math.round((v || 0) * 1500);
    const sig = `${q(pose.tipY)}|${q(pose.tipZ)}|${q(pose.bladeY)}|${q(pose.midY)}|${q(pose.backY)}|${q(pose.backZ)}|${q(pose.sideLift)}|${q(pose.curl)}|${q(pose.groove)}|${q(pose.jawOpen)}|${q(pose.throatPinch)}|${pose.throatZone}|${q(trill)}|${q(audioLevel)}`;
    if (sig === this._lastSig) return false;
    this._lastSig = sig;

    const jawDrop = (pose.jawOpen - 0.22) * 0.13;
    const backZ = pose.backZ || 0;
    const throatRetract = pose.throatZone === 1 ? (pose.throatPinch || 0) : 0;

    // 6-point Catmull-Rom spine mathematically calibrated 1:1 to Class I MRI dental arch & pharynx
    this._ctrlPts[0].set(0, -0.32, -0.08 - throatRetract * 0.065);
    this._ctrlPts[1].set(
      0,
      -0.14 + pose.backY * 0.45,
      -0.10 + backZ * 0.72 - throatRetract * 0.055
    );
    this._ctrlPts[2].set(
      0,
      0.02 + pose.backY * 0.76,
      -0.02 + backZ * 0.85
    );
    this._ctrlPts[3].set(
      0,
      0.04 + pose.midY * 0.78 - jawDrop * 0.26,
      0.17 + backZ * 0.20
    );
    this._ctrlPts[4].set(
      0,
      0.01 + pose.bladeY * 0.72 - jawDrop * 0.34 + trill * 0.5,
      0.38 + pose.tipZ * 0.30
    );
    this._ctrlPts[5].set(
      0,
      -0.02 + pose.tipY * 0.84 + pose.curl * 0.045 - jawDrop * 0.22 + trill,
      0.576 + pose.tipZ * 0.78 - pose.curl * 0.035
    );

    const posAttr = this.geometry.attributes.position;
    const arr = posAttr.array;

    for (let iv = 0; iv <= SEGMENTS_V; iv++) {
      const v = iv / SEGMENTS_V;

      this._curve.getPoint(v, this._pt);
      this._curve.getTangent(v, this._tan).normalize();

      this._up.crossVectors(this._tan, this._right).normalize();
      if (this._up.y < 0 && v > 0.25) {
        this._up.negate();
      }

      // Anatomically spatulate human tongue apex: wider rounded tip laterally, gently flattened vertically!
      const widthTipCap = Math.pow(Math.max(0, 1.0 - Math.pow(v, 8.2)), 0.36);
      const heightTipCap = Math.pow(Math.max(0, 1.0 - Math.pow(v, 4.6)), 0.52);
      const baseTaper = Math.pow(Math.min(1, v * 4.2), 0.52);

      // Lateral spread (Hafatul Lisan reaches inner upper molars at |X|=0.25..0.34 on Dhad!)
      const sideEnvelope = Math.sin(THREE.MathUtils.clamp((v - 0.16) / 0.74, 0, 1) * Math.PI);
      const halfWidth =
        (0.225 * baseTaper * (1.0 - 0.36 * Math.pow(v, 1.85)) +
          pose.sideLift * 0.135 * sideEnvelope) *
        widthTipCap;

      const halfHeight = (0.136 * (1.0 - 0.58 * v) + 0.024) * heightTipCap * baseTaper;

      for (let iu = 0; iu <= SEGMENTS_U; iu++) {
        const theta = (iu / SEGMENTS_U) * Math.PI * 2.0;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        let localX = cosT * halfWidth;
        let localUp = sinT * halfHeight;

        if (sinT < 0) {
          // Organic genioglossus muscular belly tapering smoothly at blade & apex
          const belly =
            0.68 + 0.32 * Math.sin(THREE.MathUtils.clamp((v - 0.06) / 0.68, 0, 1) * Math.PI);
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
        }

        // Lateral margin elevation calibrated flush to inner upper molar cusps (Y=0.13..0.18 on Dhad!)
        if (pose.sideLift > 0.01) {
          const edgeFactor = Math.pow(Math.abs(cosT), 2.1);
          localUp += edgeFactor * pose.sideLift * 0.075 * sideEnvelope;
        }

        // Subtle apex curl for Ra'
        if (pose.curl > 0.01 && v > 0.78) {
          const tipFactor = (v - 0.78) / 0.22;
          localUp += tipFactor * tipFactor * pose.curl * 0.036;
        }

        const idx = (iv * (SEGMENTS_U + 1) + iu) * 3;
        arr[idx] = this._pt.x + localX;
        arr[idx + 1] = this._pt.y + this._up.y * localUp;
        arr[idx + 2] = this._pt.z + this._up.z * localUp;
      }
    }

    posAttr.needsUpdate = true;
    this.geometry.computeVertexNormals();

    this._updateSublingualStem(pose, audioLevel);
    return true;
  }

  /**
   * Compact, closed sculpted genioglossus muscular root connecting the tongue underside
   * cleanly down to the inner mandible floor — strictly contained inside the lower dental arch
   * (|X| <= 0.13, Z <= 0.36) so it NEVER pokes through the lower gums or incisors!
   */
  _updateSublingualStem(pose, audioLevel) {
    const fAttr = this.floorGeometry.attributes.position;
    const fArr = fAttr.array;

    const jawAngle = ((pose.jawOpen || 0.22) + audioLevel * 0.10) * 0.25;
    const ca = Math.cos(jawAngle);
    const sa = Math.sin(jawAngle);
    const pivY = 0.65;
    const pivZ = -0.38;

    const rotMandible = (y0, z0) => {
      const ry = y0 - pivY;
      const rz = z0 - pivZ;
      return [ry * ca - rz * sa + pivY, ry * sa + rz * ca + pivZ];
    };

    // Anchor bottom on inner mandible floor well behind front lower gums (Z <= 0.36)
    const [botY, botZ] = rotMandible(-0.27, 0.20);
    // Anchor top tucked cleanly inside ventral belly of tongue (v = 0.42)
    const topPt = new THREE.Vector3();
    this._curve.getPoint(0.42, topPt);
    const topY = topPt.y - 0.04;
    const topZ = Math.min(topPt.z, 0.24);

    for (let iv = 0; iv <= STEM_V; iv++) {
      const tv = iv / STEM_V; // 0 = bottom mandible floor .. 1 = inside ventral tongue core
      const cy = THREE.MathUtils.lerp(botY, topY, tv);
      const cz = THREE.MathUtils.lerp(botZ, topZ, tv);

      // Gentle hourglass muscular stem tapering neatly at both ends (zero protruding flaps!)
      const env = Math.sin(tv * Math.PI);
      const radX = (0.095 + 0.032 * env) * (0.45 + 0.55 * Math.pow(env, 0.35));
      const radZ = (0.145 + 0.035 * env) * (0.45 + 0.55 * Math.pow(env, 0.35));

      for (let iu = 0; iu <= STEM_U; iu++) {
        const theta = (iu / STEM_U) * Math.PI * 2.0;
        const x = Math.cos(theta) * radX;
        const z = cz + Math.sin(theta) * radZ;

        const idx = (iv * (STEM_U + 1) + iu) * 3;
        fArr[idx] = x;
        fArr[idx + 1] = cy;
        fArr[idx + 2] = z;
      }
    }

    fAttr.needsUpdate = true;
    this.floorGeometry.computeVertexNormals();
  }
}
