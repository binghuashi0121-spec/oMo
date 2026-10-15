const { randomUUID } = require('node:crypto');

// @cloudbase/node-sdk exposes tx.get/set/update(documentRef), snapshots.data()
// and runTransaction resolves void. wx-server-sdk and some adapters expose
// tx.collection instead. Keep business handlers independent of that difference.
async function runTransaction(db, callback) {
  let result;
  await db.runTransaction(async transaction => {
    if (typeof transaction.collection === 'function') {
      result = await callback(transaction);
      return;
    }
    const adapter = {
      collection(name) {
        const collection = db.collection(name);
        return {
          doc(id) {
            const reference = collection.doc(id);
            return {
              async get() {
                const snapshot = await transaction.get(reference);
                return { data: typeof snapshot?.data === 'function' ? snapshot.data() : snapshot?.data };
              },
              update: values => transaction.update(reference, values),
              set: values => transaction.set(reference, values)
            };
          },
          async add(values) {
            const id = randomUUID().replace(/-/g, '');
            await transaction.set(collection.doc(id), values);
            return { _id: id, id };
          }
        };
      }
    };
    result = await callback(adapter);
  });
  return result;
}

module.exports = { runTransaction };
