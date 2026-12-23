/** Runtime context handed to every provider adapter. */

import type { HttpTransport } from '../http'

export interface ProviderContext {
  http: HttpTransport
  neteaseBaseUrl: string
}
