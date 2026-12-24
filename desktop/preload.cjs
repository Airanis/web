// For the first window only (start/): what it may ask the app. The chat's window has no preload.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("airanis", {
  state: () => ipcRenderer.invoke("start:state"),
  local: () => ipcRenderer.invoke("start:local"),
  server: (address) => ipcRenderer.invoke("start:server", String(address)),
});
