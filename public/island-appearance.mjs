// Island settings: how it snaps, how springy it is, and its material. The
// desktop app stores them; the settings window edits them and the island
// applies them live. Both pages sanitize with the same rules.
export const TINTS = Object.freeze({
  none: null, graphite: '#2c2c2e', blue: '#0a84ff', indigo: '#5e5ce6', purple: '#bf5af2',
  pink: '#ff375f', orange: '#ff9f0a', green: '#30d158', teal: '#40c8e0',
});
export const DEFAULTS = Object.freeze({
  autoSnap: true,          // letting go snaps to an edge
  holdMs: 550,             // still this long before letting go: stays put
  bounce: 0.3,             // Apple spring bounce for the island's motion
  material: 'classic',     // classic (black) | glass
  glassVariant: 'clear',   // clear | tinted, as in iOS 26.1
  glassTint: 'none',       // a key of TINTS
  glassBlur: 4,            // frost, px
  glassRefraction: 55,     // lensing at the rim, %
  glassThickness: 14,      // width of the curved rim, px
  glassDispersion: 25,     // colour fringing at the rim, %
  glassSpecular: 65,       // rim highlight, %
  glassDim: 30,            // darkening behind the content, %
  glassInteractive: true,  // highlight follows the pointer, presses bulge
  glassRefresh: 'live',    // how often the backdrop is read: live | balanced | saver
  previewWhileEditing: true,
});
export const RANGES = Object.freeze({
  holdMs: [250, 2000], bounce: [0, 0.6], glassBlur: [0, 24], glassRefraction: [0, 100], glassThickness: [4, 28],
  glassDispersion: [0, 100], glassSpecular: [0, 100], glassDim: [0, 100],
});
const CHOICES = { material: ['classic', 'glass'], glassVariant: ['clear', 'tinted'], glassTint: Object.keys(TINTS), glassRefresh: ['live', 'balanced', 'saver'] };
// Backdrop reads per second (native reader), resting and while open or moving.
export const REFRESH = Object.freeze({ live: { rest: 24, busy: 60 }, balanced: { rest: 12, busy: 30 }, saver: { rest: 4, busy: 12 } });

export function sanitizeAppearance(input = {}) {
  const source = input && typeof input === 'object' ? input : {}, result = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = source[key];
    if (typeof fallback === 'boolean') result[key] = typeof value === 'boolean' ? value : fallback;
    else if (typeof fallback === 'number') {
      const [low, high] = RANGES[key], number = Number(value);
      result[key] = value === undefined || value === null || value === '' || !Number.isFinite(number) ? fallback : Math.min(high, Math.max(low, number));
    } else result[key] = CHOICES[key].includes(value) ? value : fallback;
  }
  return result;
}

// Glass parameters for the renderer, in its units. Tinted is Apple's
// "more opaque, more contrast" choice: stronger frost and darkening.
export function glassUniforms(settings) {
  const s = sanitizeAppearance(settings), tinted = s.glassVariant === 'tinted', hex = TINTS[s.glassTint];
  const tint = hex ? [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) : [0, 0, 0];
  return {
    blur: s.glassBlur + (tinted ? 6 : 0),
    refraction: s.glassRefraction / 100,
    thickness: s.glassThickness,
    dispersion: s.glassDispersion / 100,
    specular: s.glassSpecular / 100,
    dim: Math.min(0.92, s.glassDim / 100 + (tinted ? 0.25 : 0)),
    tint, tintAmount: hex ? (tinted ? 0.42 : 0.22) : 0,
    interactive: s.glassInteractive,
  };
}
