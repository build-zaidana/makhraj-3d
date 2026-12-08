import * as THREE from 'three';

export function createLipStencil(mesh, headGroup, clipPlane) {
  const group = new THREE.Group();
  group.position.copy(mesh.position);
  group.quaternion.copy(mesh.quaternion);
  group.scale.copy(mesh.scale);
  const stencil = [
    [THREE.BackSide, THREE.IncrementWrapStencilOp],
    [THREE.FrontSide, THREE.DecrementWrapStencilOp],
  ];
  for (const [side, op] of stencil) {
    const material = new THREE.MeshBasicMaterial({
      side,
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilFail: op,
      stencilZFail: op,
      stencilZPass: op,
      clippingPlanes: [clipPlane],
    });
    const pass = new THREE.Mesh(mesh.geometry, material);
    pass.morphTargetInfluences = mesh.morphTargetInfluences;
    pass.morphTargetDictionary = mesh.morphTargetDictionary;
    pass.renderOrder = 11;
    group.add(pass);
  }
  mesh.parent.add(group);

  const cap = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), new THREE.MeshStandardMaterial({
    color: '#a84758',
    roughness: 0.48,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    side: THREE.DoubleSide,
  }));
  cap.renderOrder = 12;
  headGroup.add(cap);
  cap.visible = group.visible = false;
  return { cap, group, constant: NaN, normal: new THREE.Vector3() };
}

export function updateLipStencil(stencil, headGroup, plane, visible) {
  const { cap, group, normal } = stencil;
  cap.visible = group.visible = visible;
  if (!visible || (stencil.constant === plane.constant && normal.equals(plane.normal))) return;
  normal.copy(plane.normal);
  stencil.constant = plane.constant;
  const center = headGroup.localToWorld(new THREE.Vector3(0, 0, 0.77));
  plane.projectPoint(center, center).addScaledVector(normal, 0.0005);
  cap.position.copy(headGroup.worldToLocal(center));
  cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().negate());
}
