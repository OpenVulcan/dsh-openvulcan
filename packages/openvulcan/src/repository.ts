import manifest from '../package.json' with { type: 'json' }

export const repository = manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
export const release = manifest.name.split('/').at(-1) + ' v' + manifest.version
