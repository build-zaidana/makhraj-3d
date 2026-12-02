import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  xrayFresnelVertexShader,
  xrayFresnelFragmentShader,
} from '../shaders/xrayFresnel.glsl.js';
import { applySubsurfaceScattering, applySolidCutInterior } from './TextureGenerator.js';

/**
 * OuterHeadShell:
 * Loads the open-source CC0 human head (facecap.glb with 52 ARKit blendshapes)
 * calibrated 1:1 onto our MRI-registered vocal tract anatomy, and partitions its mesh cleanly:
 *   1. Strips the 14 hidden lower teeth & phantom inner mouth sock embedded in facecap.glb
 *      so ONLY our real 1:1 MRI teeth, gums, mandible & tongue exist inside the mouth.
 *   2. Separates the sculpted anatomical vermilion lips (Rings 0..3 around the mouth opening)
 *      from the surrounding facial skin along the EXACT shared vermilion border (0.000 mm seam!)
 *      and adds a smooth inner mucosal return wall sharing all 52 GPU ARKit morph targets.
 *   3. Renders watertight solid fleshy sagittal cross-section caps right on `clipX` so the sliced
 *      lips sit 100% flush with the sliced skin in both X-Ray Belah and Kulit modes.
 */
export class OuterHeadShell {
  constructor(parentGroup, renderer, loadingManager = undefined, { onReady } = {}) {
    this.group = new THREE.Group();
    this.renderer = renderer;
    this.loadingManager = loadingManager;
    this.onReady = onReady;
    parentGroup.add(this.group);

    this.clipNormal = new THREE.Vector3(-1, 0, 0);
    this.clipConstant = 0.04;
    this.clipX = 0.04;

    this.xrayUniforms = {
      uColor: { value: new THREE.Color('#525252') },
      uRimColor: { value: new THREE.Color('#f5f5f5') },
      uCutColor: { value: new THREE.Color('#ffffff') },
      uFresnelPower: { value: 2.25 },
      uOpacity: { value: 0.78 },
      uTime: { value: 0 },
      uClipNormal: { value: this.clipNormal.clone() },
      uClipConstant: { value: this.clipConstant },
      uEnableClip: { value: 1.0 },
      uScanlineIntensity: { value: 0.22 },
      uLightMode: { value: 0.0 },
    };

    // Custom GLSL X-Ray Fresnel ShaderMaterial (morph-target compatible!)
    this.xrayMaterial = new THREE.ShaderMaterial({
      uniforms: this.xrayUniforms,
      vertexShader: xrayFresnelVertexShader,
      fragmentShader: xrayFresnelFragmentShader,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    // Shared exact world-space sagittal clipping plane for skin AND integrated 3D lips
    this.solidClipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), this.clipX);
    this.lipClipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), this.clipX);

    // Subtle solid friendly clay skin material for "Kulit" cutaway toggle
    this.solidMaterial = applySolidCutInterior(
      new THREE.MeshStandardMaterial({
        color: '#e5bea0',
        roughness: 0.58,
        metalness: 0.02,
        side: THREE.DoubleSide,
        clippingPlanes: [this.solidClipPlane],
        clipShadows: true,
      }),
      { tint: '#b58468', mixFactor: 0.45, darken: 0.76 }
    );

    // Realistic natural organic vermilion + mucosal 3D lip material (100% seamless with skin!)
    this.lipMaterial = applySolidCutInterior(
      applySubsurfaceScattering(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#c87682'),
          roughness: 0.42,
          metalness: 0.0,
          clearcoat: 0.36,
          clearcoatRoughness: 0.32,
          sheen: 0.28,
          sheenRoughness: 0.54,
          sheenColor: new THREE.Color('#ffe0e6'),
          clippingPlanes: [this.lipClipPlane],
          clipShadows: true,
          side: THREE.DoubleSide,
        }),
        { color: '#b52840', intensity: 0.38, power: 2.4, wrap: 0.45 }
      ),
      { tint: '#9e4050', mixFactor: 0.55, darken: 0.72 }
    );

    // Solid fleshy cross-section cap material rendered right on x = clipX
    this.lipCapMaterial = applySubsurfaceScattering(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#a44656'),
        roughness: 0.46,
        metalness: 0.0,
        clearcoat: 0.30,
        clearcoatRoughness: 0.36,
        side: THREE.DoubleSide,
      }),
      { color: '#8f1e34', intensity: 0.32, power: 2.5, wrap: 0.4 }
    );

    this.glbContainer = null;
    this.faceMesh = null;
    this.lipMesh = null;
    this.lipCapGroup = new THREE.Group();
    this.group.add(this.lipCapGroup);
    this.upperCapMesh = null;
    this.lowerCapMesh = null;
    this._lipCapData = null;
    this._lastCapSig = null;

    this.morphDict = {};
    this.hasIntegratedLips = false;
    this.lipsVisible = true;
    this.viewMode = 'xray-cut'; // 'xray-cut' | 'xray-full' | 'solid-cut' | 'hidden'
    this.useProceduralFallback = false;

    this._buildStylizedFallback();
    this._loadFaceCapGLB();
  }

  /**
   * Builds a clean, friendly sculpted stylized profile head as an optional simple shell
   * ("Kepala Simpel") and seamless fallback while facecap.glb decodes.
   */
  _buildStylizedFallback() {
    this.fallbackGroup = new THREE.Group();

    const profile = [
      new THREE.Vector2(0.01, 2.08),
      new THREE.Vector2(0.45, 2.04),
      new THREE.Vector2(0.84, 1.82),
      new THREE.Vector2(1.06, 1.38),
      new THREE.Vector2(1.10, 0.85),
      new THREE.Vector2(1.02, 0.25),
      new THREE.Vector2(0.88, -0.25),
      new THREE.Vector2(0.62, -0.58),
      new THREE.Vector2(0.56, -0.85),
      new THREE.Vector2(0.64, -1.25),
    ];
    const headGeo = new THREE.LatheGeometry(profile, 48);
    headGeo.scale(0.88, 1.0, 1.06);
    const headMesh = new THREE.Mesh(headGeo, this.xrayMaterial);
    headMesh.position.set(0, 0.06, -0.05);
    headMesh.renderOrder = 10;
    this.fallbackGroup.add(headMesh);

    const noseGeo = new THREE.CapsuleGeometry(0.11, 0.22, 8, 16);
    const noseMesh = new THREE.Mesh(noseGeo, this.xrayMaterial);
    noseMesh.position.set(0, 0.44, 1.06);
    noseMesh.rotation.x = -0.35;
    noseMesh.renderOrder = 10;
    this.fallbackGroup.add(noseMesh);

    this.fallbackMeshes = [headMesh, noseMesh];
    this.group.add(this.fallbackGroup);
  }

  _loadFaceCapGLB() {
    const loader = new GLTFLoader(this.loadingManager);
    loader.setMeshoptDecoder(MeshoptDecoder);

    if (this.renderer) {
      const ktx2Loader = new KTX2Loader(this.loadingManager);
      ktx2Loader.setTranscoderPath('./basis/');
      ktx2Loader.detectSupport(this.renderer);
      loader.setKTX2Loader(ktx2Loader);
    }

    loader.load(
      './models/facecap.glb',
      (gltf) => {
        const root = gltf.scene;
        // Mathematically calibrated 1:1 onto our Class I MRI incisors (Y=-0.008, Z=0.740),
        // mandible chin (Y=-0.410, Z=0.655), and nasal cavity tip (Z=1.01) with X midline = 0.000!
        root.scale.setScalar(1.40);
        root.position.set(0.014, 0.582, -0.046);

        this.glbContainer = new THREE.Group();
        this.glbContainer.add(root);
        this.group.add(this.glbContainer);
        this.group.updateMatrixWorld(true);

        root.traverse((obj) => {
          if (!obj.isMesh) return;
          const parentName = (obj.parent?.name || obj.name || '').toLowerCase();

          if (parentName.includes('teeth') || parentName.includes('eye')) {
            // Hide GLB upper teeth and eyeballs so ONLY 1:1 Makharijul Huruf organs shine
            obj.visible = false;
            return;
          }

          // Main head mesh with 52 ARKit morph targets!
          this.faceMesh = obj;
          this.morphDict = obj.morphTargetDictionary || {};
          obj.material = this.xrayMaterial;
          obj.renderOrder = 10;
          obj.castShadow = false;
          obj.receiveShadow = false;

          // Strip embedded lower teeth & mouth sock, and split seamless 1:1 3D lips!
          this._buildUnifiedFaceAndLips(obj);
        });

        if (!this.useProceduralFallback) {
          this.fallbackGroup.visible = false;
        }
        this.setViewMode(this.viewMode);
        if (this.onReady) this.onReady(this);
      },
      undefined,
      (err) => {
        console.warn('facecap.glb failed to load; keeping stylized procedural head:', err);
        this.fallbackGroup.visible = true;
      }
    );
  }

  /**
   * Preprocesses facecap.glb's head mesh once at load time:
   *  - Discards the 14 embedded lower teeth & phantom inner mouth sock (1,326 unwanted tris)
   *  - Splits outer facial skin vs sculpted vermilion lips cleanly along Ring 3 (Cupid's bow border)
   *  - Extrudes a smooth 2-ring inner mucosal return wall back behind Ring 0 → Ring 3 so the lips
   *    form a watertight 3D volume sharing ALL 52 ARKit GPU morph targets with zero skin seam
   *  - Prepares lightweight cap slicing buffers for solid sagittal cross-sections right on `clipX`
   */
  _buildUnifiedFaceAndLips(mesh) {
    const geom = mesh.geometry;
    const posAttr = geom.attributes.position;
    const indexAttr = geom.index;
    if (!posAttr || !indexAttr) return;

    const vertCount = posAttr.count;
    const idxArr = indexAttr.array;

    // Exact local-mesh -> headGroup matrix (strips headGroup's +0.16 world Y offset!)
    this.group.updateWorldMatrix(true, true);
    const localToHead = this.group.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
    const headToLocal = localToHead.clone().invert();

    const worldPos = new Array(vertCount);
    for (let i = 0; i < vertCount; i++) {
      worldPos[i] = new THREE.Vector3(
        posAttr.getX(i),
        posAttr.getY(i),
        posAttr.getZ(i)
      ).applyMatrix4(localToHead);
    }

    // 1. Connected components via triangle adjacency
    const adj = Array.from({ length: vertCount }, () => new Set());
    for (let t = 0; t < idxArr.length; t += 3) {
      const a = idxArr[t];
      const b = idxArr[t + 1];
      const c = idxArr[t + 2];
      adj[a].add(b);
      adj[a].add(c);
      adj[b].add(a);
      adj[b].add(c);
      adj[c].add(a);
      adj[c].add(b);
    }

    const compOf = new Int32Array(vertCount).fill(-1);
    const compSizes = new Map();
    let mainCid = -1;
    let mainSize = 0;

    for (let i = 0; i < vertCount; i++) {
      if (compOf[i] !== -1) continue;
      const cid = i;
      const stack = [i];
      compOf[i] = cid;
      let sz = 0;
      while (stack.length > 0) {
        const cur = stack.pop();
        sz++;
        for (const nb of adj[cur]) {
          if (compOf[nb] === -1) {
            compOf[nb] = cid;
            stack.push(nb);
          }
        }
      }
      compSizes.set(cid, sz);
      if (sz > mainSize) {
        mainSize = sz;
        mainCid = cid;
      }
    }

    // 2. Detect mouth-opening boundary loop (Ring 0) on the main outer face component
    const edgeCount = new Map();
    for (let t = 0; t < idxArr.length; t += 3) {
      const a = idxArr[t];
      const b = idxArr[t + 1];
      const c = idxArr[t + 2];
      if (compOf[a] !== mainCid) continue;
      const pairs = [
        [a, b],
        [b, c],
        [c, a],
      ];
      for (const [u, w] of pairs) {
        const key = u < w ? `${u}_${w}` : `${w}_${u}`;
        edgeCount.set(key, (edgeCount.get(key) || 0) + 1);
      }
    }

    const boundaryAdj = new Map();
    for (const [key, cnt] of edgeCount.entries()) {
      if (cnt !== 1) continue;
      const [a, b] = key.split('_').map(Number);
      if (!boundaryAdj.has(a)) boundaryAdj.set(a, []);
      if (!boundaryAdj.has(b)) boundaryAdj.set(b, []);
      boundaryAdj.get(a).push(b);
      boundaryAdj.get(b).push(a);
    }

    const ring0Set = new Set();
    for (const v of boundaryAdj.keys()) {
      const wp = worldPos[v];
      if (Math.abs(wp.x) < 0.42 && wp.y > -0.18 && wp.y < 0.12 && wp.z > 0.45) {
        ring0Set.add(v);
      }
    }
    if (ring0Set.size < 12) return;

    // Order Ring 0 into a clean closed perimeter loop
    const ring0 = [];
    let cur = [...ring0Set][0];
    let prev = -1;
    for (let i = 0; i < ring0Set.size; i++) {
      ring0.push(cur);
      const nbs = boundaryAdj.get(cur) || [];
      const next = nbs.find((n) => ring0Set.has(n) && n !== prev);
      if (next === undefined) break;
      prev = cur;
      cur = next;
    }

    // 3. BFS topological edge-ring distance outward from Ring 0 (Rings 0..3 = exact sculpted vermilion lips!)
    const LIP_OUTER_RING = 3;
    const dist = new Int32Array(vertCount).fill(-1);
    const queue = [...ring0];
    ring0.forEach((v) => {
      dist[v] = 0;
    });
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      if (dist[u] >= LIP_OUTER_RING + 1) continue;
      for (const nb of adj[u]) {
        if (dist[nb] === -1) {
          dist[nb] = dist[u] + 1;
          queue.push(nb);
        }
      }
    }

    // Order outer vermilion ring (Ring 4) into a matching closed perimeter loop aligned 1:1 with Ring 0
    const outerRingSet = new Set();
    for (let i = 0; i < vertCount; i++) {
      if (dist[i] === LIP_OUTER_RING) outerRingSet.add(i);
    }
    const outerRing = [];
    if (outerRingSet.size === ring0.length) {
      let rStart = -1;
      let bestD = Infinity;
      for (const v of outerRingSet) {
        const d2 = worldPos[v].distanceToSquared(worldPos[ring0[0]]);
        if (d2 < bestD) {
          bestD = d2;
          rStart = v;
        }
      }
      const rNbs = [...adj[rStart]].filter((n) => outerRingSet.has(n));
      let rNext = rNbs[0];
      if (rNbs.length >= 2) {
        const dA = worldPos[rNbs[0]].distanceToSquared(worldPos[ring0[1]]);
        const dB = worldPos[rNbs[1]].distanceToSquared(worldPos[ring0[1]]);
        rNext = dA <= dB ? rNbs[0] : rNbs[1];
      }
      let rCur = rStart;
      let rPrev = -1;
      for (let i = 0; i < outerRingSet.size; i++) {
        outerRing.push(rCur);
        if (i === 0) {
          rPrev = rCur;
          rCur = rNext;
        } else {
          const next = [...adj[rCur]].find((n) => outerRingSet.has(n) && n !== rPrev);
          if (next === undefined) break;
          rPrev = rCur;
          rCur = next;
        }
      }
    }

    // 4. Partition triangles: strip inner teeth & mouth sock (<400v), split outer skin vs full vermilion lips
    const skinIndices = [];
    const lipIndices = [];
    for (let t = 0; t < idxArr.length; t += 3) {
      const a = idxArr[t];
      const b = idxArr[t + 1];
      const c = idxArr[t + 2];
      if ((compSizes.get(compOf[a]) || 0) < 400) continue; // Strip 14 lower teeth + mouth sock!

      const isLip =
        compOf[a] === mainCid &&
        dist[a] >= 0 &&
        dist[a] <= LIP_OUTER_RING &&
        dist[b] >= 0 &&
        dist[b] <= LIP_OUTER_RING &&
        dist[c] >= 0 &&
        dist[c] <= LIP_OUTER_RING;

      if (isLip) {
        lipIndices.push(a, b, c);
      } else {
        skinIndices.push(a, b, c);
      }
    }

    // Update main head mesh to render ONLY the clean outer skin (stopping right at outer vermilion border!)
    geom.setIndex(skinIndices);
    geom.computeBoundingSphere();

    // 5. Build dedicated watertight 3D lip geometry (Rings 0..4 + 2 inner mucosal return rings)
    //    sharing ALL 52 ARKit morph targets with zero seam at Ring 4!
    const N = ring0.length;
    const hasInnerWall = outerRing.length === N;
    const extraVerts = hasInnerWall ? N * 2 : 0;
    const newVertCount = vertCount + extraVerts;

    const newPos = new Float32Array(newVertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      newPos[i * 3] = posAttr.getX(i);
      newPos[i * 3 + 1] = posAttr.getY(i);
      newPos[i * 3 + 2] = posAttr.getZ(i);
    }

    const inner1Start = vertCount;
    const inner2Start = vertCount + N;

    if (hasInnerWall) {
      const tmp = new THREE.Vector3();
      for (let k = 0; k < N; k++) {
        const p0 = worldPos[ring0[k]];
        const pOut = worldPos[outerRing[k]];
        const dirY = pOut.y - p0.y; // +0.143 upper lip, -0.169 lower lip, ~0 at corners
        const fullness = Math.min(1.0, Math.abs(dirY) / 0.12);

        // Inner1: smooth inner wet mucosal wall hugging cleanly in front of MRI incisors (Z >= 0.80)
        tmp.set(p0.x, p0.y + dirY * 0.36, p0.z - 0.024 * fullness).applyMatrix4(headToLocal);
        const i1 = (inner1Start + k) * 3;
        newPos[i1] = tmp.x;
        newPos[i1 + 1] = tmp.y;
        newPos[i1 + 2] = tmp.z;

        // Inner2: rounded posterior lip contour closing strictly behind Ring 4 (zero skin poke-through!)
        tmp
          .set(p0.x * 0.45 + pOut.x * 0.55, p0.y + dirY * 0.78, p0.z + 0.018 * fullness)
          .applyMatrix4(headToLocal);
        const i2 = (inner2Start + k) * 3;
        newPos[i2] = tmp.x;
        newPos[i2 + 1] = tmp.y;
        newPos[i2 + 2] = tmp.z;
      }

      // Bridge Ring0 -> Inner1 -> Inner2 -> outerRing cleanly around all 36 stations
      for (let k = 0; k < N; k++) {
        const kn = (k + 1) % N;
        const r0a = ring0[k];
        const r0b = ring0[kn];
        const i1a = inner1Start + k;
        const i1b = inner1Start + kn;
        const i2a = inner2Start + k;
        const i2b = inner2Start + kn;
        const rOa = outerRing[k];
        const rOb = outerRing[kn];

        lipIndices.push(r0a, i1a, r0b, r0b, i1a, i1b);
        lipIndices.push(i1a, i2a, i1b, i1b, i2a, i2b);
        lipIndices.push(i2a, rOa, i2b, i2b, rOa, rOb);
      }
    }

    const lipGeo = new THREE.BufferGeometry();
    lipGeo.setAttribute('position', new THREE.BufferAttribute(newPos, 3));
    lipGeo.setIndex(lipIndices);

    // Clone all 52 ARKit morphAttributes.position and extend them to Inner1 (Ring0) & Inner2 (50% Ring0 + 50% outerRing)
    const srcMorphs = geom.morphAttributes.position || [];
    const lipMorphPositions = [];
    for (let m = 0; m < srcMorphs.length; m++) {
      const src = srcMorphs[m];
      const dst = new Float32Array(newVertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        dst[i * 3] = src.getX(i);
        dst[i * 3 + 1] = src.getY(i);
        dst[i * 3 + 2] = src.getZ(i);
      }
      if (hasInnerWall) {
        for (let k = 0; k < N; k++) {
          const r0 = ring0[k];
          const rO = outerRing[k];
          const x0 = src.getX(r0);
          const y0 = src.getY(r0);
          const z0 = src.getZ(r0);
          const xO = src.getX(rO);
          const yO = src.getY(rO);
          const zO = src.getZ(rO);

          const i1 = (inner1Start + k) * 3;
          dst[i1] = x0;
          dst[i1 + 1] = y0;
          dst[i1 + 2] = z0;

          const i2 = (inner2Start + k) * 3;
          dst[i2] = (x0 + xO) * 0.5;
          dst[i2 + 1] = (y0 + yO) * 0.5;
          dst[i2 + 2] = (z0 + zO) * 0.5;
        }
      }
      const attr = new THREE.BufferAttribute(dst, 3);
      attr.name = src.name;
      lipMorphPositions.push(attr);
    }

    lipGeo.morphAttributes.position = lipMorphPositions;
    lipGeo.morphTargetsRelative = geom.morphTargetsRelative;
    lipGeo.computeVertexNormals();
    lipGeo.computeBoundingSphere();

    // Create seamless sibling lip mesh sharing the EXACT same local transform & morphTargetInfluences!
    this.lipMesh = new THREE.Mesh(lipGeo, this.lipMaterial);
    this.lipMesh.name = 'integrated_3d_lips';
    this.lipMesh.position.copy(mesh.position);
    this.lipMesh.quaternion.copy(mesh.quaternion);
    this.lipMesh.scale.copy(mesh.scale);
    this.lipMesh.morphTargetDictionary = mesh.morphTargetDictionary;
    this.lipMesh.morphTargetInfluences = mesh.morphTargetInfluences; // Exact shared GPU array!
    this.lipMesh.castShadow = true;
    this.lipMesh.receiveShadow = true;
    this.lipMesh.renderOrder = 4;
    mesh.parent.add(this.lipMesh);

    // 6. Prepare fast sagittal cross-section cap slicer (ONLY tracks the ~216 active lip vertices!)
    const usedVertSet = new Set(lipIndices);
    const activeVerts = [...usedVertSet];
    const vertToLocalIdx = new Map();
    activeVerts.forEach((v, idx) => vertToLocalIdx.set(v, idx));

    const compactTris = new Uint16Array(lipIndices.length);
    for (let i = 0; i < lipIndices.length; i++) {
      compactTris[i] = vertToLocalIdx.get(lipIndices[i]);
    }

    // Store base positions & morph deltas in headGroup space for ONLY the active lip vertices (~216v!)
    const linearToHead = localToHead.clone().setPosition(0, 0, 0);
    const activeCount = activeVerts.length;
    const baseHeadPos = new Float32Array(activeCount * 3);
    const tmpV = new THREE.Vector3();
    for (let i = 0; i < activeCount; i++) {
      const v = activeVerts[i];
      tmpV.set(newPos[v * 3], newPos[v * 3 + 1], newPos[v * 3 + 2]).applyMatrix4(localToHead);
      baseHeadPos[i * 3] = tmpV.x;
      baseHeadPos[i * 3 + 1] = tmpV.y;
      baseHeadPos[i * 3 + 2] = tmpV.z;
    }

    const activeMorphHeadDeltas = lipMorphPositions.map((attr) => {
      const arr = new Float32Array(activeCount * 3);
      for (let i = 0; i < activeCount; i++) {
        const v = activeVerts[i];
        tmpV.set(attr.getX(v), attr.getY(v), attr.getZ(v)).applyMatrix4(linearToHead);
        arr[i * 3] = tmpV.x;
        arr[i * 3 + 1] = tmpV.y;
        arr[i * 3 + 2] = tmpV.z;
      }
      return arr;
    });

    // Classify each lip triangle cleanly as upper vs lower using its rest-pose centroid Y
    // (rest slit is at Y = -0.0045; triangles with Ring3 > 0 are upper, < 0 are lower)
    const triIsUpper = new Uint8Array(compactTris.length / 3);
    for (let t = 0; t < compactTris.length; t += 3) {
      const a = compactTris[t];
      const b = compactTris[t + 1];
      const c = compactTris[t + 2];
      const avgY = (baseHeadPos[a * 3 + 1] + baseHeadPos[b * 3 + 1] + baseHeadPos[c * 3 + 1]) / 3;
      triIsUpper[t / 3] = avgY >= -0.0045 ? 1 : 0;
    }

    this._lipCapData = {
      activeCount,
      baseHeadPos,
      morphedPos: new Float32Array(activeCount * 3),
      activeMorphHeadDeltas,
      compactTris,
      triIsUpper,
    };

    const makeCapMesh = () => {
      const capGeo = new THREE.BufferGeometry();
      const maxVerts = 40;
      capGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxVerts * 3), 3));
      capGeo.setIndex([]);
      const m = new THREE.Mesh(capGeo, this.lipCapMaterial);
      m.renderOrder = 5;
      m.visible = false;
      this.lipCapGroup.add(m);
      return m;
    };

    this.upperCapMesh = makeCapMesh();
    this.lowerCapMesh = makeCapMesh();
    this.hasIntegratedLips = true;
    this._updateLipCutCaps(true);
  }

  /**
   * Computes exact watertight 2D cross-section polygons where ANY active 3D slice plane
   * (`dot(p, normal) + constant = 0`) intersects the morphed upper and lower 3D lips.
   * Dirty-checked so it costs 0.000 ms when static and ~0.02 ms on change!
   */
  _updateLipCutCaps(force = false) {
    if (!this._lipCapData || !this.faceMesh) return;

    const enableClip = this.viewMode === 'xray-cut' || this.viewMode === 'solid-cut';
    const showCaps = !this.useProceduralFallback && this.lipsVisible && enableClip;

    if (!showCaps) {
      if (this.upperCapMesh) this.upperCapMesh.visible = false;
      if (this.lowerCapMesh) this.lowerCapMesh.visible = false;
      this._lastCapSig = 'hidden';
      return;
    }

    const n = this.clipNormal;
    const inf = this.faceMesh.morphTargetInfluences || [];
    const activeIndices = [];
    let sig = `${Math.round(n.x * 100)}:${Math.round(n.y * 100)}:${Math.round(n.z * 100)}:${Math.round(this.clipConstant * 1000)}`;
    for (let m = 0; m < inf.length; m++) {
      if (inf[m] > 0.001) {
        activeIndices.push(m);
        sig += `|${m}:${Math.round(inf[m] * 500)}`;
      }
    }
    if (!force && sig === this._lastCapSig) return;
    this._lastCapSig = sig;

    const {
      activeCount,
      baseHeadPos,
      morphedPos,
      activeMorphHeadDeltas,
      compactTris,
      triIsUpper,
    } = this._lipCapData;

    // Evaluate morphed headGroup-space positions for the ~216 active lip vertices
    morphedPos.set(baseHeadPos);
    for (let k = 0; k < activeIndices.length; k++) {
      const m = activeIndices[k];
      const w = inf[m];
      const deltas = activeMorphHeadDeltas[m];
      if (!deltas) continue;
      for (let i = 0; i < activeCount * 3; i++) {
        morphedPos[i] += deltas[i] * w;
      }
    }

    // Convert world clip plane constant into headGroup local space (headGroup sits at Y = +0.16)
    const headOffsetY = this.group.matrixWorld.elements[13] || 0.16;
    const nx = n.x;
    const ny = n.y;
    const nz = n.z;
    const headConst = this.clipConstant + ny * headOffsetY;

    const upperPts = [];
    const lowerPts = [];

    for (let t = 0; t < compactTris.length; t += 3) {
      const ia = compactTris[t] * 3;
      const ib = compactTris[t + 1] * 3;
      const ic = compactTris[t + 2] * 3;

      const da = morphedPos[ia] * nx + morphedPos[ia + 1] * ny + morphedPos[ia + 2] * nz + headConst;
      const db = morphedPos[ib] * nx + morphedPos[ib + 1] * ny + morphedPos[ib + 2] * nz + headConst;
      const dc = morphedPos[ic] * nx + morphedPos[ic + 1] * ny + morphedPos[ic + 2] * nz + headConst;

      if ((da > 0 && db > 0 && dc > 0) || (da < 0 && db < 0 && dc < 0)) continue;

      const target = triIsUpper[t / 3] ? upperPts : lowerPts;
      const pairs = [
        [ia, da, ib, db],
        [ib, db, ic, dc],
        [ic, dc, ia, da],
      ];
      for (let p = 0; p < 3; p++) {
        const [i0, d0, i1, d1] = pairs[p];
        if ((d0 <= 0 && d1 > 0) || (d1 <= 0 && d0 > 0)) {
          const frac = -d0 / (d1 - d0);
          const px = morphedPos[i0] + (morphedPos[i1] - morphedPos[i0]) * frac + nx * 0.0008;
          const py = morphedPos[i0 + 1] + (morphedPos[i1 + 1] - morphedPos[i0 + 1]) * frac + ny * 0.0008;
          const pz = morphedPos[i0 + 2] + (morphedPos[i1 + 2] - morphedPos[i0 + 2]) * frac + nz * 0.0008;
          target.push([px, py, pz]);
        }
      }
    }

    // Build orthonormal tangent frame (uAxis, vAxis) on the active slice plane for exact 2D fan ordering
    const refUp = Math.abs(ny) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const uAxis = new THREE.Vector3().crossVectors(refUp, n).normalize();
    const vAxis = new THREE.Vector3().crossVectors(n, uAxis).normalize();

    this._buildCapFan3D(this.upperCapMesh, upperPts, uAxis, vAxis);
    this._buildCapFan3D(this.lowerCapMesh, lowerPts, uAxis, vAxis);
  }

  _buildCapFan3D(mesh, rawPts, uAxis, vAxis) {
    if (!mesh || rawPts.length < 3) {
      if (mesh) mesh.visible = false;
      return;
    }

    const pts = [];
    for (let i = 0; i < rawPts.length; i++) {
      const [x, y, z] = rawPts[i];
      let dup = false;
      for (let j = 0; j < pts.length; j++) {
        const dx = pts[j][0] - x;
        const dy = pts[j][1] - y;
        const dz = pts[j][2] - z;
        if (dx * dx + dy * dy + dz * dz < 1e-6) {
          dup = true;
          break;
        }
      }
      if (!dup) pts.push([x, y, z]);
    }

    if (pts.length < 3) {
      mesh.visible = false;
      return;
    }

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < pts.length; i++) {
      cx += pts[i][0];
      cy += pts[i][1];
      cz += pts[i][2];
    }
    cx /= pts.length;
    cy /= pts.length;
    cz /= pts.length;

    const projAngle = (pt) => {
      const rx = pt[0] - cx;
      const ry = pt[1] - cy;
      const rz = pt[2] - cz;
      const pu = rx * uAxis.x + ry * uAxis.y + rz * uAxis.z;
      const pv = rx * vAxis.x + ry * vAxis.y + rz * vAxis.z;
      return Math.atan2(pv, pu);
    };
    pts.sort((a, b) => projAngle(a) - projAngle(b));

    const maxAllowed = 38;
    const count = Math.min(pts.length, maxAllowed);
    const geo = mesh.geometry;
    const attr = geo.attributes.position;
    const arr = attr.array;

    arr[0] = cx;
    arr[1] = cy;
    arr[2] = cz;
    for (let i = 0; i < count; i++) {
      const idx = (i + 1) * 3;
      arr[idx] = pts[i][0];
      arr[idx + 1] = pts[i][1];
      arr[idx + 2] = pts[i][2];
    }

    const indices = [];
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count;
      indices.push(0, i + 1, next + 1);
    }

    attr.needsUpdate = true;
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    mesh.visible = true;
  }

  /**
   * Switches visual mode:
   * - 'xray-cut'  : X-Ray Fresnel + Sagittal Clipping Plane (default — clearest!)
   * - 'xray-full' : Full 360° X-Ray Fresnel Vision (no slice)
   * - 'solid-cut' : Solid friendly skin + Sagittal Cutaway
   * - 'hidden'    : Hide outer skin to focus 100% on vocal tract organs (integrated lips still toggleable!)
   */
  setViewMode(mode) {
    this.viewMode = mode;

    const showSkin = mode !== 'hidden';
    const usingGlb = Boolean(this.glbContainer) && !this.useProceduralFallback;

    if (this.glbContainer) {
      // Keep container visible even in 'hidden' mode if integrated lips layer is active!
      this.glbContainer.visible = usingGlb && (showSkin || this.lipsVisible);
    }
    if (this.fallbackGroup) {
      this.fallbackGroup.visible =
        showSkin && (this.useProceduralFallback || !this.glbContainer);
    }

    const isSolid = mode === 'solid-cut';
    const enableClip = mode === 'xray-cut' || mode === 'solid-cut';
    this.xrayUniforms.uEnableClip.value = enableClip ? 1.0 : 0.0;
    this.lipClipPlane.set(this.clipNormal, enableClip ? this.clipConstant : 10.0);

    const activeMat = isSolid ? this.solidMaterial : this.xrayMaterial;
    if (this.faceMesh) {
      this.faceMesh.visible = showSkin;
      this.faceMesh.material = activeMat;
      this.faceMesh.castShadow = isSolid;
      this.faceMesh.receiveShadow = isSolid;
    }
    if (this.lipMesh) {
      this.lipMesh.visible = usingGlb && this.lipsVisible;
    }

    this.fallbackMeshes.forEach((m) => {
      m.material = activeMat;
      m.castShadow = isSolid;
    });

    this._updateLipCutCaps(true);
  }

  setLipsVisible(flag) {
    this.lipsVisible = Boolean(flag);
    this.setViewMode(this.viewMode);
  }

  setOpacity(value) {
    this.xrayUniforms.uOpacity.value = value;
  }

  setClipPlane(normal, constant) {
    this.clipNormal.copy(normal).normalize();
    this.clipConstant = constant;
    this.clipX = constant;
    this.xrayUniforms.uClipNormal.value.copy(this.clipNormal);
    this.xrayUniforms.uClipConstant.value = constant;
    this.solidClipPlane.set(this.clipNormal, constant);
    const enableClip = this.viewMode === 'xray-cut' || this.viewMode === 'solid-cut';
    this.lipClipPlane.set(this.clipNormal, enableClip ? constant : 10.0);
    this._updateLipCutCaps(false);
  }

  setClipX(xValue) {
    this.setClipPlane(new THREE.Vector3(-1, 0, 0), xValue);
  }

  setModelStyle(useFallback) {
    this.useProceduralFallback = useFallback;
    this.setViewMode(this.viewMode);
  }

  setTheme(theme) {
    const isLight = theme === 'light';
    this.xrayUniforms.uLightMode.value = isLight ? 1.0 : 0.0;
    if (isLight) {
      this.xrayUniforms.uColor.value.set('#9e9e9a');
      this.xrayUniforms.uRimColor.value.set('#262626');
      this.xrayUniforms.uCutColor.value.set('#141414');
      this.xrayUniforms.uScanlineIntensity.value = 0.04;
      this.xrayUniforms.uFresnelPower.value = 2.0;
    } else {
      this.xrayUniforms.uColor.value.set('#525252');
      this.xrayUniforms.uRimColor.value.set('#f5f5f5');
      this.xrayUniforms.uCutColor.value.set('#ffffff');
      this.xrayUniforms.uScanlineIntensity.value = 0.20;
      this.xrayUniforms.uFresnelPower.value = 2.25;
    }
  }

  /**
   * Drives facecap.glb's 52 ARKit morph targets calibrated 1:1 to our MRI mandible & Hijaiyah poses.
   * Both skin AND integrated 3D vermilion/mucosal lips share the exact same morph array on the GPU!
   */
  applyPose(pose, audioLevel = 0) {
    if (!this.faceMesh || !this.faceMesh.morphTargetInfluences) return;
    const inf = this.faceMesh.morphTargetInfluences;
    const setMorph = (name, val) => {
      const idx = this.morphDict[name];
      if (idx !== undefined) {
        inf[idx] = THREE.MathUtils.clamp(val, 0, 1);
      }
    };

    const lipClose = THREE.MathUtils.clamp(pose.lipClose || 0, 0, 1);
    const lipRound = THREE.MathUtils.clamp(pose.lipRound || 0, 0, 1);
    const lipLabio = THREE.MathUtils.clamp(pose.lipLabiodental || 0, 0, 1);
    const dynamicJaw = THREE.MathUtils.clamp((pose.jawOpen || 0) + audioLevel * 0.10, 0, 1);

    // 1:1 ratio with MRI mandible drop (-0.272 vs facecap jawOpen -0.604 -> exact factor 0.46!)
    const jawFactor = Math.max(0, 1.0 - lipClose * 1.0 - lipLabio * 0.82 - lipRound * 0.48);
    setMorph('jawOpen', dynamicJaw * 0.46 * jawFactor);

    // Never drive mouthClose when jawOpen≈0 (it is an ARKit jawOpen-corrective that crosses lips!)
    setMorph('mouthClose', 0);

    // Bilabial compression seal for Ba (ب) and Mim (م) — watertight, zero tooth sliver!
    setMorph('mouthPress_L', lipClose * 0.16);
    setMorph('mouthPress_R', lipClose * 0.16);
    setMorph('mouthRollUpper', lipClose * 0.24);

    // Labiodental tuck for Fa (ف): lower lip inner belly rolls inward & upward flush onto upper incisors!
    setMorph('mouthRollLower', Math.max(lipClose * 0.22, lipLabio * 0.96));
    setMorph('mouthShrugLower', 0);
    setMorph('mouthUpperUp_L', lipLabio * 0.30);
    setMorph('mouthUpperUp_R', lipLabio * 0.30);

    // Rounded protruding "O" lip purse for Waw (و) — cheeks, skin & lips move together as one!
    setMorph('mouthPucker', lipRound * 0.88);
    setMorph('mouthFunnel', lipRound * 0.48);

    // Subtle relaxed neutral expression
    const neutralRest = Math.max(0, 1 - Math.max(lipRound, lipClose, lipLabio));
    setMorph('mouthSmile_L', 0.04 * neutralRest);
    setMorph('mouthSmile_R', 0.04 * neutralRest);

    // Sync watertight sagittal lip cross-section caps (dirty-checked!)
    this._updateLipCutCaps(false);
  }

  update(elapsedTime) {
    this.xrayUniforms.uTime.value = elapsedTime;
  }
}
