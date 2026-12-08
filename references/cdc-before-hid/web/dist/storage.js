/* 记录保存在当前浏览器的 IndexedDB，USB 数据不上传到本地 HTTP 服务器。
 * sessions 保存一次采集的概要，samples 保存逐帧数据，用 sessionId 关联。
 */
export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ads1115-data-center', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('sessions', { keyPath: 'id' });
      const samples = db.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
      samples.createIndex('sessionId', 'sessionId');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭其他数据中心页面后重试'));
  });
}

function transactionDone(tx) {
  // 单条 put/add 排队成功不等于已经提交；等事务 complete 才确认本批写入成功。
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('本地存储写入中断'));
    tx.onerror = () => reject(tx.error || new Error('本地存储写入失败'));
  });
}

export async function saveSession(db, session) {
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put(session);
  await transactionDone(tx);
}

export async function saveSample(db, session, sample) {
  return saveSamples(db, session, [sample]);
}

export async function saveSamples(db, session, samples) {
  // 同一事务写会话概要与这一批帧，避免会话计数提交了而帧数据尚未提交。
  const tx = db.transaction(['sessions', 'samples'], 'readwrite');
  tx.objectStore('sessions').put(session);
  const store = tx.objectStore('samples');
  for (const sample of samples) store.add({ ...sample, sessionId: session.id });
  await transactionDone(tx);
}

export function listSessions(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('sessions').objectStore('sessions').getAll();
    request.onsuccess = () => resolve(request.result.sort((a, b) => b.startedAt - a.startedAt));
    request.onerror = () => reject(request.error);
  });
}

export function loadSamples(db, id) {
  // sessionId 索引只取本次采集的数据，不把不同连接/演示的数据拼成一条波形。
  return new Promise((resolve, reject) => {
    const request = db.transaction('samples').objectStore('samples').index('sessionId').getAll(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function deleteSession(db, id) {
  const tx = db.transaction(['sessions', 'samples'], 'readwrite');
  tx.objectStore('sessions').delete(id);
  const request = tx.objectStore('samples').index('sessionId').openCursor(IDBKeyRange.only(id));
  request.onsuccess = () => { const cursor = request.result; if (cursor) { cursor.delete(); cursor.continue(); } };
  await transactionDone(tx);
}
