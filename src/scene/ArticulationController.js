import * as THREE from 'three';
import { buildRtMriSequence } from '../data/rtmriTrajectories.js';

/**
 * ArticulationController — Real-Time MRI (rtMRI) Biomechanical Articulation & Spring Engine
 *
 * Combines per-organ damped spring dynamics (fast agile apex vs heavy muscular root & jaw)
 * with rtMRI-calibrated multi-phase phonetic trajectories for all 29 Hijaiyah letters:
 *  - Qalqalah elastic stop-and-bounce (ب ج د ط ق)
 *  - Hams aspirated release (ت ك) & glottal release (ء)
 *  - Istithalah forward lateral sliding wave (ض)
 *  - Controlled 2-3 tap Bernoulli apical trill (ر)
 *  - Velopharyngeal Ghunnah resonance (ن م)
 *  - Sustained aerodynamic fricatives/sibilants/pharyngeals & glides
 */

const POSE_KEYS = [
  'tipY',
  'tipZ',
  'bladeY',
  'midY',
  'backY',
  'backZ',
  'sideLift',
  'curl',
  'groove',
  'jawOpen',
  'lipClose',
  'lipRound',
  'lipLabiodental',
  'throatPinch',
];

/**
 * Per-parameter spring profiles. Light, fast parts (tongue tip) use a high
 * frequency with a little underdamping so they overshoot and settle like soft
 * tissue; heavy parts (tongue root, jaw) are slower and almost critically damped.
 * Units are angular frequency (rad/s) and damping ratio.
 */
const POSE_DYNAMICS = {
  tipY: { omega: 19.0, zeta: 0.75 },
  tipZ: { omega: 17.0, zeta: 0.78 },
  bladeY: { omega: 15.0, zeta: 0.85 },
  midY: { omega: 12.0, zeta: 0.9 },
  backY: { omega: 9.0, zeta: 0.95 },
  backZ: { omega: 9.0, zeta: 0.95 },
  sideLift: { omega: 11.0, zeta: 0.9 },
  curl: { omega: 18.0, zeta: 0.65 },
  groove: { omega: 16.0, zeta: 0.9 },
  jawOpen: { omega: 10.0, zeta: 1.0 },
  lipClose: { omega: 18.0, zeta: 0.9 },
  lipRound: { omega: 16.0, zeta: 0.9 },
  lipLabiodental: { omega: 18.0, zeta: 0.9 },
  throatPinch: { omega: 11.0, zeta: 0.95 },
};

// Small living tremor (amplitude, radians/sec, phase) while a sound is held.
const SUSTAIN_TREMOR = {
  tipY: [0.0032, 26.0, 0.0],
  tipZ: [0.0016, 19.0, 0.6],
  bladeY: [0.002, 21.0, 0.4],
  midY: [0.0024, 17.0, 1.1],
  backY: [0.0016, 11.0, 2.3],
  groove: [0.0018, 23.0, 0.7],
  jawOpen: [0.0026, 9.0, 0.0],
};

const SETTLE_EPS = 0.0004;
const SETTLE_VEL = 0.004;

/**
 * Exact analytic step of a damped harmonic oscillator, stable for any dt.
 * Returns [position, velocity].
 */
function springStep(x, v, goal, omega, zeta, dt) {
  const w = Math.max(0.001, omega);
  const z = Math.min(1, Math.max(0.05, zeta));
  const e0 = x - goal;

  if (z < 0.999) {
    const wd = w * Math.sqrt(1 - z * z);
    const decay = Math.exp(-z * w * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    const a = e0;
    const b = (v + z * w * e0) / wd;
    return [
      goal + decay * (a * cos + b * sin),
      decay * (-z * w * (a * cos + b * sin) + wd * (b * cos - a * sin)),
    ];
  }

  const decay = Math.exp(-w * dt);
  const a = e0;
  const b = v + w * e0;
  return [goal + (a + b * dt) * decay, (b - w * (a + b * dt)) * decay];
}

const REST_POSE = {
  tipY: -0.05,
  tipZ: -0.04,
  bladeY: -0.03,
  midY: -0.02,
  backY: -0.03,
  backZ: 0.0,
  sideLift: 0.0,
  curl: 0.0,
  groove: 0.0,
  jawOpen: 0.16,
  lipClose: 0.15,
  lipRound: 0.0,
  lipLabiodental: 0.0,
  throatPinch: 0.0,
  throatZone: -1,
};

export class ArticulationController {
  constructor() {
    this.currentPose = { ...REST_POSE };
    this.targetLetter = null;

    // One velocity per pose key: the tongue tip leads while the root and jaw
    // trail behind, giving follow-through instead of a single rigid lerp.
    this._velocity = {};
    for (const key of POSE_KEYS) this._velocity[key] = 0;
    this._time = 0;

    // Pronunciation pulse cycle driven by rtMRI phonetic trajectory per letter
    this._pulseActive = false;
    this._pulseTime = 0;
    this._pulseDuration = 1.45;
    this._releaseFactor = 0;
    this._activeSequence = null;
    this.slowMotion = false;
  }

  setLetter(letter, triggerPulse = false) {
    this.targetLetter = letter;
    this.currentPose.throatZone = letter.pose.throatZone;
    this._activeSequence = buildRtMriSequence(letter, REST_POSE);
    if (triggerPulse) {
      this.triggerPronunciation();
    }
  }

  triggerPronunciation() {
    this._pulseActive = true;
    this._pulseTime = 0;
    this._releaseFactor = 0;
  }

  getReleaseFactor() {
    return this._releaseFactor;
  }

  setSlowMotion(enabled) {
    this.slowMotion = enabled;
  }

  getSpeedMultiplier() {
    return this.slowMotion ? 0.5 : 1.0;
  }

  update(dt) {
    this._time += dt;
    if (!this.targetLetter) return this.currentPose;

    const speedMult = this.getSpeedMultiplier();
    const targetPose = this.targetLetter.pose;
    const sequence = this._activeSequence || this.targetLetter.motionSequence;

    // During active pronunciation pulse:
    // Every letter follows its biologically calibrated rtMRI phonetic phase trajectory
    // (Qalqalah stop->bounce, Hams stop->vent, Istithalah forward slide, Takrir 24Hz trill,
    // Ghunnah nasal hold, Fricative/Sibilant sustain, or Alif A-li-ff sequence!)
    let emphasis = 1.0;
    let activeGoalPose = null;
    let activeProfile = null;
    let activePhaseLabel = null;

    if (this._pulseActive) {
      this._pulseTime += dt * speedMult;
      const duration = sequence?.duration || this._pulseDuration;
      const p = this._pulseTime / duration;
      activeProfile = sequence?.profile || null;

      if (sequence && Array.isArray(sequence.phases) && sequence.phases.length > 0) {
        if (p < 1.0) {
          const phases = sequence.phases;
          let phaseIdx = phases.findIndex((ph) => p < ph.end);
          if (phaseIdx === -1) {
            // Tail settle back smoothly toward the letter's clear teaching reference pose
            const last = phases[phases.length - 1];
            const tailSpan = Math.max(0.001, 1.0 - last.end);
            const t = THREE.MathUtils.smoothstep((p - last.end) / tailSpan, 0, 1);
            activeGoalPose = {};
            for (const key of POSE_KEYS) {
              activeGoalPose[key] = THREE.MathUtils.lerp(last.pose[key], targetPose[key], t);
            }
            this._releaseFactor = THREE.MathUtils.lerp(last.release ?? 0.5, 0, t);
            activePhaseLabel = 'settle';
          } else {
            const curr = phases[phaseIdx];
            activePhaseLabel = curr.label;
            const prevStart = phaseIdx === 0 ? 0 : phases[phaseIdx - 1].end;
            const span = Math.max(0.001, curr.end - prevStart);
            const blendFrac = curr.blend ?? 0.28;
            const blendT = THREE.MathUtils.smoothstep((p - prevStart) / (span * blendFrac), 0, 1);
            const prevPose = phaseIdx === 0 ? targetPose : phases[phaseIdx - 1].pose;
            activeGoalPose = {};
            for (const key of POSE_KEYS) {
              activeGoalPose[key] = THREE.MathUtils.lerp(prevPose[key], curr.pose[key], blendT);
            }
            this._releaseFactor = curr.release ?? 1.0;
          }
        } else {
          this._pulseActive = false;
          this._releaseFactor = 0;
          emphasis = 1.0;
        }
      } else if (this.targetLetter.makhraj === 'aljauf') {
        if (p < 0.18) {
          const t = p / 0.18;
          emphasis = THREE.MathUtils.lerp(0.95, 1.06, t);
          this._releaseFactor = t;
        } else if (p < 0.84) {
          emphasis = 1.06;
          this._releaseFactor = 1.0;
        } else if (p < 1.0) {
          const t = (p - 0.84) / 0.16;
          emphasis = THREE.MathUtils.lerp(1.06, 1.0, t);
          this._releaseFactor = 1.0 - t;
        } else {
          this._pulseActive = false;
          this._releaseFactor = 0;
          emphasis = 1.0;
        }
      } else if (p < 0.20) {
        emphasis = THREE.MathUtils.lerp(1.0, 0.25, p / 0.20);
        this._releaseFactor = 0;
      } else if (p < 0.52) {
        const t = (p - 0.20) / 0.32;
        const ease = 1 - Math.pow(1 - t, 3);
        emphasis = THREE.MathUtils.lerp(0.25, 1.03, ease);
        this._releaseFactor = THREE.MathUtils.smoothstep(p, 0.42, 0.54);
      } else if (p < 0.82) {
        emphasis = 1.02;
        this._releaseFactor = 1.0;
      } else if (p < 1.0) {
        const t = (p - 0.82) / 0.18;
        emphasis = THREE.MathUtils.lerp(1.02, 1.0, t);
        this._releaseFactor = 1.0 - t;
      } else {
        this._pulseActive = false;
        this._releaseFactor = 0;
        emphasis = 1.0;
      }
    } else {
      this._releaseFactor = 0;
    }

    const sustain = this._releaseFactor;
    const motionScale = speedMult;

    for (const key of POSE_KEYS) {
      const restVal = REST_POSE[key];
      const dynamics = POSE_DYNAMICS[key] || { omega: 12, zeta: 1 };
      let goalVal = activeGoalPose
        ? activeGoalPose[key]
        : restVal + (targetPose[key] - restVal) * emphasis;

      // Living muscle tremor while the sound is actually sustained.
      const tremor = SUSTAIN_TREMOR[key];
      if (sustain > 0.01 && tremor) {
        goalVal += Math.sin(this._time * tremor[1] + tremor[2]) * tremor[0] * sustain;
      }

      // Authentic rtMRI Bernoulli 2-3 tap apical flutter during Takrir (ر) active sustain!
      if (activeProfile === 'takrir' && activePhaseLabel === 'takrir_trill') {
        if (key === 'tipY') {
          goalVal += Math.sin(this._pulseTime * speedMult * 2.0 * Math.PI * 19.0) * 0.028;
        } else if (key === 'curl') {
          goalVal += Math.cos(this._pulseTime * speedMult * 2.0 * Math.PI * 19.0) * 0.14;
        }
      }

      // Asymmetric biological muscle dynamics: active closure/burst contracts ~20% crisper than passive settle!
      const isBurstPhase =
        activePhaseLabel === 'seal' ||
        activePhaseLabel === 'qalqalah_release' ||
        activePhaseLabel === 'hams_burst' ||
        activePhaseLabel === 'glottal_release';
      const omegaBoost = isBurstPhase ? 1.22 : 1.0;

      let zeta = dynamics.zeta;
      if (key === 'curl' && this.targetLetter.sifat?.includes('Takrir')) zeta = 0.55;
      if (activePhaseLabel === 'qalqalah_release' && (key === 'tipY' || key === 'backY' || key === 'midY' || key === 'lipClose')) {
        zeta = Math.min(zeta, 0.72); // Elastic Qalqalah bounce!
      }

      let x = this.currentPose[key];
      let v = this._velocity[key];
      [x, v] = springStep(x, v, goalVal, dynamics.omega * omegaBoost * motionScale, zeta, dt);

      // Settle exactly so the mesh dirty-check can stop rebuilding vertices.
      if (Math.abs(x - goalVal) < SETTLE_EPS && Math.abs(v) < SETTLE_VEL) {
        x = goalVal;
        v = 0;
      }
      this.currentPose[key] = x;
      this._velocity[key] = v;
    }
    this.currentPose.throatZone = targetPose.throatZone;

    return this.currentPose;
  }
}
