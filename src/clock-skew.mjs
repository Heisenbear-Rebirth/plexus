// The clocks of two processes on one Windows computer can be a step of its
// timer apart, 15.6 ms. A time that another process wrote may therefore lie
// slightly before the time of what caused it.
export const CLOCK_SKEW_MS = 250;
/** Whether `at` is not before `since`, as far as two clocks can tell. False if either is unknown. */
export const notBefore = (at, since) => Date.parse(at) + CLOCK_SKEW_MS >= Date.parse(since);
