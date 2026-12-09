import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  applySubsurfaceScattering,
  applySolidCutInterior,
  createTongueTextures,
  createTongueMuscleCapTexture,
} from './TextureGenerator.js';

/**
 * TongueMesh — Real 1:1 BodyParts3D Human MRI Tongue (Loop-Subdivided 8,384 tris GLB)
 *              with 6-Bone GPU Skeletal Skinning (THREE.SkinnedMesh) + 4 Anatomical Morph Targets
 *              + GPU WebGL2 Stencil Solid Cross-Section Cap (Depan / Coronal & Deep Sagittal)
 *
 * Source: BodyParts3D CC BY-SA 2.1 MRI human tongue (`public/models/tongue_1to1.glb`),
 *         registered 1:1 (0.000 mm error) via shared hyoid-bone & epiglottis landmarks.
 *
 * View Behavior:
 *  - Samping (default midline cutaway): renders the FULL sculpted 3D MRI tongue intact inside
 *    the oral cavity so all natural human tongue contours, dorsal papillae & apex articulation shine.
 *  - Depan (Coronal cutaway) or deep Sagittal slice: cleanly cross-sections the SkinnedMesh
 *    with a GPU-synchronized WebGL2 Stencil Solid Cap!
 */

// 7 anatomical tongue bones in 1:1 MRI rest coordinates:
//   0..5 = longitudinal dorsal/body/tip spine
//   6    = ventral floor-of-mouth anchor locked 1:1 to VocalTract's jawPivot (0, 0.65, -0.38)!
const BONE_REST = [
  { name: 'tongue_root', y: -0.25, z: -0.14 },        // 0: Vallecula / pharyngeal root
  { name: 'tongue_back', y: -0.02, z: -0.03 },        // 1: Aqshal Lisan (velar/posterior dorsum)
  { name: 'tongue_mid', y: 0.02, z: 0.16 },           // 2: Wasathul Lisan (mid oral dorsum)
  { name: 'tongue_blade', y: 0.01, z: 0.36 },         // 3: Lamina / anterior blade
  { name: 'tongue_subtip', y: 0.00, z: 0.52 },        // 4: Sub-apical flexible ribbon
  { name: 'tongue_tip', y: -0.01, z: 0.64 },          // 5: Tharful Lisan (spatulate human apex)
  { name: 'tongue_floor_anchor', y: -0.24, z: 0.24 }, // 6: Genioglossus/mylohyoid floor weld (jaw-locked!)
];

const SPINE_COUNT = 6;
const BONE_Z = BONE_REST.slice(0, SPINE_COUNT).map((b) => b.z);
const JAW_PIVOT_Y = 0.65;
const JAW_PIVOT_Z = -0.38;

export class TongueMesh {
  constructor(parentGroup) {
    this.group = new THREE.Group();
    parentGroup.add(this.group);

    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 10.0);
    this._cutState = {
      enabled: false,
      normal: new THREE.Vector3(-1, 0, 0),
      constant: 10.0,
      axis: 'sagittal',
      headOffsetY: 0.16,
    };

    const { map, normalMap, roughnessMap } = createTongueTextures();
    this._capTextures = createTongueMuscleCapTexture();

    this.material = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          map,
          normalMap,
          normalScale: new THREE.Vector2(1.0, 1.0),
          roughnessMap,
          color: new THREE.Color('#ffffff'),
          roughness: 1.0, // Driven by zoned roughnessMap (velvety matte papillary dorsum vs slick ventral)
          metalness: 0.0,
          clearcoat: 0.28,
          clearcoatRoughness: 0.56,
          clearcoatRoughnessMap: roughnessMap,
          sheen: 0.26,
          sheenRoughness: 0.68,
          sheenColor: new THREE.Color('#f7cfd8'),
          clippingPlanes: [this.clipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#b8223c', intensity: 0.44, power: 2.2, wrap: 0.48 }
      ),
      { tint: '#963448', mixFactor: 0.52, darken: 0.74 }
    );

    this.rigRoot = new THREE.Group();
    this.group.add(this.rigRoot);

    this.bones = [];
    this.skeleton = null;
    this.mesh = null;
    this.stencilGroup = null;
    this.stencilMeshes = [];
    this.capPlane = null;
    this.capMat = null;
    this._ready = false;

    this._lastSig = null;
    this._pendingPose = {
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
    };

    this._loadMRITongueGLB();
  }

  _loadMRITongueGLB() {
    const loader = new GLTFLoader();
    loader.load(
      './models/tongue_1to1.glb?v=5',
      (gltf) => {
        let srcGeo = null;
        gltf.scene.traverse((child) => {
          if (child.isMesh && !srcGeo) {
            srcGeo = child.geometry.clone();
          }
        });
        if (!srcGeo) {
          console.error('TongueMesh: no mesh found in tongue_1to1.glb');
          return;
        }
        this._buildRiggedMRITongue(srcGeo);
      },
      undefined,
      (err) => {
        console.error('TongueMesh: failed to load ./models/tongue_1to1.glb', err);
      }
    );
  }

  /**
   * Builds the 6-bone GPU SkinnedMesh + 4 anatomical morph targets + WebGL2 stencil solid cap
   * directly on the real 1:1 BodyParts3D MRI tongue geometry.
   */
  _buildRiggedMRITongue(geometry) {
    const posAttr = geometry.attributes.position;
    const vCount = posAttr.count;

    // 1. Compute smooth Gaussian/cubic 4-bone skin weights per vertex
    const skinIndices = new Uint16Array(vCount * 4);
    const skinWeights = new Float32Array(vCount * 4);

    // 4 anatomical morph targets (position deltas relative to rest pose)
    const morphGroove = new Float32Array(vCount * 3);
    const morphSideLift = new Float32Array(vCount * 3);
    const morphCurl = new Float32Array(vCount * 3);
    const morphFlatten = new Float32Array(vCount * 3);

    const sigma = 0.145; // Smooth longitudinal blend width across bone stations

    for (let i = 0; i < vCount; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);

      // Compute Gaussian affinity to each of the 6 dorsal/longitudinal spine bones
      const rawW = new Array(BONE_REST.length).fill(0);
      for (let b = 0; b < SPINE_COUNT; b++) {
        const dz = z - BONE_Z[b];
        const dy = b === 0 ? (y - BONE_REST[0].y) * 0.65 : 0;
        rawW[b] = Math.exp(-(dz * dz + dy * dy) / (2.0 * sigma * sigma));
      }

      // Gently anchor the UNIFORM ventral bottom across X to Bone 6 (tongue_floor_anchor)
      // (uniform across X prevents any central V-beak from poking through floor_of_mouth in Depan slice!)
      const floorZEnv =
        THREE.MathUtils.smoothstep(z, -0.06, 0.06) *
        (1.0 - THREE.MathUtils.smoothstep(z, 0.30, 0.44));
      const floorYEnv = THREE.MathUtils.smoothstep(-y, 0.08, 0.18);
      const floorAnchor = floorZEnv * floorYEnv;

      if (floorAnchor > 0.001) {
        // Gentle 58% max floor coupling so the tongue rests cleanly on floor_of_mouth
        // without tearing downward into a point when the dorsal arch lifts on Dhad/Qaf!
        const spineSum = rawW[0] + rawW[1] + rawW[2] + rawW[3] + rawW[4] + rawW[5];
        const targetFloorFrac = Math.min(0.58, floorAnchor * 0.58);
        const scaleSpine = 1.0 - targetFloorFrac;
        for (let b = 0; b < SPINE_COUNT; b++) rawW[b] *= scaleSpine;
        rawW[6] = spineSum * targetFloorFrac;
      }

      // Pick top 4 weights & normalize strictly to 1.0
      const order = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => rawW[b] - rawW[a]);
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += rawW[order[k]];
      if (sum < 1e-8) {
        skinIndices[i * 4] = 0;
        skinWeights[i * 4] = 1.0;
      } else {
        for (let k = 0; k < 4; k++) {
          skinIndices[i * 4 + k] = order[k];
          skinWeights[i * 4 + k] = rawW[order[k]] / sum;
        }
      }

      // --- Morph 0: Sibilant Dorsal Groove (Sin, Shad, Zay) ---
      const dorsalEnv = THREE.MathUtils.smoothstep(y, -0.02, 0.12);
      const zGrooveEnv =
        THREE.MathUtils.smoothstep(z, 0.04, 0.22) *
        (1.0 - THREE.MathUtils.smoothstep(z, 0.56, 0.66));
      if (dorsalEnv > 0.01 && zGrooveEnv > 0.01) {
        const centerDip = Math.exp(-Math.pow(x / 0.075, 2.0));
        const rimLift =
          Math.exp(-Math.pow((Math.abs(x) - 0.145) / 0.060, 2.0)) * 0.26;
        morphGroove[i * 3 + 1] = (-0.068 * centerDip + 0.022 * rimLift) * dorsalEnv * zGrooveEnv;
      }

      // --- Morph 1: Lateral Margin Lift & Spread (Dhad / Hafatul Lisan, Lam) ---
      // Strictly affects ONLY the upper dorsal lateral margin (y > 0.00) so the lower tongue stays
      // 100% cleanly INSIDE the lower teeth & gums while the upper edge kisses the inner upper molars!
      const zSideEnv =
        THREE.MathUtils.smoothstep(z, -0.02, 0.14) *
        (1.0 - THREE.MathUtils.smoothstep(z, 0.42, 0.58));
      const absX = Math.abs(x);
      if (absX > 0.10 && y > -0.01 && zSideEnv > 0.01) {
        const edgeW = THREE.MathUtils.smoothstep(absX, 0.10, 0.22);
        const upperW = THREE.MathUtils.smoothstep(y, -0.01, 0.10);
        morphSideLift[i * 3] = Math.sign(x) * 0.048 * edgeW * upperW * zSideEnv;
        morphSideLift[i * 3 + 1] = 0.072 * edgeW * upperW * zSideEnv;
      }

      // --- Morph 2: Apical Upward Curl (Ra' trill) ---
      if (z > 0.50) {
        const tipT = THREE.MathUtils.smoothstep(z, 0.50, 0.66);
        morphCurl[i * 3 + 1] = 0.042 * tipT * tipT;
        morphCurl[i * 3 + 2] = -0.028 * tipT * tipT;
      }

      // --- Morph 3: Al-Jauf Open-Mouth Dorsal Relax / Flatten (Alif) ---
      const flatZ =
        THREE.MathUtils.smoothstep(z, -0.08, 0.10) *
        (1.0 - THREE.MathUtils.smoothstep(z, 0.48, 0.66));
      if (y > -0.08 && flatZ > 0.01) {
        const domeW = THREE.MathUtils.smoothstep(y, -0.08, 0.16);
        morphFlatten[i * 3 + 1] = -0.085 * domeW * flatZ;
      }
    }

    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

    geometry.morphAttributes.position = [
      new THREE.Float32BufferAttribute(morphGroove, 3),
      new THREE.Float32BufferAttribute(morphSideLift, 3),
      new THREE.Float32BufferAttribute(morphCurl, 3),
      new THREE.Float32BufferAttribute(morphFlatten, 3),
    ];
    geometry.morphTargetsRelative = true;
    geometry.computeBoundingSphere();

    // 2. Create 6 independent control bones under rigRoot (zero unwanted chain drift!)
    this.bones = BONE_REST.map((cfg) => {
      const bone = new THREE.Bone();
      bone.name = cfg.name;
      bone.position.set(0, cfg.y, cfg.z);
      this.rigRoot.add(bone);
      return bone;
    });

    // 3. Create main GPU SkinnedMesh and attach to rigRoot BEFORE computing world matrices & bind()!
    // (Prevents headGroup.position.y = +0.16 from introducing a -0.16 bindMatrix offset!)
    this.mesh = new THREE.SkinnedMesh(geometry, this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.rigRoot.add(this.mesh);

    // Ensure parent chain world matrices (including headGroup.position.y = +0.16) are fully synced before bind!
    if (this.group.parent) {
      this.group.parent.updateMatrixWorld(true);
    } else {
      this.rigRoot.updateMatrixWorld(true);
    }

    this.skeleton = new THREE.Skeleton(this.bones);
    this.mesh.bind(this.skeleton, this.mesh.matrixWorld);
    this.mesh.updateMorphTargets();

    // 4. GPU-Synchronized WebGL2 Stencil Solid Cross-Section Cap (runs at renderOrder 9->10)
    this._setupStencilCap(geometry);

    this._ready = true;
    this._lastSig = null;

    // Re-apply active cut plane and pending letter pose immediately
    this.setCutPlane(
      this._cutState.enabled,
      this._cutState.normal,
      this._cutState.constant,
      this._cutState.axis,
      this._cutState.headOffsetY
    );
    this.updatePose(this._pendingPose, 0, 0);
  }

  _setupStencilCap(geometry) {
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

    const backMesh = new THREE.SkinnedMesh(geometry, backMat);
    const frontMesh = new THREE.SkinnedMesh(geometry, frontMat);
    backMesh.frustumCulled = false;
    frontMesh.frustumCulled = false;
    backMesh.renderOrder = 9;
    frontMesh.renderOrder = 9;

    this.stencilMeshes = [backMesh, frontMesh];
    this.stencilGroup.add(backMesh, frontMesh);
    this.rigRoot.add(this.stencilGroup);
    this.stencilGroup.updateMatrixWorld(true);

    backMesh.bind(this.skeleton, backMesh.matrixWorld);
    frontMesh.bind(this.skeleton, frontMesh.matrixWorld);
    backMesh.updateMorphTargets();
    frontMesh.updateMorphTargets();
    this.stencilGroup.visible = false;

    this.capMat = new THREE.MeshStandardMaterial({
      map: this._capTextures.coronal.map,
      normalMap: this._capTextures.coronal.normalMap,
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
    this.capPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), this.capMat);
    this.capPlane.renderOrder = 10;
    this.capPlane.visible = false;
    this.group.add(this.capPlane);
  }

  /**
   * Synchronizes multi-axis slicing on the real MRI tongue:
   * - Samping (Sagittal midline): keeps the FULL 3D sculpted BodyParts3D MRI tongue intact so
   *   its real organic anatomy, papillae & tip articulation are unobstructed!
   * - Depan (Coronal) or deep Sagittal slice: cleanly cross-sections the SkinnedMesh with a solid stencil cap.
   */
  setCutPlane(enabled, normal, constant, axis = 'sagittal', headOffsetY = 0.16) {
    this._cutState.enabled = enabled;
    this._cutState.normal.copy(normal);
    this._cutState.constant = constant;
    this._cutState.axis = axis;
    this._cutState.headOffsetY = headOffsetY;

    const sliceTongue = enabled && (axis !== 'sagittal' || constant < 0.02);

    if (!sliceTongue) {
      this.clipPlane.set(normal, 10.0);
      if (this.stencilGroup) this.stencilGroup.visible = false;
      if (this.capPlane) this.capPlane.visible = false;
      return;
    }

    this.clipPlane.set(normal, constant);
    if (!this._ready || !this.capPlane) return;

    this.stencilGroup.visible = true;
    this.capPlane.visible = true;

    const texSet = axis === 'coronal' ? this._capTextures.coronal : this._capTextures.sagittal;
    if (this.capMat.map !== texSet.map) {
      this.capMat.map = texSet.map;
      this.capMat.normalMap = texSet.normalMap;
      this.capMat.needsUpdate = true;
    }

    const capNormal = normal.clone().negate().normalize();
    this.capPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), capNormal);

    const refWorld = new THREE.Vector3(0, headOffsetY - 0.04, 0.18);
    const coplanarWorld = new THREE.Vector3();
    this.clipPlane.projectPoint(refWorld, coplanarWorld);
    coplanarWorld.addScaledVector(normal, 0.0006);
    this.capPlane.position.set(coplanarWorld.x, coplanarWorld.y - headOffsetY, coplanarWorld.z);
  }

  setVisible(flag) {
    this.group.visible = flag;
  }

  updatePose(pose, time = 0, audioLevel = 0) {
    this._pendingPose = pose;

    // Gentle living micro-breathing transform
    this.group.position.y = Math.sin(time * 1.8) * 0.0018;

    if (!this._ready) return false;

    const trill =
      pose.curl > 0.5 ? Math.sin(time * 28.0) * 0.012 * (0.35 + audioLevel * 1.2) : 0;

    // Dirty-check: skip skeleton & morph updates when idle!
    const q = (v) => Math.round((v || 0) * 1500);
    const sig = `${q(pose.tipY)}|${q(pose.tipZ)}|${q(pose.bladeY)}|${q(pose.midY)}|${q(pose.backY)}|${q(pose.backZ)}|${q(pose.sideLift)}|${q(pose.curl)}|${q(pose.groove)}|${q(pose.jawOpen)}|${q(pose.throatPinch)}|${pose.throatZone}|${q(trill)}|${q(audioLevel)}`;
    if (sig === this._lastSig) return false;
    this._lastSig = sig;

    const openDrop = (pose.jawOpen - 0.06) * 0.16;
    const backZ = pose.backZ || 0;
    const tipZ = pose.tipZ || 0;
    const throatRetract = pose.throatZone === 1 ? (pose.throatPinch || 0) : 0;

    // Soft-tissue palate ceiling guards (prevents bone overshoot through hard/soft palate at peak rtMRI seal!)
    const softCap = (val, maxVal) => {
      if (val <= maxVal - 0.025) return val;
      const pen = val - (maxVal - 0.025);
      return maxVal - 0.025 + (0.025 * pen) / (0.025 + pen);
    };

    // Target displacements for the 6 MRI spine bones (calibrated 1:1 from closed-jaw BodyParts3D MRI rest pose)
    const offsets = [
      // 0: Root (vallecula / floor anchor)
      {
        dy: -openDrop * 0.14 + pose.backY * 0.14,
        dz: -throatRetract * 0.078 + backZ * 0.28,
      },
      // 1: Back / Aqshal Lisan (velar & uvular closure on Qaf / Kaf / Kha / Ghain)
      {
        dy: softCap(-0.020 + pose.backY * 0.80 - openDrop * 0.18, 0.145),
        dz: backZ * 0.72 - throatRetract * 0.072,
      },
      // 2: Mid / Wasathul Lisan (hard palate arch on Jim / Syin / Ya, relaxed floor on Alif)
      {
        dy: softCap(-0.052 + pose.midY * 0.68 - openDrop * 0.42, 0.115),
        dz: backZ * 0.26,
      },
      // 3: Blade / Lamina
      {
        dy: softCap(-0.052 + pose.bladeY * 0.66 - openDrop * 0.46 + trill * 0.35, 0.120),
        dz: tipZ * 0.26,
      },
      // 4: Sub-tip flexible anterior ribbon
      {
        dy: softCap(-0.036 + pose.tipY * 0.64 + pose.bladeY * 0.18 - openDrop * 0.42 + trill * 0.75, 0.145),
        dz: -0.014 + tipZ * 0.48 - pose.curl * 0.015,
      },
      // 5: Tip / Tharful Lisan (alveolar ridge on Ta/Dal/Tha/Nun/Lam/Ra, interdental on Tsa/Dzal/Zha)
      {
        dy: softCap(-0.022 + pose.tipY * 0.82 + pose.curl * 0.032 - openDrop * 0.34 + trill, 0.175),
        dz: -0.026 + tipZ * 0.60 - pose.curl * 0.022,
      },
    ];

    // Apply positions to the 6 longitudinal spine bones
    for (let b = 0; b < SPINE_COUNT; b++) {
      this.bones[b].position.set(
        0,
        BONE_REST[b].y + offsets[b].dy,
        BONE_REST[b].z + offsets[b].dz
      );
    }

    // Compute smooth organic pitch rotation (X-axis) along the 6 spine bones for natural bending!
    for (let b = 0; b < SPINE_COUNT; b++) {
      const prev = Math.max(0, b - 1);
      const next = Math.min(SPINE_COUNT - 1, b + 1);
      const restDY = BONE_REST[next].y - BONE_REST[prev].y;
      const restDZ = BONE_REST[next].z - BONE_REST[prev].z;
      const curDY = this.bones[next].position.y - this.bones[prev].position.y;
      const curDZ = this.bones[next].position.z - this.bones[prev].position.z;

      const restAngle = Math.atan2(restDY, restDZ);
      const curAngle = Math.atan2(curDY, curDZ);
      // Negative X rotation lifts +Z (front) upward in Three.js right-handed coordinates!
      const deltaPitch = THREE.MathUtils.clamp(-(curAngle - restAngle) * 0.58, -0.36, 0.36);
      this.bones[b].rotation.set(deltaPitch, 0, 0);
    }

    // Lock Bone 6 (tongue_floor_anchor) 1:1 to VocalTract's jawPivot rotation so the MRI tongue's
    // ventral base remains seamlessly welded to floor_of_mouth across every jaw opening & letter!
    const jawAngle = (pose.jawOpen + audioLevel * 0.10) * 0.25;
    const ry = BONE_REST[6].y - JAW_PIVOT_Y;
    const rz = BONE_REST[6].z - JAW_PIVOT_Z;
    const cosJ = Math.cos(jawAngle);
    const sinJ = Math.sin(jawAngle);
    const floorY = JAW_PIVOT_Y + ry * cosJ - rz * sinJ + 0.008; // Seats cleanly ON TOP of floor_of_mouth (never pokes below mandible!)
    const floorZ = JAW_PIVOT_Z + ry * sinJ + rz * cosJ;
    this.bones[6].position.set(0, floorY, floorZ);
    this.bones[6].rotation.set(jawAngle, 0, 0);

    // Drive the 4 GPU morph targets identically on the main SkinnedMesh & stencil cap SkinnedMeshes
    const flattenAmt = THREE.MathUtils.clamp((-pose.midY - 0.04) * 5.2 + Math.max(0, pose.jawOpen - 0.34) * 1.4, 0, 1);
    const morphVals = [
      THREE.MathUtils.clamp(pose.groove || 0, 0, 1),
      THREE.MathUtils.clamp(pose.sideLift || 0, 0, 1),
      THREE.MathUtils.clamp(pose.curl || 0, 0, 1),
      flattenAmt,
    ];

    const applyMorphs = (m) => {
      if (!m?.morphTargetInfluences) return;
      for (let k = 0; k < morphVals.length; k++) {
        m.morphTargetInfluences[k] = morphVals[k];
      }
    };
    applyMorphs(this.mesh);
    this.stencilMeshes.forEach(applyMorphs);

    return true;
  }
}
