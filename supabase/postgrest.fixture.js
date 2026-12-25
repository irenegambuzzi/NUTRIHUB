// A small PostgREST look-alike over PGlite: the query builder and the
// database functions the app uses, answered by the real SQL of this folder.
// `db()`: the PGlite database; `before(call)` may hold a request, or answer
// it itself by returning { data, error }; `after()` runs once a function has
// committed, before its answer is given.
export function postgrest({ db, before = async () => undefined, after = async () => {} }) {
  const failed = (error) => ({ data: null, error: { message: error.message, code: error.code } })
  const asText = (v) => (v === null ? 'null' : v ? 'true' : 'false')

  function from(table) {
    const st = { op: 'select', cols: '*', where: [], rows: null, patch: null, returning: false, order: [], limit: null, offset: 0, single: false, conflict: 'id' }
    const add = (column, sign, value) => {
      st.where.push({ column, sign, value })
      return b
    }
    const set = (fields) => {
      Object.assign(st, fields)
      return b
    }
    const b = {
      select: (cols = '*') => set(st.op === 'select' ? { cols } : { returning: true }),
      insert: (r) => set({ op: 'insert', rows: [r].flat() }),
      upsert: (r, { onConflict = 'id', ignoreDuplicates = false } = {}) => set({ op: 'upsert', rows: [r].flat(), conflict: onConflict, ignore: ignoreDuplicates }),
      update: (patch) => set({ op: 'update', patch }),
      delete: () => set({ op: 'delete' }),
      eq: (c, v) => add(c, '=', v),
      like: (c, v) => add(c, 'like', v),
      ilike: (c, v) => add(c, 'ilike', v),
      lt: (c, v) => add(c, '<', v),
      lte: (c, v) => add(c, '<=', v),
      gt: (c, v) => add(c, '>', v),
      gte: (c, v) => add(c, '>=', v),
      in: (c, list) => add(c, 'in', list),
      is: (c, v) => add(c, `is ${asText(v)}`),
      not: (c, _op, v) => add(c, `is not ${asText(v)}`),
      order: (c, { ascending = true } = {}) => set({ order: [...st.order, `${c} ${ascending ? 'asc' : 'desc'}`] }),
      limit: (n) => set({ limit: n }),
      range: (first, last) => set({ offset: first, limit: last - first + 1 }),
      single: () => set({ single: true }),
      maybeSingle: () => set({ single: true }),
      then: (resolve, reject) => run().then(resolve, reject),
    }

    // One statement with its own parameters.
    async function query(build) {
      const params = []
      // jsonb: an object, or a list of them (expenses.account_parts); a list
      // of plain values is a Postgres array.
      const isJson = (v) => typeof v === 'object' && v !== null && (!Array.isArray(v) || v.some((x) => typeof x === 'object'))
      const p = (v) => `$${params.push(isJson(v) ? JSON.stringify(v) : v)}`
      const filter = () => {
        const parts = st.where.map(({ column, sign, value }) => {
          if (value === undefined) return `${column} ${sign}`
          if (sign === 'in') return value.length ? `${column} in (${value.map(p).join(', ')})` : 'false'
          return `${column} ${sign} ${p(value)}`
        })
        return parts.length ? ` where ${parts.join(' and ')}` : ''
      }
      return (await db().query(build(p, filter), params)).rows
    }

    async function run() {
      const answered = await before({ table, ...st })
      if (answered) return answered
      try {
        const out = []
        if (st.op === 'select') {
          const order = st.order.length ? ` order by ${st.order.join(', ')}` : ''
          const page = st.limit === null ? '' : ` limit ${st.limit} offset ${st.offset}`
          out.push(...(await query((p, filter) => `select ${st.cols} from ${table}${filter()}${order}${page}`)))
        } else if (st.op === 'delete') out.push(...(await query((p, filter) => `delete from ${table}${filter()} returning *`)))
        else if (st.op === 'update') {
          out.push(...(await query((p, filter) => `update ${table} set ${Object.entries(st.patch).map(([k, v]) => `${k} = ${p(v)}`).join(', ')}${filter()} returning *`)))
        } else {
          for (const row of st.rows) {
            const keys = Object.keys(row)
            const conflict = st.op === 'upsert' ? ` on conflict (${st.conflict}) do ${st.ignore ? 'nothing' : `update set ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}`}` : ''
            out.push(...(await query((p) => `insert into ${table} (${keys.join(', ')}) values (${keys.map((k) => p(row[k])).join(', ')})${conflict} returning *`)))
          }
        }
        if (st.op !== 'select' && !st.returning) return { data: null, error: null }
        return { data: st.single ? out[0] ?? null : out, error: null }
      } catch (error) {
        return failed(error)
      }
    }
    return b
  }

  async function rpc(name, args) {
    const answered = await before({ rpc: name, args })
    if (answered) return answered
    const keys = Object.keys(args)
    try {
      const [r] = (await db().query(`select * from ${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => args[k]))).rows
      await after()
      return { data: r && Object.keys(r).length === 1 && Object.keys(r)[0] === name ? r[name] : r, error: null }
    } catch (error) {
      return failed(error)
    }
  }
  return { from, rpc }
}
