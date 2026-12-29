// "Start with Windows": an entry under HKCU\...\CurrentVersion\Run.
const { app } = require('electron')

const HIDDEN_FLAG = '--tray-hidden'
const NAME = 'Pinokio'

const target = () => ({
  path: process.execPath,
  args: app.isPackaged ? [HIDDEN_FLAG] : [app.getAppPath(), HIDDEN_FLAG],
})

const isEnabled = () => {
  const settings = app.getLoginItemSettings(target())
  // openAtLogin looks the entry up by AppUserModelId, which minimal.js changes
  // at runtime, so on Windows find it by name. `enabled` is false when the user
  // switched it off in Task Manager.
  if (process.platform === 'win32') {
    return (settings.launchItems || []).some((item) => item.name === NAME && item.enabled)
  }
  return settings.openAtLogin
}

const setEnabled = (enabled) => {
  app.setLoginItemSettings({ ...target(), openAtLogin: enabled, enabled, name: NAME })
}

module.exports = { HIDDEN_FLAG, isEnabled, setEnabled }
