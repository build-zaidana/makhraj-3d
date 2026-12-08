import { MathUtils } from 'three';

export const JAW_HINGE_Y = 0.65;
export const JAW_HINGE_Z = -0.38;
export const FLOOR_FRONT_Z = 0.49;
export const FLOOR_BACK_Z = -0.145;
export const FLOOR_SEGMENTS = 20;

export function getJawOpening(pose, audioLevel) {
  return MathUtils.clamp((pose.jawOpen ?? 0.22) + audioLevel * 0.10, 0, 1);
}

// The condyle slides forward and down as the mandible rotates about its resting hinge.
export function setJawMotion(motion, opening) {
  const slide = MathUtils.smoothstep(opening, 0, 1);
  motion.angle = opening * 0.23;
  motion.sin = Math.sin(motion.angle);
  motion.cos = Math.cos(motion.angle);
  motion.y = -0.022 * slide;
  motion.z = 0.058 * slide;
  return motion;
}

export function moveWithJaw(point, motion) {
  const y = point.y - JAW_HINGE_Y;
  const z = point.z - JAW_HINGE_Z;
  point.y = JAW_HINGE_Y + motion.y + y * motion.cos - z * motion.sin;
  point.z = JAW_HINGE_Z + motion.z + y * motion.sin + z * motion.cos;
  return point;
}

export function undoJawMotion(point, motion) {
  const y = point.y - JAW_HINGE_Y - motion.y;
  const z = point.z - JAW_HINGE_Z - motion.z;
  point.y = JAW_HINGE_Y + y * motion.cos + z * motion.sin;
  point.z = JAW_HINGE_Z - y * motion.sin + z * motion.cos;
  return point;
}

// The anterior sling follows the mandible. Its rear insertion remains at the hyoid.
export function sampleMouthFloor(point, t, xRatio, bottom, motion) {
  const posterior = MathUtils.smoothstep(t, 0.68, 0.91);
  const center = 1 - xRatio * xRatio;
  const span = MathUtils.lerp(0.032 + 0.325 * Math.pow(t, 0.74), 0.19, posterior);
  const thickness = 0.038 * (0.65 + 0.35 * Math.sin(t * Math.PI));
  const rim = MathUtils.lerp(-0.148, -0.178, t);
  const cup = MathUtils.lerp(0.052, 0.088, t);
  const y = MathUtils.lerp(rim - cup * center, -0.375 + 0.042 * xRatio * xRatio, posterior);
  const z = MathUtils.lerp(FLOOR_FRONT_Z, FLOOR_BACK_Z + center * 0.090, t);
  point.set(span * xRatio * (bottom ? 0.96 : 1),
    y - (bottom ? thickness * (0.55 + 0.45 * center) : 0), z);
  if (motion) {
    const restY = point.y;
    moveWithJaw(point, motion);
    point.y = MathUtils.lerp(point.y, restY, posterior);
    point.z = MathUtils.lerp(point.z, z, MathUtils.smoothstep(t, 0.38, 1));
  }
  return point;
}

// Labial gum surface landmarks measured on the registered upper/lower gum meshes.
export function sampleVestibule(point, x, upperWeight, motion) {
  const absX = Math.abs(x);
  const lowerY = -0.142;
  const lowerZ = 0.645 - 1.65 * absX * absX;
  const upperY = 0.178 + 0.13 * absX;
  const upperZ = 0.716 - 1.35 * absX * absX;
  point.set(x, lowerY, lowerZ);
  moveWithJaw(point, motion);
  point.y = MathUtils.lerp(point.y, upperY, upperWeight);
  point.z = MathUtils.lerp(point.z, upperZ, upperWeight);
  return point;
}
