// Loaded into another process before anything else: its clock is a step of Windows' timer behind.
const Exact = Date, behind = 16;
globalThis.Date = class Date extends Exact {
  constructor(...given) { if (given.length) super(...given); else super(Exact.now() - behind); }
  static now() { return Exact.now() - behind; }
};
