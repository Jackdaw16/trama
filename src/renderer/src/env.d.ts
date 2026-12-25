/// <reference types="vite/client" />
import type { TramaApi } from '../../shared/api'

declare global {
  interface Window { trama: TramaApi }
}
