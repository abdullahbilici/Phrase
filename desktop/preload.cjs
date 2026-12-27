const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld(
  'phrase',
  Object.fromEntries(
    [
      'init',
      'modelsFolder',
      'save',
      'apply',
      'set',
      'audio',
      'devices',
      'monitor',
      'meters',
      'preview',
      'dirty',
      'library',
      'readAudio',
      'saveAsset',
      'exportAudio',
      'reamp',
      'transport',
    ].map((key) => [key, (data) => ipcRenderer.invoke(key, data)]),
  ),
)

// Flush earlier dirty notifications before main decides whether to quit.
ipcRenderer.on('check-edits', () => ipcRenderer.send('edits-checked'))
