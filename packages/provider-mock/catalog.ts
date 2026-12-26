import type { Provider } from '../core/catalog.ts'

export const mock = {
  id: 'openvulcan-mock',
  name: 'OpenVulcan Mock',
  models: [
    { id: 'echo', name: 'Mock Echo', description: 'Echo the latest text locally.' },
    { id: 'count', name: 'Mock Count', description: 'Count Unicode code points locally.' },
  ],
} as const satisfies Provider
