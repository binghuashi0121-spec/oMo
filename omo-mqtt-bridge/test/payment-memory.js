function memoryDatabase(seed = {}, sdkStyle = false, loadSdk = require) {
  let state = structuredClone(seed), tail = Promise.resolve();
  const clone = value => value == null ? value : structuredClone(value);
  function adapter(getState) {
    return { collection(name) {
      const table = () => getState()[name] ||= {};
      return {
        doc(id) { return {
          async get() { const value = table()[id]; return { data: value ? { ...clone(value), _id: id } : null }; },
          async set(value) { table()[id] = clone(value); },
          async update(value) { if (!table()[id]) throw new Error('document not exist'); Object.assign(table()[id], clone(value)); }
        }; },
        where(condition) {
          let limit = Infinity, order, direction = 1, skip = 0;
          const query = {
            limit(n) { limit = n; return query; }, skip(n) { skip = n; return query; }, orderBy(field, mode) { order = field; direction = mode === 'desc' ? -1 : 1; return query; },
            async get() {
              let values = Object.entries(table()).map(([id, value]) => ({ ...clone(value), _id: id })).filter(value => Object.entries(condition).every(([key, expected]) => expected?.operator === 'in' ? expected.value.includes(value[key]) : expected?.operator === 'lte' ? value[key] <= expected.value : value[key] === expected));
              if (order) values.sort((a,b) => (a[order] - b[order]) * direction);
              return { data: values.slice(skip, skip + limit) };
            }
          }; return query;
        }
      };
    } };
  }
  return { ...adapter(() => state), command: { in: value => ({ operator: 'in', value }), lte: value => ({ operator: 'lte', value }) },
    dump: () => clone(state),
    async runTransaction(callback) {
      const result = tail.then(async () => {
        const snapshot = clone(state);
        let value;
        if (!sdkStyle) value = await callback(adapter(() => snapshot));
        else {
          const { Db } = loadSdk('@cloudbase/database');
          const { EJSON } = loadSdk('bson');
          const previous = Db.reqClass;
          Db.reqClass = class {
            async send(action, params = {}) {
              if (['database.startTransaction','database.commitTransaction','database.abortTransaction'].includes(action)) return { transactionId: 'local-payment-sdk' };
              const table = snapshot[params.collectionName] ||= {};
              const id = EJSON.parse(params.query)._id;
              if (action === 'database.getDocument') return { data: { list: table[id] ? [EJSON.stringify({ ...table[id], _id: id })] : [] } };
              if (action === 'database.modifyDocument') {
                const values = EJSON.parse(params.data);
                if (!params.merge) table[id] = { ...values, _id: id };
                else {
                  if (!table[id]) throw new Error('document not exist');
                  for (const [key, value] of Object.entries(values.$set)) {
                    const parts = key.split('.'); let target = table[id];
                    for (const part of parts.slice(0, -1)) {
                      if (target[part] === null) throw new Error('Cannot create field below null');
                      target = target[part] ||= {};
                    }
                    target[parts.at(-1)] = value;
                  }
                }
                return { data: { updated: 1, upsert_id: id } };
              }
              throw new Error('Unexpected actual SDK operation: ' + action);
            }
          };
          try { value = await new Db({ throwOnCode: true }).runTransaction(callback); }
          finally { Db.reqClass = previous; }
        }
        state = snapshot; return value;
      });
      tail = result.catch(() => {}); return result;
    }
  };
}
module.exports = { memoryDatabase };
