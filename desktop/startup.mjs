// Starting Plexus with Windows. One switch, shown in the tray menu and on the
// General page of Settings; the installer offers it too and writes the same
// entry. Windows lists it under its own startup apps, where it can be switched
// off as well: that counts as off here.
export const LOGIN = { name: 'Plexus', args: ['--hidden'] };

// changed(state) runs after every change made here.
export function createStartup({ app, changed = () => {} }) {
  const state = () => {
    if (!app.isPackaged) return { supported: false, on: false };
    const { openAtLogin, launchItems } = app.getLoginItemSettings(LOGIN), entry = launchItems?.find(item => item.name === LOGIN.name);
    return { supported: true, on: openAtLogin === true && entry?.enabled !== false };
  };
  return {
    state,
    set(on) {
      if (app.isPackaged) app.setLoginItemSettings({ ...LOGIN, openAtLogin: on === true, enabled: on === true });
      const next = state(); changed(next); return next;
    },
  };
}
