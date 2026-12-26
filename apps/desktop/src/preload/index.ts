import {
  BACKEND_ENDPOINT_CHANNEL,
  BACKEND_FAILURE_CHANNEL,
  BRING_TO_FRONT_CHANNEL,
  CHOOSE_FOLDER_CHANNEL,
  type DesktopBridge,
  DISCARD_DOGFOOD_REPORT_CHANNEL,
  FINISH_DOGFOOD_REPORT_CHANNEL,
  FORGET_SANDBOX_BROWSER_CHANNEL,
  OPEN_FILE_CHANNEL,
  RECORD_DOGFOOD_REPORT_CHANNEL,
  RELAUNCH_CHANNEL,
  RESOURCE_USAGE_CHANNEL,
  SANDBOX_STOPPED_CHANNEL,
  SET_APPEARANCE_CHANNEL,
  SHOW_IN_FOLDER_CHANNEL,
  TEST_COPY_ARGUMENT,
} from "@glass/contracts/desktop"
import { contextBridge, ipcRenderer } from "electron"

const bridge: DesktopBridge = {
  testCopy: process.argv.includes(TEST_COPY_ARGUMENT),
  outboxScope: process.argv.find((arg) => arg.startsWith("--glass-outbox=")) ?? "",
  backendEndpoint: () => ipcRenderer.invoke(BACKEND_ENDPOINT_CHANNEL),
  backendFailure: () => ipcRenderer.invoke(BACKEND_FAILURE_CHANNEL),
  relaunch: () => ipcRenderer.invoke(RELAUNCH_CHANNEL),
  setAppearance: (appearance) => ipcRenderer.invoke(SET_APPEARANCE_CHANNEL, appearance),
  resourceUsage: () => ipcRenderer.invoke(RESOURCE_USAGE_CHANNEL),
  chooseFolder: () => ipcRenderer.invoke(CHOOSE_FOLDER_CHANNEL),
  bringToFront: () => ipcRenderer.invoke(BRING_TO_FRONT_CHANNEL),
  openFile: (file) => ipcRenderer.invoke(OPEN_FILE_CHANNEL, file),
  showInFolder: (file) => ipcRenderer.invoke(SHOW_IN_FOLDER_CHANNEL, file),
  sandboxStopped: (threadId) => ipcRenderer.invoke(SANDBOX_STOPPED_CHANNEL, threadId),
  forgetSandboxBrowser: (threadId) => ipcRenderer.invoke(FORGET_SANDBOX_BROWSER_CHANNEL, threadId),
  dogfoodReports: {
    record: () => ipcRenderer.invoke(RECORD_DOGFOOD_REPORT_CHANNEL),
    finish: (details) => ipcRenderer.invoke(FINISH_DOGFOOD_REPORT_CHANNEL, details),
    discard: (id) => ipcRenderer.invoke(DISCARD_DOGFOOD_REPORT_CHANNEL, id),
  },
}

contextBridge.exposeInMainWorld("glass", bridge)
