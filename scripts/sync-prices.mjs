import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Pin both the signed payload and the matching validator. Builds never need the other checkout.
// 同步签名快照及其校验器后，本仓库可独立构建。
const root = resolve(process.argv[2] ?? '../openvulcan-models')
const file = join(root,'src/pricing.ts')
const { verifyPrices, verifyMedia } = await import(pathToFileURL(file).href)
const key = await readFile('packages/model-catalog/release.pub','utf8')
const signed = { ...JSON.parse(await readFile(join(root,'pricing/signature.json'),'utf8')),
  prices: JSON.parse(await readFile(join(root,'pricing/catalog.json'),'utf8')) }
const data = verifyPrices(signed,key)
const secondary = { ...JSON.parse(await readFile(join(root,'pricing/media/signature.json'),'utf8')),
  media: JSON.parse(await readFile(join(root,'pricing/media/catalog.json'),'utf8')) }
const companion = verifyMedia(secondary,key)
if (data.version !== companion.version || data.updated !== companion.updated) throw new Error('Mismatched price catalogs.')
await writeFile('packages/usage/media-prices.json',JSON.stringify(secondary,null,2)+'\n')
await writeFile('packages/model-catalog/pricing.ts', await readFile(file))
await writeFile('packages/usage/prices.json',JSON.stringify(signed,null,2)+'\n')
console.log('Pinned price catalog', data.version, data.prices.length)
