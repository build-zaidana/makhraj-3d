import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  applySubsurfaceScattering,
  applySolidCutInterior,
  createBoneTextures,
  createMuscleTextures,
  createPalateTextures,
} from './TextureGenerator.js';

/**
 * VocalTract — 1:1 MRI-Registered Makharijul Huruf Anatomy Atlas (BodyParts3D / OrganUI, CC BY-SA 2.1)
 *
 * Loads 54 curated 1:1 MRI speech organs (`anatomy_head_1to1.glb`) with:
 *   1. Volumetric, dynamically moving Hard-to-Soft Palate & Velum (seals nasal passage on oral letters,
 *      drops visibly to open Al-Khaisyum velopharyngeal port during Ghunnah ن / م!)
 *   2. Real Stencil-Buffer Solid Cross-Section Cap on the articulating mandible + solid interior shading
 *      on clipped bone, gums & trachea (eliminates hollow-shell look!)
 *   3. Real Glottal Vocal-Fold Adduction & Abduction (closes tightly on ء Hamzah, opens wide on ه Ha!)
 *   4. Physical Pharyngeal Wall Constriction (middle constrictor contracts on ع/ح, superior on خ/غ!)
 */

const PALATE_SEG_Z = 18;
const PALATE_SEG_X = 12;

export class VocalTract {
  constructor(parentGroup, loadingManager = undefined) {
    this.group = new THREE.Group();
    this.loadingManager = loadingManager;
    parentGroup.add(this.group);

    this.sagittalClipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.08);
    this.bottomClipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1.06);
    this.cutawayEnabled = true;

    this.layers = {
      jaw: new THREE.Group(),
      nasal: new THREE.Group(),
      pharynx: new THREE.Group(),
    };
    this.group.add(this.layers.jaw, this.layers.nasal, this.layers.pharynx);

    // Exact 1:1 MRI TMJ condyle hinge pivot
    this.jawPivot = new THREE.Group();
    this.jawPivot.position.set(0, 0.65, -0.38);
    this.layers.jaw.add(this.jawPivot);

    // Dynamic anatomical animation references
    this.epiglottisPivot = null;
    this.uvulaPivot = null;
    this.vocalFoldEntries = []; // { mesh, basePos }
    this.pharynxUpperMeshes = [];
    this.pharynxMidMeshes = [];
    this.pharynxZoneMats = { upper: null, mid: null, lower: null };

    // Volumetric dynamic palate-velum state
    this.velumOpenState = 0.0; // 0 = lifted (oral seal), 1 = dropped (Ghunnah nasal port open!)
    this.palateGeo = null;
    this._palateOralCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.165, 0.615),
      new THREE.Vector3(0, 0.245, 0.46),
      new THREE.Vector3(0, 0.295, 0.24),
      new THREE.Vector3(0, 0.295, 0.00),
      new THREE.Vector3(0, 0.265, -0.17),
      new THREE.Vector3(0, 0.215, -0.295),
    ]);

    // Grouped WebGL2 Stencil Solid Cross-Section Caps (bones, cartilage/trachea, pink mucosa/gums/palate/floor, teeth!)
    this.stencilGroups = [];
    this.stencilCapPlanes = [];
    this._stencilPasses = {};

    this._initMaterials();
    this._initStencilCapPasses();
    this._buildDynamicPalateVelum();
    this._loadUnifiedAnatomyGLB();
  }

  _initMaterials() {
    const boneTex = createBoneTextures();
    const muscleTex = createMuscleTextures();
    const palateTex = createPalateTextures();

    const makeToothMat = (clipped) => {
      const mat = applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: '#eee8db',
          roughness: 0.17,
          metalness: 0.0,
          clearcoat: 0.94,
          clearcoatRoughness: 0.12,
          ior: 1.56,
          clippingPlanes: clipped ? [this.sagittalClipPlane] : [],
          clipShadows: clipped,
          side: clipped ? THREE.DoubleSide : THREE.FrontSide,
        }),
        { color: '#f5dec0', intensity: 0.22, power: 2.8, wrap: 0.35 }
      );
      return clipped
        ? applySolidCutInterior(mat, { tint: '#dcd3c0', mixFactor: 0.55, darken: 0.78 })
        : mat;
    };

    const gumMat = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: '#d47488',
          roughness: 0.34,
          clearcoat: 0.68,
          clearcoatRoughness: 0.22,
          sheen: 0.35,
          sheenColor: new THREE.Color('#ffdce5'),
          clippingPlanes: [this.sagittalClipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#c82d46', intensity: 0.42, power: 2.3, wrap: 0.45 }
      ),
      { tint: '#a64557', mixFactor: 0.46, darken: 0.72 }
    );

    const boneSolidClipped = applySolidCutInterior(
      new THREE.MeshPhysicalMaterial({
        color: '#d8cfc0',
        normalMap: boneTex.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughness: 0.56,
        metalness: 0.01,
        clearcoat: 0.08,
        clippingPlanes: [this.sagittalClipPlane, this.bottomClipPlane],
        clipShadows: true,
        side: THREE.DoubleSide,
      }),
      { tint: '#bcae98', mixFactor: 0.55, darken: 0.68 }
    );

    // Optimized lightweight StandardMaterial for the 85k-tri background pharyngeal constrictors
    // (preserves rich striated normalMap + solid cut interior shading at ~3x lower GPU cost!)
    const makePharynxMuscle = () =>
      applySolidCutInterior(
        new THREE.MeshStandardMaterial({
          map: muscleTex.map,
          normalMap: muscleTex.normalMap,
          normalScale: new THREE.Vector2(0.65, 0.65),
          color: '#b85b6c',
          emissive: new THREE.Color('#ffffff'),
          emissiveIntensity: 0.0,
          roughness: 0.46,
          metalness: 0.0,
          clippingPlanes: [this.sagittalClipPlane, this.bottomClipPlane],
          side: THREE.DoubleSide,
        }),
        { tint: '#7f3342', mixFactor: 0.44, darken: 0.65 }
      );

    this.pharynxZoneMats.upper = makePharynxMuscle();
    this.pharynxZoneMats.mid = makePharynxMuscle();
    this.pharynxZoneMats.lower = makePharynxMuscle();

    const uvulaMat = applySubsurfaceScattering(
      new THREE.MeshPhysicalMaterial({
        color: '#d67488',
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 0.02,
        roughness: 0.32,
        clearcoat: 0.70,
        clearcoatRoughness: 0.22,
        clippingPlanes: [this.sagittalClipPlane],
        side: THREE.DoubleSide,
      }),
      { color: '#c42b44', intensity: 0.45, power: 2.2, wrap: 0.45 }
    );

    const palateMucosa = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          map: palateTex.map,
          normalMap: palateTex.normalMap,
          normalScale: new THREE.Vector2(0.70, 0.70),
          color: '#dd8e9e',
          roughness: 0.44,
          clearcoat: 0.26,
          clearcoatRoughness: 0.36,
          sheen: 0.24,
          sheenColor: new THREE.Color('#ffe0e8'),
          clippingPlanes: [this.sagittalClipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#bf3048', intensity: 0.35, power: 2.4, wrap: 0.4 }
      ),
      { tint: '#b25b6d', mixFactor: 0.50, darken: 0.74 }
    );

    const nasalCavityMat = new THREE.MeshStandardMaterial({
      color: '#b8b8b8',
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.05,
      roughness: 0.32,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      clippingPlanes: [this.sagittalClipPlane],
      side: THREE.DoubleSide,
    });

    const nasalTurbinateMat = new THREE.MeshStandardMaterial({
      color: '#c98896',
      roughness: 0.44,
      clippingPlanes: [this.sagittalClipPlane],
      side: THREE.DoubleSide,
    });

    const nasalCartilageMat = new THREE.MeshStandardMaterial({
      color: '#d4d4d4',
      roughness: 0.38,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      clippingPlanes: [this.sagittalClipPlane],
      side: THREE.DoubleSide,
    });

    const larynxCartilageMat = new THREE.MeshStandardMaterial({
      color: '#d6d8de',
      roughness: 0.36,
      transparent: true,
      opacity: 0.50,
      clippingPlanes: [this.sagittalClipPlane, this.bottomClipPlane],
      side: THREE.DoubleSide,
    });

    const tracheaMat = applySolidCutInterior(
      new THREE.MeshStandardMaterial({
        color: '#d8d9de',
        normalMap: boneTex.normalMap,
        normalScale: new THREE.Vector2(0.25, 0.25),
        roughness: 0.42,
        clippingPlanes: [this.sagittalClipPlane, this.bottomClipPlane],
        side: THREE.DoubleSide,
      }),
      { tint: '#b6b8bf', mixFactor: 0.48, darken: 0.72 }
    );

    const epiglottisMat = applySubsurfaceScattering(
      new THREE.MeshPhysicalMaterial({
        color: '#df95a4',
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 0.04,
        roughness: 0.34,
        clearcoat: 0.56,
        clippingPlanes: [this.sagittalClipPlane],
        side: THREE.DoubleSide,
      }),
      { color: '#c4324c', intensity: 0.42, power: 2.3, wrap: 0.45 }
    );

    const vocalFoldsMat = new THREE.MeshStandardMaterial({
      color: '#f8f5f2',
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.14,
      roughness: 0.26,
      clippingPlanes: [this.sagittalClipPlane],
      side: THREE.DoubleSide,
    });

    this.materials = {
      toothSolid: makeToothMat(false),
      toothClipped: makeToothMat(true),
      gum: gumMat,
      boneClipped: boneSolidClipped,
      uvula: uvulaMat,
      palateMucosa,
      nasalCavity: nasalCavityMat,
      nasalTurbinate: nasalTurbinateMat,
      nasalCartilage: nasalCartilageMat,
      larynxCartilage: larynxCartilageMat,
      trachea: tracheaMat,
      epiglottis: epiglottisMat,
      vocalFolds: vocalFoldsMat,
    };
  }

  /**
   * Builds a CLOSED, VOLUMETRIC 3D Hard-to-Soft Palate & Velum cushion (bottom oral surface
   * + top nasal floor + solid anterior/posterior edge closures) whose rear velum dynamically
   * rises to seal the nasopharynx on oral letters and drops to open Al-Khaisyum on Ghunnah (ن/م)!
   */
  _buildDynamicPalateVelum() {
    const ringCount = (PALATE_SEG_X + 1) * 2; // bottom row (0..segX) + top row (segX+1..2*segX+1)
    const vertCount = (PALATE_SEG_Z + 1) * ringCount;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices = [];

    for (let iz = 0; iz <= PALATE_SEG_Z; iz++) {
      const tz = iz / PALATE_SEG_Z;
      for (let ix = 0; ix <= PALATE_SEG_X; ix++) {
        const tx = ix / PALATE_SEG_X;
        const botIdx = iz * ringCount + ix;
        const topIdx = iz * ringCount + (PALATE_SEG_X + 1 + ix);
        uvs[botIdx * 2] = tx;
        uvs[botIdx * 2 + 1] = tz;
        uvs[topIdx * 2] = tx;
        uvs[topIdx * 2 + 1] = tz;
      }
    }

    // Bottom oral surface (outward -Y) & Top nasal surface (outward +Y)
    const off = PALATE_SEG_X + 1;
    for (let iz = 0; iz < PALATE_SEG_Z; iz++) {
      for (let ix = 0; ix < PALATE_SEG_X; ix++) {
        const bA = iz * ringCount + ix;
        const bB = (iz + 1) * ringCount + ix;
        const bC = (iz + 1) * ringCount + (ix + 1);
        const bD = iz * ringCount + (ix + 1);
        // Bottom oral surface (outward normal -Y)
        indices.push(bA, bB, bD, bB, bC, bD);

        // Top nasal surface (outward normal +Y)
        const tA = bA + off;
        const tB = bB + off;
        const tC = bC + off;
        const tD = bD + off;
        indices.push(tA, tD, tB, tB, tD, tC);
      }

      // Close left (-X outward) & right (+X outward) lateral borders
      const lB0 = iz * ringCount;
      const lB1 = (iz + 1) * ringCount;
      const lT0 = lB0 + off;
      const lT1 = lB1 + off;
      indices.push(lT0, lT1, lB0, lT1, lB1, lB0);

      const rB0 = iz * ringCount + PALATE_SEG_X;
      const rB1 = (iz + 1) * ringCount + PALATE_SEG_X;
      const rT0 = rB0 + off;
      const rT1 = rB1 + off;
      indices.push(rT0, rB0, rT1, rT1, rB0, rB1);
    }

    // Close anterior alveolar edge (+Z outward, iz = 0) & posterior velar edge (-Z outward, iz = PALATE_SEG_Z)
    for (let ix = 0; ix < PALATE_SEG_X; ix++) {
      const fB0 = ix;
      const fB1 = ix + 1;
      const fT0 = fB0 + off;
      const fT1 = fB1 + off;
      indices.push(fT0, fB0, fT1, fT1, fB0, fB1);

      const pBase = PALATE_SEG_Z * ringCount;
      const pB0 = pBase + ix;
      const pB1 = pBase + ix + 1;
      const pT0 = pB0 + off;
      const pT1 = pB1 + off;
      indices.push(pT0, pT1, pB0, pT1, pB1, pB0);
    }

    this.palateGeo = new THREE.BufferGeometry();
    this.palateGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.palateGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.palateGeo.setIndex(indices);

    this._updatePalateVelum(0.0);

    const palateMesh = new THREE.Mesh(this.palateGeo, this.materials.palateMucosa);
    palateMesh.castShadow = true;
    palateMesh.receiveShadow = true;
    this.layers.pharynx.add(palateMesh);
    this._registerStencilSolid(palateMesh, 'mucosa', this.layers.pharynx);
  }

  /**
   * Deforms the volumetric soft palate / velum smoothly:
   *  velumOpen = 0.0 -> Rear velum elevated & touching nasopharyngeal wall (oral seal)
   *  velumOpen = 1.0 -> Rear velum dropped downward & forward (opens Al-Khaisyum for Ghunnah!)
   */
  _updatePalateVelum(velumOpen) {
    if (!this.palateGeo) return;
    const posAttr = this.palateGeo.attributes.position;
    const arr = posAttr.array;
    const ringCount = (PALATE_SEG_X + 1) * 2;
    const pt = new THREE.Vector3();

    for (let iz = 0; iz <= PALATE_SEG_Z; iz++) {
      const tz = iz / PALATE_SEG_Z;
      this._palateOralCurve.getPoint(tz, pt);

      // Mobile soft palate / velum zone begins smoothly behind the hard/soft junction (tz > 0.56)
      const mobile = THREE.MathUtils.smoothstep(tz, 0.54, 1.0);
      // At velumOpen=0 (oral): lift rear velum cleanly to kiss nasopharyngeal wall (Z ≈ -0.315, zero wall crash!)
      // At velumOpen=1 (Ghunnah ن/م): drop velum cleanly (-0.048 Y, +0.040 Z) to open nasal port!
      const velumDY = mobile * THREE.MathUtils.lerp(0.024, -0.048, velumOpen);
      const velumDZ = mobile * THREE.MathUtils.lerp(-0.020, 0.040, velumOpen);

      const centerY = pt.y + velumDY;
      const centerZ = pt.z + velumDZ;

      const halfSpan = 0.29 * Math.sin(0.28 + tz * 2.48) + 0.055;
      // Fleshy anatomical thickness: thicker muscular velum (~0.062), tapering neatly at alveolar & uvular tips
      const thickness = 0.032 + 0.036 * Math.sin(tz * Math.PI * 0.92);

      for (let ix = 0; ix <= PALATE_SEG_X; ix++) {
        const tx = ix / PALATE_SEG_X;
        const angle = (tx - 0.5) * Math.PI;
        const x = Math.sin(angle) * halfSpan;
        const archDrop = (1.0 - Math.cos(angle)) * 0.12;

        // Bottom oral surface (preserves exact 1:1 calibrated contact heights!)
        const bIdx = (iz * ringCount + ix) * 3;
        arr[bIdx] = x;
        arr[bIdx + 1] = centerY - archDrop;
        arr[bIdx + 2] = centerZ;

        // Top nasal floor surface (smoother, flatter cranial ceiling of palate)
        const tIdx = (iz * ringCount + (PALATE_SEG_X + 1 + ix)) * 3;
        arr[tIdx] = x * 0.96;
        arr[tIdx + 1] = centerY - archDrop * 0.55 + thickness;
        arr[tIdx + 2] = centerZ + mobile * 0.012;
      }
    }

    posAttr.needsUpdate = true;
    this.palateGeo.computeVertexNormals();
  }

  /**
   * Initializes 4 grouped WebGL2 Stencil-Buffer Solid Cross-Section Cap passes so EVERY watertight
   * sliced organ (bones, trachea/cartilage, pink gums/palate/floor/epiglottis/uvula, and all 28 teeth)
   * renders as a solid filled anatomical cross-section from ANY slice direction!
   */
  _initStencilCapPasses() {
    const configs = [
      { key: 'bone', color: '#cfc2ac', roughness: 0.72, order: 1, offset: 0.0018 },
      { key: 'cartilage', color: '#cfd2d8', roughness: 0.56, order: 3, offset: 0.0015 },
      { key: 'mucosa', color: '#c05e72', roughness: 0.50, order: 5, offset: 0.0012 },
      { key: 'teeth', color: '#e6decb', roughness: 0.34, order: 7, offset: 0.0008 },
    ];

    const baseStencilMat = {
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      clippingPlanes: [this.sagittalClipPlane, this.bottomClipPlane],
    };

    configs.forEach((cfg) => {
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

      const capMat = new THREE.MeshStandardMaterial({
        color: cfg.color,
        roughness: cfg.roughness,
        metalness: 0.0,
        clippingPlanes: [this.bottomClipPlane],
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
        side: THREE.DoubleSide,
      });
      const capPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), capMat);
      capPlane.renderOrder = cfg.order + 1;
      capPlane.visible = false;
      this.group.add(capPlane);

      this.stencilCapPlanes.push({ mesh: capPlane, offset: cfg.offset });
      this._stencilPasses[cfg.key] = { backMat, frontMat, order: cfg.order };
    });
  }

  /**
   * Registers a watertight closed mesh into one of the 4 grouped stencil solid-fill passes.
   * Placed inside the exact same parent container (e.g. lowerJawContainer / epiglottisPivot) so
   * articulated organs keep their solid cross-section cap in 1:1 lockstep with motion!
   */
  _registerStencilSolid(mesh, groupKey, parentContainer) {
    const pass = this._stencilPasses[groupKey];
    if (!pass || !mesh?.geometry || !parentContainer) return;

    const grp = new THREE.Group();
    grp.position.copy(mesh.position);
    grp.quaternion.copy(mesh.quaternion);
    grp.scale.copy(mesh.scale);

    const backMesh = new THREE.Mesh(mesh.geometry, pass.backMat);
    const frontMesh = new THREE.Mesh(mesh.geometry, pass.frontMat);
    backMesh.renderOrder = pass.order;
    frontMesh.renderOrder = pass.order;

    grp.add(backMesh, frontMesh);
    grp.visible = this.cutawayEnabled;
    parentContainer.add(grp);
    this.stencilGroups.push(grp);
  }

  _loadUnifiedAnatomyGLB() {
    const loader = new GLTFLoader(this.loadingManager);

    loader.load('./models/anatomy_head_1to1.glb', (gltf) => {
      const meshes = [];
      gltf.scene.traverse((obj) => {
        if (obj.isMesh) meshes.push(obj);
      });

      const lowerJawContainer = new THREE.Group();
      lowerJawContainer.position.set(0, -0.65, 0.38);
      this.jawPivot.add(lowerJawContainer);
      this._buildFloorOfMouth(lowerJawContainer);

      meshes.forEach((mesh) => {
        const rawName = mesh.name || '';
        const [groupName, partName] = rawName.includes('__')
          ? rawName.split('__')
          : ['misc', rawName];
        const part = partName.toLowerCase();

        // Only hero foreground organs (teeth, gums, mandible) cast shadows — skips >130k background shadow tris!
        const isShadowCaster =
          (groupName === 'upper_dental' && !part.includes('palatine')) ||
          groupName === 'lower_jaw';
        mesh.castShadow = isShadowCaster;
        mesh.receiveShadow = true;

        // 1. Upper Dental Arch (Class I orthodontic normalization + root-in-gum containment + solid stencil caps!)
        if (groupName === 'upper_dental') {
          if (part === 'upper-gum') {
            this._normalizeUpperDentalArch(mesh);
            mesh.material = this.materials.gum;
            this.layers.jaw.add(mesh);
            this._registerStencilSolid(mesh, 'mucosa', this.layers.jaw);
          } else if (part.includes('palatine')) {
            // Keep bony palatine plate strictly ABOVE the pink hard palate mucosa (zero bone poking into mouth!)
            this._seatAbovePalate(mesh, 0.368);
            mesh.material = this.materials.boneClipped;
            this.layers.jaw.add(mesh);
            this._registerStencilSolid(mesh, 'bone', this.layers.jaw);
          } else {
            this._normalizeUpperDentalArch(mesh);
            this._containToothRootInGum(mesh, true);
            mesh.material = this.materials.toothClipped;
            this.layers.jaw.add(mesh);
            this._registerStencilSolid(mesh, 'teeth', this.layers.jaw);
          }
          return;
        }

        // 2. Articulated Lower Jaw + Solid Stencil Caps (mandible, lower gum, and all lower teeth!)
        if (groupName === 'lower_jaw') {
          if (part === 'lower-gum') {
            mesh.material = this.materials.gum;
            lowerJawContainer.add(mesh);
            this._registerStencilSolid(mesh, 'mucosa', lowerJawContainer);
          } else if (part === 'mandible') {
            mesh.material = this.materials.boneClipped;
            lowerJawContainer.add(mesh);
            this._registerStencilSolid(mesh, 'bone', lowerJawContainer);
          } else {
            this._containToothRootInGum(mesh, false);
            mesh.material = this.materials.toothClipped;
            lowerJawContainer.add(mesh);
            this._registerStencilSolid(mesh, 'teeth', lowerJawContainer);
          }
          return;
        }

        // 3. Al-Khaisyum / Nasal Cavity
        if (groupName === 'nasal') {
          if (part === 'nasal-cavity' || part === 'nasopharynx') {
            mesh.material = this.materials.nasalCavity;
            mesh.castShadow = false;
            mesh.renderOrder = 4;
            this.layers.nasal.add(mesh);
          } else if (part === 'inferior-conchae') {
            this._seatAbovePalate(mesh, 0.376);
            mesh.material = this.materials.nasalTurbinate;
            mesh.renderOrder = 5;
            this.layers.nasal.add(mesh);
            this._registerStencilSolid(mesh, 'mucosa', this.layers.nasal);
          } else if (part === 'vomer') {
            mesh.material = this.materials.boneClipped;
            this.layers.nasal.add(mesh);
            this._registerStencilSolid(mesh, 'bone', this.layers.nasal);
          } else {
            // Tuck alar/lateral/septal cartilages cleanly inside sculpted outer nose (zero nostril peek!)
            this._tuckNasalCartilage(mesh);
            mesh.material = this.materials.nasalCartilage;
            mesh.castShadow = false;
            mesh.renderOrder = 5;
            this.layers.nasal.add(mesh);
          }
          return;
        }

        // 4. Real Pharynx Muscular Wall & Real Musculus Uvulae (with physical constriction handles!)
        if (groupName === 'pharynx') {
          if (part === 'musculus-uvulae') {
            // Hang uvula cleanly downward from the free posterior tip of the soft palate (in front of throat wall!)
            const uvPivot = new THREE.Group();
            uvPivot.position.set(0, 0.255, -0.305);
            mesh.position.set(0, -0.318, 0.355);
            mesh.material = this.materials.uvula;
            uvPivot.add(mesh);
            this._registerStencilSolid(mesh, 'mucosa', uvPivot);
            this.layers.pharynx.add(uvPivot);
            this.uvulaPivot = uvPivot;
          } else if (part === 'superior-constrictor' || part === 'levator-veli-palatini') {
            if (part === 'levator-veli-palatini') {
              // Levator veli palatini inserts onto the SUPERIOR face of the soft palate — never pokes through underside!
              this._seatAbovePalate(mesh, 0.305);
            }
            mesh.material = this.pharynxZoneMats.upper;
            this.layers.pharynx.add(mesh);
            if (part === 'superior-constrictor') {
              this.pharynxUpperMeshes.push(mesh);
            }
          } else if (part === 'middle-constrictor') {
            mesh.material = this.pharynxZoneMats.mid;
            this.layers.pharynx.add(mesh);
            this.pharynxMidMeshes.push(mesh);
          } else {
            mesh.material = this.pharynxZoneMats.lower;
            this.layers.pharynx.add(mesh);
          }
          return;
        }

        // 5. Real Larynx (Hyoid, Epiglottis, Real Adducting Vocal Folds, Cartilages, Trachea)
        if (groupName === 'larynx') {
          if (part === 'hyoid-bone') {
            mesh.material = this.materials.boneClipped;
            this.layers.pharynx.add(mesh);
            this._registerStencilSolid(mesh, 'bone', this.layers.pharynx);
          } else if (part === 'epiglottis') {
            const epiPivot = new THREE.Group();
            epiPivot.position.set(0, -0.66, -0.18);
            mesh.position.set(0, 0.66, 0.18);
            mesh.material = this.materials.epiglottis;
            epiPivot.add(mesh);
            this._registerStencilSolid(mesh, 'mucosa', epiPivot);
            this.layers.pharynx.add(epiPivot);
            this.epiglottisPivot = epiPivot;
          } else if (part === 'vocal-ligaments' || part === 'vocalis') {
            mesh.material = this.materials.vocalFolds;
            this.layers.pharynx.add(mesh);
            const posAttr = mesh.geometry.attributes.position;
            if (posAttr) {
              this.vocalFoldEntries.push({
                mesh,
                basePos: new Float32Array(posAttr.array),
              });
            }
          } else if (part === 'trachea') {
            mesh.material = this.materials.trachea;
            this.layers.pharynx.add(mesh);
            this._registerStencilSolid(mesh, 'cartilage', this.layers.pharynx);
          } else {
            mesh.material = this.materials.larynxCartilage;
            mesh.castShadow = false;
            mesh.renderOrder = 5;
            this.layers.pharynx.add(mesh);
          }
        }
      });
    });
  }

  /**
   * Builds a clean, anatomical, closed 3D Floor of Mouth (Mylohyoid + Sublingual Mucosa)
   * anchored directly inside the articulating mandible's inner lingual horseshoe so it moves
   * 1:1 with the lower jaw, sits smoothly beneath the tongue, and NEVER pokes through lower gums!
   */
  _buildFloorOfMouth(lowerJawContainer) {
    const SEG_Z = 14;
    const SEG_X = 12;
    const ringCount = (SEG_X + 1) * 2; // top mucosal surface + bottom mylohyoid surface
    const vertCount = (SEG_Z + 1) * ringCount;
    const positions = new Float32Array(vertCount * 3);
    const indices = [];

    for (let iz = 0; iz <= SEG_Z; iz++) {
      const tz = iz / SEG_Z; // 0 = anterior inner chin (Z=0.49), 1 = posterior mandible floor (Z=-0.04)
      const z = THREE.MathUtils.lerp(0.49, -0.04, tz);
      // Fitted strictly inside the measured MRI inner lingual mandible & lower-gum contour
      const halfSpan = 0.032 + 0.325 * Math.pow(tz, 0.74);

      // Smooth concave floor sling: higher at inner gum rims, gently cupped under the tongue midline
      const rimY = THREE.MathUtils.lerp(-0.148, -0.178, tz);
      const midDrop = THREE.MathUtils.lerp(0.052, 0.088, tz);
      const thickness = 0.038 * (0.65 + 0.35 * Math.sin(tz * Math.PI));

      for (let ix = 0; ix <= SEG_X; ix++) {
        const tx = ix / SEG_X; // 0 (-X) .. 1 (+X)
        const s = tx * 2.0 - 1.0; // -1 .. +1
        const x = s * halfSpan;
        const centerFactor = 1.0 - s * s; // 1 at midline, 0 at inner gum edges

        const yTop = rimY - midDrop * centerFactor;
        const yBot = yTop - thickness * (0.55 + 0.45 * centerFactor);

        const topIdx = (iz * ringCount + ix) * 3;
        positions[topIdx] = x;
        positions[topIdx + 1] = yTop;
        positions[topIdx + 2] = z;

        const botIdx = (iz * ringCount + (SEG_X + 1 + ix)) * 3;
        positions[botIdx] = x * 0.96;
        positions[botIdx + 1] = yBot;
        positions[botIdx + 2] = z;
      }
    }

    const off = SEG_X + 1;
    for (let iz = 0; iz < SEG_Z; iz++) {
      for (let ix = 0; ix < SEG_X; ix++) {
        const tA = iz * ringCount + ix;
        const tB = (iz + 1) * ringCount + ix;
        const tC = (iz + 1) * ringCount + (ix + 1);
        const tD = iz * ringCount + (ix + 1);
        // Top oral mucosal surface (outward normal +Y)
        indices.push(tA, tD, tB, tB, tD, tC);

        // Bottom mylohyoid surface (outward normal -Y)
        const bA = tA + off;
        const bB = tB + off;
        const bC = tC + off;
        const bD = tD + off;
        indices.push(bA, bB, bD, bB, bC, bD);
      }

      // Close left (-X outward) & right (+X outward) lateral edges
      const lT0 = iz * ringCount;
      const lT1 = (iz + 1) * ringCount;
      const lB0 = lT0 + off;
      const lB1 = lT1 + off;
      indices.push(lT0, lT1, lB0, lT1, lB1, lB0);

      const rT0 = iz * ringCount + SEG_X;
      const rT1 = (iz + 1) * ringCount + SEG_X;
      const rB0 = rT0 + off;
      const rB1 = rT1 + off;
      indices.push(rT0, rB0, rT1, rT1, rB0, rB1);
    }

    // Close anterior (+Z outward, iz = 0) & posterior (-Z outward, iz = SEG_Z) edges
    for (let ix = 0; ix < SEG_X; ix++) {
      const fT0 = ix;
      const fT1 = ix + 1;
      const fB0 = fT0 + off;
      const fB1 = fT1 + off;
      indices.push(fT0, fB0, fT1, fT1, fB0, fB1);

      const pBase = SEG_Z * ringCount;
      const pT0 = pBase + ix;
      const pT1 = pBase + ix + 1;
      const pB0 = pT0 + off;
      const pB1 = pT1 + off;
      indices.push(pT0, pT1, pB0, pT1, pB1, pB0);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const floorMat = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: '#d47c8e',
          roughness: 0.42,
          metalness: 0.0,
          clearcoat: 0.45,
          clearcoatRoughness: 0.30,
          sheen: 0.28,
          sheenColor: new THREE.Color('#ffe0e8'),
          clippingPlanes: [this.sagittalClipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#b52b44', intensity: 0.34, power: 2.4, wrap: 0.42 }
      ),
      { tint: '#a44b5e', mixFactor: 0.50, darken: 0.74 }
    );

    const floorMesh = new THREE.Mesh(geo, floorMat);
    floorMesh.name = 'floor_of_mouth';
    floorMesh.receiveShadow = true;
    lowerJawContainer.add(floorMesh);
    this._registerStencilSolid(floorMesh, 'mucosa', lowerJawContainer);
  }

  /**
   * Ensures cranial-side bony/nasal structures (palatine bones, inferior conchae) sit strictly
   * ABOVE the pink hard palate mucosa roof so zero bone or turbinate pokes down into the mouth!
   */
  _seatAbovePalate(mesh, minFloorY = 0.368) {
    const geo = mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr) return;

    const count = posAttr.count;
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      // Palate top arches gently downward at lateral sides (|x| up to 0.32)
      const lateralDrop = Math.min(0.055, x * x * 0.52);
      const safeMinY = minFloorY - lateralDrop;
      if (y < safeMinY) {
        posAttr.setY(i, safeMinY);
      }
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  /**
   * Smooth orthodontic Class I normalization applied identically to `upper-gum` and all 14 upper teeth:
   * reduces the cadaver scan's excessive Class II overjet (6.4 mm / 22° labial flare) to a healthy
   * natural human Class I bite (~2.4 mm overjet / ~13° inclination) while leaving molars untouched!
   */
  _normalizeUpperDentalArch(mesh) {
    const geo = mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr) return;

    const count = posAttr.count;
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      if (z <= 0.35) continue;

      const frontW = THREE.MathUtils.smoothstep(z, 0.35, 0.76);
      const crownTilt = y < 0.16 ? (0.16 - y) * 0.14 : 0.0;
      const retractZ = (0.020 + crownTilt) * frontW;
      posAttr.setXYZ(i, x, y, z - retractZ);
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  /**
   * Gently scales & tucks anterior nasal cartilages (alar, lateral, septal) cleanly inside the
   * sculpted outer nose shell so zero translucent white rim peeks beneath the nostrils in Kulit mode.
   */
  _tuckNasalCartilage(mesh) {
    const geo = mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr) return;

    const count = posAttr.count;
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const nx = x * 0.86;
      const ny = 0.56 + (y - 0.56) * 0.86 + 0.042;
      const nz = 0.50 + (z - 0.50) * 0.85 - 0.042;
      posAttr.setXYZ(i, nx, ny, nz);
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  /**
   * Trims and gently tapers the hidden root portion of each MRI tooth strictly inside its
   * gingiva socket while leaving 100% of the visible enamel crown & biting edge untouched.
   * Eliminates bare tooth roots poking out above the upper gum or through the gum walls!
   */
  _containToothRootInGum(mesh, isUpper) {
    const geo = mesh.geometry;
    const posAttr = geo?.attributes?.position;
    if (!posAttr) return;

    const count = posAttr.count;
    let cx = 0;
    let cz = 0;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      cx += x;
      cz += z;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    cx /= count;
    cz /= count;
    const spanY = Math.max(0.05, maxY - minY);

    if (isUpper) {
      // Preserve full visible enamel crown (minY .. collarY); smoothly tuck hidden root below upper-gum ceiling!
      const archT = THREE.MathUtils.clamp((0.68 - cz) / 0.50, 0, 1);
      const ceilY = 0.232 + archT * 0.056; // +0.232 front incisors -> +0.288 rear molars (strictly inside upper-gum!)
      const collarY = Math.min(minY + spanY * 0.42, ceilY - 0.045);

      for (let i = 0; i < count; i++) {
        const y = posAttr.getY(i);
        if (y <= collarY) continue;
        const x = posAttr.getX(i);
        const z = posAttr.getZ(i);
        const t = THREE.MathUtils.clamp((y - collarY) / Math.max(0.03, maxY - collarY), 0, 1);
        // Smooth radial taper inside gum + strictly clamped below ceilY
        const taper = 1.0 - 0.28 * t;
        const clampedY = Math.min(y, ceilY);
        posAttr.setXYZ(i, cx + (x - cx) * taper, clampedY, cz + (z - cz) * taper);
      }
    } else {
      // Preserve full visible lower crown (collarY .. maxY); smoothly tuck hidden root above lower-gum floor!
      const archT = THREE.MathUtils.clamp((0.65 - cz) / 0.50, 0, 1);
      const floorY = -0.165 + archT * 0.068; // -0.165 front incisors -> -0.097 rear molars (strictly inside lower-gum!)
      const collarY = Math.max(maxY - spanY * 0.36, floorY + 0.045);

      for (let i = 0; i < count; i++) {
        const y = posAttr.getY(i);
        if (y >= collarY) continue;
        const x = posAttr.getX(i);
        const z = posAttr.getZ(i);
        const t = THREE.MathUtils.clamp((collarY - y) / Math.max(0.03, collarY - minY), 0, 1);
        const taper = 1.0 - 0.28 * t;
        const clampedY = Math.max(y, floorY);
        posAttr.setXYZ(i, cx + (x - cx) * taper, clampedY, cz + (z - cz) * taper);
      }
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  setLayerVisible(layerName, visible) {
    if (this.layers[layerName]) {
      this.layers[layerName].visible = visible;
    }
  }

  /**
   * Universal 3-Axis anatomical slicing (Sagittal X, Coronal Z, Axial Y + Flip) with automatic
   * mandible stencil cap re-orientation onto ANY active slice plane!
   */
  setCutPlane(enabled, normal, constant, axis = 'sagittal', headOffsetY = 0.16) {
    this.cutawayEnabled = enabled;
    const n = normal.clone().normalize();
    // In Sagittal mode, keep internal midline organs (+0.04 proud) so tongue/midline teeth stay crisp
    const internalConst = enabled
      ? axis === 'sagittal'
        ? constant + 0.04
        : constant
      : 5.0;

    this.sagittalClipPlane.set(n, internalConst);

    const showCap = enabled && internalConst < 1.15;
    const capNormal = n.clone().negate();
    const capQuat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      capNormal
    );
    const refWorld = new THREE.Vector3(0, headOffsetY - 0.02, 0.14);
    const baseCoplanar = new THREE.Vector3();
    if (showCap) {
      this.sagittalClipPlane.projectPoint(refWorld, baseCoplanar);
    }

    for (let i = 0; i < this.stencilCapPlanes.length; i++) {
      const { mesh, offset } = this.stencilCapPlanes[i];
      mesh.visible = showCap;
      if (showCap) {
        mesh.quaternion.copy(capQuat);
        mesh.position.set(
          baseCoplanar.x + n.x * offset,
          baseCoplanar.y + n.y * offset - headOffsetY,
          baseCoplanar.z + n.z * offset
        );
      }
    }
    for (let i = 0; i < this.stencilGroups.length; i++) {
      this.stencilGroups[i].visible = showCap;
    }
  }

  setCutaway(enabled, clipX = 0.08) {
    this.setCutPlane(enabled, new THREE.Vector3(-1, 0, 0), clipX, 'sagittal', 0.16);
  }

  /**
   * Real-time anatomical motion across jaw, dynamic velum, epiglottis, physical pharynx squeeze,
   * and true vocal-fold glottal adduction/abduction!
   */
  updatePose(pose, letter, time = 0, audioLevel = 0, releaseFactor = 0) {
    // 1. Real TMJ mandibular opening
    const jawAngle = (pose.jawOpen + audioLevel * 0.10) * 0.25;
    let moved = Math.abs(this.jawPivot.rotation.x - jawAngle) > 0.0005;
    this.jawPivot.rotation.x = jawAngle;

    // 2. Real Volumetric Soft Palate / Velum + Musculus Uvulae motion (Ghunnah ن / م)
    const isNasal = Boolean(letter?.airflow?.nasal);
    const targetVelumOpen = isNasal ? 1.0 : 0.0;
    if (Math.abs(this.velumOpenState - targetVelumOpen) > 0.002) {
      this.velumOpenState = THREE.MathUtils.lerp(this.velumOpenState, targetVelumOpen, 0.14);
      this._updatePalateVelum(this.velumOpenState);
      moved = true;
    }

    if (this.uvulaPivot) {
      const targetRot = isNasal ? 0.22 : -0.16;
      this.uvulaPivot.rotation.x = THREE.MathUtils.lerp(
        this.uvulaPivot.rotation.x,
        targetRot,
        0.14
      );
      this.uvulaPivot.position.y = THREE.MathUtils.lerp(
        this.uvulaPivot.position.y,
        isNasal ? 0.188 : 0.252,
        0.14
      );
      this.uvulaPivot.position.z = THREE.MathUtils.lerp(
        this.uvulaPivot.position.z,
        isNasal ? -0.255 : -0.305,
        0.14
      );
    }

    // 3. Real Al-Khaisyum illumination during Ghunnah
    const targetNasalOp = isNasal
      ? 0.44 + Math.sin(time * 4.5) * 0.05 + audioLevel * 0.16
      : 0.18;
    const targetNasalEmissive = isNasal ? 0.48 + audioLevel * 0.65 : 0.03;
    this.materials.nasalCavity.opacity = THREE.MathUtils.lerp(
      this.materials.nasalCavity.opacity,
      targetNasalOp,
      0.12
    );
    this.materials.nasalCavity.emissiveIntensity = THREE.MathUtils.lerp(
      this.materials.nasalCavity.emissiveIntensity,
      targetNasalEmissive,
      0.12
    );

    // 4. Physical Pharyngeal Wall Constriction + Mucosal Zone Illumination (Al-Halq)
    const pulse = 0.22 + Math.sin(time * 5.5) * 0.06 + audioLevel * 0.35;
    const activeUpper = pose.throatZone === 2;
    const activeMid = pose.throatZone === 1;
    const activeLow = pose.throatZone === 0;

    this.pharynxZoneMats.upper.emissiveIntensity = THREE.MathUtils.lerp(
      this.pharynxZoneMats.upper.emissiveIntensity,
      activeUpper ? pulse : 0.0,
      0.14
    );
    this.pharynxZoneMats.mid.emissiveIntensity = THREE.MathUtils.lerp(
      this.pharynxZoneMats.mid.emissiveIntensity,
      activeMid ? pulse : 0.0,
      0.14
    );
    this.pharynxZoneMats.lower.emissiveIntensity = THREE.MathUtils.lerp(
      this.pharynxZoneMats.lower.emissiveIntensity,
      activeLow ? pulse : 0.0,
      0.14
    );

    // Physical anterior inward contraction of posterior pharyngeal constrictor walls!
    const upperSqueezeZ = activeUpper ? (pose.throatPinch || 0.5) * 0.052 : 0.0;
    const midSqueezeZ = activeMid ? (pose.throatPinch || 0.7) * 0.068 : 0.0;
    this.pharynxUpperMeshes.forEach((m) => {
      m.position.z = THREE.MathUtils.lerp(m.position.z, upperSqueezeZ, 0.14);
    });
    this.pharynxMidMeshes.forEach((m) => {
      m.position.z = THREE.MathUtils.lerp(m.position.z, midSqueezeZ, 0.14);
    });

    // 5. Real Epiglottis tilts posteriorly during Wasathul Halq (ع / ح)
    if (this.epiglottisPivot) {
      const targetTilt = activeMid ? -pose.throatPinch * 0.44 : 0.0;
      this.epiglottisPivot.rotation.x = THREE.MathUtils.lerp(
        this.epiglottisPivot.rotation.x,
        targetTilt,
        0.14
      );
      this.materials.epiglottis.emissiveIntensity = THREE.MathUtils.lerp(
        this.materials.epiglottis.emissiveIntensity,
        activeMid ? 0.45 + audioLevel * 0.55 : 0.02,
        0.14
      );
    }

    // 6. Real Physical Vocal-Fold Adduction (ء Hamzah tight seal -> sharp release) vs Abduction (ه Ha wide open)!
    const voiced = Boolean(letter?.airflow?.throatPulse) || audioLevel > 0.05;
    this.materials.vocalFolds.emissiveIntensity = THREE.MathUtils.lerp(
      this.materials.vocalFolds.emissiveIntensity,
      activeLow ? 0.95 + audioLevel * 0.9 : voiced ? 0.28 + audioLevel * 0.55 : 0.08,
      0.16
    );

    if (this.vocalFoldEntries.length > 0) {
      let targetSpread = 1.0; // 1.0 = neutral, <0.35 = tightly adducted (Hamzah), >1.65 = wide abducted (Ha)
      if (activeLow && pose.throatPinch > 0.6) {
        // Hamzah (ء): clamp glottis firmly shut, then snap open decisively on pronunciation release!
        targetSpread = releaseFactor > 0.35 ? 1.15 : 0.22;
      } else if (activeLow) {
        // Ha Besar (ه): abduct vocal folds wide open for free breathy Hams!
        targetSpread = 1.72;
      } else if (voiced) {
        targetSpread = 0.72 + Math.sin(time * 46.0) * (0.14 + audioLevel * 0.24);
      }

      if (this._currentGlottisSpread === undefined) this._currentGlottisSpread = 1.0;
      const nextSpread = THREE.MathUtils.lerp(
        this._currentGlottisSpread,
        targetSpread,
        0.22
      );

      // Dirty-check: skip 5,800-tri vertex updates when vocal folds are stationary!
      if (Math.abs(nextSpread - this._currentGlottisSpread) > 0.0025) {
        this._currentGlottisSpread = nextSpread;
        const spread = nextSpread;
        for (const entry of this.vocalFoldEntries) {
          const attr = entry.mesh.geometry.attributes.position;
          const arr = attr.array;
          const base = entry.basePos;
          for (let i = 0; i < arr.length; i += 3) {
            const postWeight = THREE.MathUtils.clamp((-0.14 - base[i + 2]) / 0.20, 0.15, 1.0);
            arr[i] = base[i] * THREE.MathUtils.lerp(1.0, spread, postWeight);
          }
          attr.needsUpdate = true;
        }
      }
    }
    return moved;
  }
}
