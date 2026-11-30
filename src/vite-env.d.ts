/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_ORS_KEY?: string
  readonly VITE_MAP_DATA_URL?: string
  /** Mapillary *client* token (public by design, read-only); street-level photos are off without it. */
  readonly VITE_MAPILLARY_TOKEN?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
