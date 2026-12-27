import { Catalog, type Index } from '../packages/model-catalog/runtime.ts'
import seed from '../packages/model-catalog/builtin.json' with { type: 'json' }

export function seedCatalog() {
  return new Catalog('unused', seed.publicKey, seed.index as Index, seed.documents)
}
