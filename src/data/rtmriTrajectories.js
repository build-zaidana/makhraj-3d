/**
 * rtMRI Phonetic Articulation Trajectories for 29 Hijaiyah Letters
 *
 * Calibrated from Real-Time MRI (rtMRI) Arabic speech articulation studies
 * (USC SPAN Arabic rtMRI, Proctor et al., Israel et al., Zeroual et al.)
 * and classical Tajwid Sifatul Huruf biomechanics:
 *
 *   - Qalqalah Plosives (ب ج د ط ق): Anticipatory closure -> Isometric seal -> Elastic Qalqalah bounce -> Settle
 *   - Aspirated Stops (ت ك): Crisp occlusion -> Brief pressure build -> Hams breathy parting -> Settle
 *   - Glottal Stop (ء): Sharp glottal fold adduction -> Sudden release burst -> Settle
 *   - Istithalah Lateral Glide (ض): Posterior molar seal -> Forward lateral muscular wave -> Settle
 *   - Controlled Apical Trill (ر): Pre-trill cupping -> 2-3 tap aerodynamic Bernoulli flutter -> Settle
 *   - Nasal Ghunnah Resonants (ن م): Anticipatory oral seal + velum opening -> Nasal sustain -> Clean release
 *   - Fricatives / Sibilants / Pharyngeals / Glides (ث ذ ظ س ز ص ش ف ح خ ع غ ه ل و ي):
 *       Coarticulatory shaping -> Sustained aerodynamic constriction / glide -> Settle
 *   - Alif (ا): Preserves its explicit multi-phase A-li-ff motionSequence from hijaiyahData.js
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

function blendPose(base, overrides = {}) {
  const out = {};
  for (const k of POSE_KEYS) {
    out[k] = overrides[k] !== undefined ? overrides[k] : (base[k] ?? 0);
  }
  return out;
}

function scaleTowards(rest, target, factor, extra = {}) {
  const out = {};
  for (const k of POSE_KEYS) {
    const r = rest[k] ?? 0;
    const t = target[k] ?? 0;
    out[k] = r + (t - r) * factor;
  }
  return { ...out, ...extra };
}

/**
 * Generates an anatomically calibrated rtMRI multi-phase articulation sequence
 * for any Hijaiyah letter that does not already define a custom `motionSequence`.
 */
export function buildRtMriSequence(letter, restPose) {
  if (!letter) return null;
  if (letter.motionSequence && Array.isArray(letter.motionSequence.phases)) {
    return letter.motionSequence;
  }

  const id = letter.id;
  const p = letter.pose;
  const sifat = letter.sifat || [];
  const isIstila = sifat.includes("Isti'la") || sifat.includes('Ithbaq');

  // 1. QALQALAH PLOSIVES (ب, ج, د, ط, ق): Anticipatory approach -> Isometric seal -> Elastic Qalqalah bounce -> Settle
  if (['ba', 'jim', 'dal', 'tha', 'qaf'].includes(id)) {
    const approach = scaleTowards(restPose, p, 0.72, {
      jawOpen: Math.max(0.04, p.jawOpen - 0.04),
      // rtMRI Isti'la anticipation: dorsal backing leads ahead of apical/uvular seal!
      ...(isIstila ? { backY: p.backY * 0.92, backZ: (p.backZ || 0) * 0.90 } : {}),
    });

    const seal = blendPose(p, {
      jawOpen: Math.max(0.03, p.jawOpen - 0.03),
      ...(id === 'ba' ? { lipClose: 1.0 } : {}),
      ...(id === 'dal' || id === 'tha' ? { tipY: p.tipY + 0.018, bladeY: p.bladeY + 0.014 } : {}),
      ...(id === 'jim' ? { midY: p.midY + 0.018, bladeY: p.bladeY + 0.015 } : {}),
      ...(id === 'qaf' ? { backY: p.backY + 0.020, backZ: (p.backZ || 0) - 0.015 } : {}),
    });

    const bounce = blendPose(p, {
      jawOpen: Math.min(0.46, p.jawOpen + 0.11),
      ...(id === 'ba' ? { lipClose: 0.06 } : {}),
      ...(id === 'dal' || id === 'tha' ? { tipY: p.tipY - 0.088, bladeY: p.bladeY - 0.055 } : {}),
      ...(id === 'jim' ? { midY: p.midY - 0.085, bladeY: p.bladeY - 0.050 } : {}),
      ...(id === 'qaf' ? { backY: p.backY - 0.095, backZ: (p.backZ || 0) + 0.065 } : {}),
    });

    return {
      duration: 1.38,
      profile: 'qalqalah',
      phases: [
        { label: 'approach', end: 0.18, release: 0.0, blend: 0.45, pose: approach },
        { label: 'seal', end: 0.44, release: 0.0, blend: 0.30, pose: seal },
        { label: 'qalqalah_release', end: 0.72, release: 1.0, blend: 0.22, pose: bounce },
      ],
    };
  }

  // 2. ASPIRATED VOICELESS STOPS (ت, ك): Rapid occlusion -> Tight seal -> Hams breathy parting -> Settle
  if (id === 'ta' || id === 'kaf') {
    const approach = scaleTowards(restPose, p, 0.70, {
      jawOpen: Math.max(0.08, p.jawOpen - 0.03),
    });
    const seal = blendPose(p, {
      jawOpen: Math.max(0.08, p.jawOpen - 0.025),
      ...(id === 'ta' ? { tipY: p.tipY + 0.016, bladeY: p.bladeY + 0.012 } : {}),
      ...(id === 'kaf' ? { backY: p.backY + 0.018, midY: p.midY + 0.014 } : {}),
    });
    const hamsRelease = blendPose(p, {
      jawOpen: Math.min(0.42, p.jawOpen + 0.075),
      ...(id === 'ta' ? { tipY: p.tipY - 0.062, bladeY: p.bladeY - 0.035 } : {}),
      ...(id === 'kaf' ? { backY: p.backY - 0.068, midY: p.midY - 0.040 } : {}),
    });

    return {
      duration: 1.35,
      profile: 'hams_stop',
      phases: [
        { label: 'approach', end: 0.18, release: 0.0, blend: 0.40, pose: approach },
        { label: 'seal', end: 0.42, release: 0.0, blend: 0.28, pose: seal },
        { label: 'hams_burst', end: 0.76, release: 1.0, blend: 0.24, pose: hamsRelease },
      ],
    };
  }

  // 3. GLOTTAL STOP (ء — Hamzah): Crisp glottal fold adduction -> Sudden release burst
  if (id === 'hamzah') {
    const closeGlottis = blendPose(p, {
      throatPinch: 1.0,
      jawOpen: Math.max(0.18, p.jawOpen - 0.08),
    });
    const releaseGlottis = blendPose(p, {
      throatPinch: 0.22,
      jawOpen: Math.min(0.50, p.jawOpen + 0.08),
    });
    return {
      duration: 1.26,
      profile: 'glottal',
      phases: [
        { label: 'glottal_seal', end: 0.36, release: 0.0, blend: 0.30, pose: closeGlottis },
        { label: 'glottal_release', end: 0.74, release: 1.0, blend: 0.22, pose: releaseGlottis },
      ],
    };
  }

  // 4. ISTITHALAH LATERAL GLIDE (ض — Dhad): Posterior molar compression -> Forward lateral sliding wave!
  if (id === 'dhad') {
    const rearEngage = blendPose(p, {
      backY: p.backY * 1.05,
      backZ: (p.backZ || 0) - 0.02,
      sideLift: 0.88,
      tipZ: -0.075,
      tipY: p.tipY - 0.04,
      bladeY: p.bladeY - 0.02,
      jawOpen: p.jawOpen - 0.04,
    });
    const forwardGlide = blendPose(p, {
      backY: p.backY * 1.02,
      sideLift: 1.0,
      tipZ: 0.035, // Smooth Istithalah forward slide along upper molar/alveolar walls!
      tipY: p.tipY + 0.055,
      bladeY: p.bladeY + 0.055,
      midY: p.midY + 0.035,
      jawOpen: p.jawOpen - 0.02,
    });
    return {
      duration: 1.52,
      profile: 'istithalah',
      phases: [
        { label: 'rear_molar_seal', end: 0.24, release: 0.25, blend: 0.42, pose: rearEngage },
        { label: 'istithalah_glide', end: 0.72, release: 0.92, blend: 0.55, pose: forwardGlide },
      ],
    };
  }

  // 5. CONTROLLED APICAL TRILL (ر — Ra'): Pre-trill cupping -> Aerodynamic 2-3 tap Takrir -> Settle
  if (id === 'ra') {
    const cup = blendPose(p, {
      tipY: p.tipY - 0.05,
      curl: 0.65,
      jawOpen: p.jawOpen - 0.02,
    });
    const trillPeak = blendPose(p, {
      tipY: p.tipY + 0.012,
      curl: 0.96,
    });
    return {
      duration: 1.42,
      profile: 'takrir',
      phases: [
        { label: 'cup', end: 0.18, release: 0.2, blend: 0.40, pose: cup },
        { label: 'takrir_trill', end: 0.76, release: 1.0, blend: 0.25, pose: trillPeak },
      ],
    };
  }

  // 6. NASAL GHUNNAH RESONANTS (ن, م): Oral closure + velum drop -> Sustained Al-Khaisyum resonance -> Gentle release
  if (id === 'nun' || id === 'mim') {
    const nasalSeal = blendPose(p, {
      ...(id === 'mim' ? { lipClose: 0.96, jawOpen: 0.04 } : { tipY: p.tipY + 0.012, jawOpen: 0.20 }),
    });
    const gentleRelease = blendPose(p, {
      jawOpen: p.jawOpen + 0.07,
      ...(id === 'mim' ? { lipClose: 0.22 } : { tipY: p.tipY - 0.055 }),
    });
    return {
      duration: 1.48,
      profile: 'ghunnah',
      phases: [
        { label: 'oral_seal_ghunnah', end: 0.70, release: 1.0, blend: 0.24, pose: nasalSeal },
        { label: 'soft_release', end: 0.86, release: 0.45, blend: 0.35, pose: gentleRelease },
      ],
    };
  }

  // 7. SEMIVOWEL GLIDES (و — Waw, ي — Ya): Tight constriction -> Smooth vowel opening glide
  if (id === 'waw' || id === 'ya') {
    const tightGlide = blendPose(p, {
      ...(id === 'waw'
        ? { lipRound: 1.0, backY: p.backY + 0.03, jawOpen: Math.max(0.10, p.jawOpen - 0.03) }
        : { midY: p.midY + 0.032, bladeY: p.bladeY + 0.02, jawOpen: Math.max(0.14, p.jawOpen - 0.03) }),
    });
    const openGlide = blendPose(p, {
      jawOpen: p.jawOpen + 0.09,
      ...(id === 'waw' ? { lipRound: 0.68, backY: p.backY - 0.03 } : { midY: p.midY - 0.035 }),
    });
    return {
      duration: 1.40,
      profile: 'glide',
      phases: [
        { label: 'constriction', end: 0.44, release: 0.85, blend: 0.32, pose: tightGlide },
        { label: 'vowel_glide', end: 0.80, release: 1.0, blend: 0.45, pose: openGlide },
      ],
    };
  }

  // 8. LAM (ل — Inhiraf Lateral Approximant): Crisp apical contact with lateral margin release
  if (id === 'lam') {
    const tap = blendPose(p, {
      tipY: p.tipY + 0.015,
      sideLift: p.sideLift * 0.55, // Lateral edges stay open for Inhiraf!
    });
    const release = blendPose(p, {
      tipY: p.tipY - 0.055,
      jawOpen: p.jawOpen + 0.06,
    });
    return {
      duration: 1.38,
      profile: 'inhiraf',
      phases: [
        { label: 'apical_inhiraf', end: 0.66, release: 1.0, blend: 0.25, pose: tap },
        { label: 'release', end: 0.84, release: 0.50, blend: 0.35, pose: release },
      ],
    };
  }

  // 9. FRICATIVES, SIBILANTS & PHARYNGEALS (ث ذ ظ س ز ص ش ف ح خ ع غ ه):
  //    Coarticulatory shaping -> Sustained aerodynamic constriction with living airflow hold -> Smooth settle
  const prep = scaleTowards(restPose, p, 0.78, {
    ...(p.groove > 0.3 ? { groove: p.groove * 0.92, jawOpen: p.jawOpen } : {}),
    ...(isIstila ? { backY: p.backY * 0.94, backZ: (p.backZ || 0) * 0.92 } : {}),
    ...(p.throatPinch > 0.2 ? { throatPinch: p.throatPinch * 0.80 } : {}),
  });

  const peakHold = blendPose(p, {
    ...(p.groove > 0.3 ? { groove: Math.min(1.0, p.groove * 1.04) } : {}),
    ...(p.throatPinch > 0.2 ? { throatPinch: Math.min(1.0, p.throatPinch * 1.06) } : {}),
    ...(p.lipLabiodental > 0.3 ? { lipLabiodental: 1.0 } : {}),
    ...(id === 'tsa' || id === 'dzal' || id === 'zha' ? { tipZ: p.tipZ + 0.014 } : {}),
  });

  return {
    duration: 1.44,
    profile: 'fricative',
    phases: [
      { label: 'shape', end: 0.18, release: 0.35, blend: 0.42, pose: prep },
      { label: 'sustain', end: 0.78, release: 1.0, blend: 0.28, pose: peakHold },
    ],
  };
}
