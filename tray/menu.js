// Pure: turns the current state into an Electron menu template.
const label = (text) => String(text).replace(/&/g, '&&')

const appItem = (app, t, actions) => {
  if (app.busy) {
    return { label: label(`${app.name} — ${t.busy}`), enabled: false }
  }
  return {
    label: label(`${app.running ? '●' : '○'} ${app.name}`),
    submenu: [
      { label: t.appOpen, click: () => actions.openApp(app) },
      { type: 'separator' },
      { label: t.start, enabled: !app.running, click: () => actions.start(app) },
      { label: t.stop, enabled: app.running, click: () => actions.stop(app) },
      { label: app.canUpdate ? t.update : t.updateMissing, enabled: app.canUpdate, click: () => actions.update(app) },
      { type: 'separator' },
      { label: t.remove, click: () => actions.remove(app) },
    ],
  }
}

const buildMenu = ({ apps, login, background, showBackground }, t, actions) => {
  let appItems
  if (apps === undefined) appItems = [{ label: t.loading, enabled: false }]
  else if (!apps) appItems = [{ label: t.appsFailed, enabled: false }]
  else if (apps.length === 0) appItems = [{ label: t.noApps, enabled: false }]
  else appItems = apps.map((app) => appItem(app, t, actions))

  const running = (apps || []).filter((app) => app.running && !app.busy)
  return [
    { label: t.open, click: () => actions.open() },
    { label: t.openBrowser, click: () => actions.openBrowser() },
    { type: 'separator' },
    { label: t.apps, enabled: false },
    ...appItems,
    { label: t.stopAll, enabled: running.length > 0, click: () => actions.stopAll(running) },
    { type: 'separator' },
    { label: t.login, type: 'checkbox', checked: login, click: () => actions.setLogin(!login) },
    ...(showBackground
      ? [{ label: t.background, type: 'checkbox', checked: background, click: () => actions.setBackground(!background) }]
      : []),
    { type: 'separator' },
    { label: t.restart, click: () => actions.restart() },
    { label: t.quit, click: () => actions.quit() },
  ]
}

module.exports = { buildMenu }
