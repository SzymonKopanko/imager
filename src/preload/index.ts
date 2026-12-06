import { contextBridge, ipcRenderer } from 'electron'
import type { GalleryEntry, GenerationRequest, Outcome, Settings, ServiceStatus, VisionDescription } from '../shared/types'

const api = {
  settingsGet: (): Promise<Outcome<Settings>> => ipcRenderer.invoke('settings:get'),
  settingsSet: (partial: Partial<Settings>): Promise<Outcome<Settings>> => ipcRenderer.invoke('settings:set', partial),
  servicesStatus: (): Promise<Outcome<ServiceStatus>> => ipcRenderer.invoke('services:status'),
  generate: (req: GenerationRequest): Promise<Outcome<GalleryEntry>> => ipcRenderer.invoke('generate:run', req),
  expandPrompt: (prompt: string): Promise<Outcome<string>> => ipcRenderer.invoke('prompt:expand', prompt),
  describeImage: (dataUrl: string): Promise<Outcome<VisionDescription>> => ipcRenderer.invoke('image:describe', dataUrl),
  galleryList: (): Promise<Outcome<GalleryEntry[]>> => ipcRenderer.invoke('gallery:list'),
  galleryOpen: (): Promise<Outcome<string>> => ipcRenderer.invoke('gallery:open'),
}

export type ImagerApi = typeof api

contextBridge.exposeInMainWorld('imager', api)
