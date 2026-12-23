// A small look-alike of Supabase Storage for a test: files in memory, listed
// per folder with their size and age, as storage-js answers. `files`: path →
// { size, created_at }. `before(call)` may answer a call itself by returning
// { data, error }.
export function fakeStorage({ before = async () => undefined } = {}) {
  const files = new Map()
  const answer = async (call, fn) => (await before(call)) ?? { data: fn(), error: null }
  const from = () => ({
    upload: (path, file) => answer({ storage: 'upload', path }, () => (files.set(path, { size: file.size, created_at: new Date().toISOString() }), { path })),
    remove: (paths) => answer({ storage: 'remove', paths }, () => paths.filter((p) => files.delete(p)).map((name) => ({ name }))),
    createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }),
    list: (folder, { limit = 100, offset = 0 } = {}) =>
      answer({ storage: 'list', folder }, () => {
        const inside = folder ? [...files].filter(([p]) => p.startsWith(`${folder}/`)).map(([p, f]) => ({ id: p, name: p.slice(folder.length + 1), created_at: f.created_at, metadata: { size: f.size } })) : [...new Set([...files.keys()].map((p) => p.split('/')[0]))].map((name) => ({ id: null, name, created_at: null, metadata: null }))
        return inside.sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit)
      }),
  })
  return { from, files }
}
