// Tiny localStorage flags for one-time onboarding (all blocked-storage safe).
export const INTRO_KEY = 'ntd.introDone'; // learn-as-you-play before the first Practice vs AI game
export const CONTROLS_KEY = 'ntd.controlsSeen'; // controls overlay on first Local 2P / online game

export const getFlag = (key: string): boolean => {
  try { return localStorage.getItem(key) === '1'; } catch { return true; } // storage blocked: don't nag
};
export const setFlag = (key: string, on = true): void => {
  try { if (on) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch { /* storage blocked */ }
};
