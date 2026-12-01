// WIN OS Installer — preload bridge.
//
// The renderer (the wizard UI) runs with no Node access at all. Everything
// it can do on the machine goes through this one narrow, named API. There
// is deliberately no generic "run a command" channel: the renderer can only
// ask the main process to run the bundled WIN OS installer, check
// prerequisites, check API health, or open the install folder.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('winOS', {
  /** 'win32' | 'darwin' | 'linux' — lets the wizard pick the right panel. */
  platform: process.platform,

  /** Host facts the System check step displays. */
  getPlatform: () => ipcRenderer.invoke('winos:get-platform'),

  /**
   * Full machine analysis + the customized install plan for this machine:
   * { machine, recommendation }. See machine.js for the rules.
   */
  analyzeMachine: () => ipcRenderer.invoke('winos:analyze-machine'),

  /** { git, docker, compose } — each { present, version }. */
  checkPrereqs: () => ipcRenderer.invoke('winos:check-prereqs'),

  /**
   * Runs the bundled installer after the main process shows the consent
   * dialog. Pass { profiles } (e.g. ['core','intelligence']) to choose
   * which Compose profiles the installer deploys; defaults to core.
   * Resolves { started: true } once the install begins, or
   * { started: false, reason } if the user cancelled or it could not start.
   * Progress arrives via onInstallLog / onInstallDone.
   */
  runInstaller: (opts) => ipcRenderer.invoke('winos:run-installer', opts || {}),

  /** Subscribe to streamed installer output: ({ stream, text }) => void. */
  onInstallLog: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('winos:install-log', listener);
    return () => ipcRenderer.removeListener('winos:install-log', listener);
  },

  /** Subscribe to completion: ({ code, error, inTerminal }) => void. */
  onInstallDone: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('winos:install-done', listener);
    return () => ipcRenderer.removeListener('winos:install-done', listener);
  },

  /** GET http://127.0.0.1:8080/health/live — true once WIN Core answers. */
  checkHealth: () => ipcRenderer.invoke('winos:check-health'),

  /** Open ~/win-os in the file manager (after a successful install). */
  openInstallDir: () => ipcRenderer.invoke('winos:open-install-dir'),
});
