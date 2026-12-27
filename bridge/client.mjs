// Safe to import in React. The desktop host supplies the async transport.
export function rigClient(request) {
  async function send(command) {
    const response = await request(command)
    if (!response.ok) throw new Error(response.error)
    return response
  }
  return {
    catalog: async () => (await send({ op: 'catalog' })).models,
    get: async () => (await send({ op: 'get' })).rig,
    preset: async name => (await send({ op: 'preset', name })).rig,
    apply: async rig => (await send({ op: 'apply', rig })).rig,
    set: async (id, param, value) => (await send({ op: 'set', id, param, value })).rig,
    serialize: async () => JSON.stringify((await send({ op: 'get' })).rig, null, 2) + '\n',
    restore: async json => (await send({ op: 'apply', rig: JSON.parse(json) })).rig,
  }
}
