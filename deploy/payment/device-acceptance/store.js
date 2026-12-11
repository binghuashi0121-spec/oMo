'use strict';

// wx-server-sdk expects {data} writes, while the Node SDK accepts bare values.
function cloudStore(db, { wechat = false } = {}) {
  function scope(transaction) {
    const modernNode = transaction && typeof transaction.collection !== 'function';
    const ref = (name, id) => (modernNode ? db : transaction || db).collection(name).doc(id);
    const write = async (operation, name, id, value) => {
      const doc = ref(name, id);
      if (modernNode) return transaction[operation](doc, value);
      return doc[operation](wechat ? { data: value } : value);
    };
    return {
      async get(name, id) {
        try {
          const doc = ref(name, id);
          const snapshot = modernNode ? await transaction.get(doc) : await doc.get();
          const data = typeof snapshot?.data === 'function' ? snapshot.data() : snapshot?.data;
          return (Array.isArray(data) ? data[0] : data) || null;
        } catch (e) {
          if (/DATABASE_DOCUMENT_NOT_EXIST|document.*(?:not exist|not found)/i.test([e.code, e.message, e.errMsg].join(' '))) return null;
          throw e;
        }
      },
      set: (name, id, value) => write('set', name, id, value),
      update: (name, id, value) => write('update', name, id, value)
    };
  }
  return {
    ...scope(null),
    async transaction(callback) {
      let result;
      await db.runTransaction(async tx => { result = await callback(scope(tx)); });
      return result;
    }
  };
}

module.exports = { cloudStore };
