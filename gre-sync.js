// Sync each vocabulary mark and each round independently. A round's order and
// position travel together so a resume position always refers to the same list.
function changesBetween(before, after) {
  const changes = {};
  for (const field of ['marks', 'rounds']) {
    const oldEntries = before[field];
    const newEntries = after[field];
    const changed = {};
    for (const key of new Set([...Object.keys(oldEntries), ...Object.keys(newEntries)])) {
      if (JSON.stringify(oldEntries[key]) !== JSON.stringify(newEntries[key])) {
        changed[key] = newEntries[key] ?? null;
      }
    }
    if (Object.keys(changed).length) changes[field] = changed;
  }
  return changes;
}

function overlay(record, changes) {
  const next = {marks: {...record.marks}, rounds: {...record.rounds}};
  for (const field of ['marks', 'rounds']) {
    for (const [key, value] of Object.entries(changes[field] || {})) {
      if (value === null) delete next[field][key];
      else next[field][key] = value;
    }
  }
  return next;
}

// Keep the revision inside the existing Firestore schema.
const revisionKey = '$syncRevision';

export async function connectProgress({readLocal, applyRemote, button, status}, adapter) {
  const backend = adapter ?? await firebaseBackend();
  let session;
  let authBusy = false;

  function updateStatus(text) {
    status.textContent = text;
  }

  function persist(current) {
    try {
      localStorage.setItem(current.outbox, JSON.stringify(current.pending));
    } catch {
      // The current session can still sync even when browser storage is full.
    }
  }

  function restorePending(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || '{}') || {};
    } catch {
      return {};
    }
  }

  function applyRecord(current, record) {
    if (session !== current || !record) return;
    const revision = record.revision ?? 0;
    if (revision < current.revision) return;
    current.revision = revision;
    current.latestRecord = record;
    const next = overlay(record, current.pending);
    if (Object.keys(changesBetween(current.baseline, next)).length) {
      current.baseline = next;
      applyRemote(next);
    }
  }

  function flush(current) {
    if (session !== current || !current.ready || current.writing || !Object.keys(current.pending).length) return;
    const batch = current.pending;
    current.writing = true;
    updateStatus('학습 기록 저장 중…');
    backend.change(current.uid, record => overlay(record ?? current.baseline, batch))
      .then(committed => {
        for (const field of ['marks', 'rounds']) {
          const outstanding = Object.fromEntries(Object.entries(current.pending[field] || {}).filter(
            ([key, value]) => !(Object.hasOwn(batch[field] || {}, key) && JSON.stringify(batch[field][key]) === JSON.stringify(value))
          ));
          if (Object.keys(outstanding).length) current.pending[field] = outstanding;
          else delete current.pending[field];
        }
        persist(current);
        if (session !== current) return;
        current.writing = false;
        const latest = (committed?.revision ?? 0) < current.revision ? current.latestRecord : committed;
        applyRecord(current, latest);
        updateStatus('학습 기록 동기화됨');
        flush(current);
      })
      .catch(() => {
        current.writing = false;
        if (session !== current) return;
        updateStatus('동기화 대기 중 · 이 브라우저에 저장됨');
        clearTimeout(current.retry);
        current.retry = setTimeout(() => flush(current), 10000);
      });
  }

  function recordLocal() {
    if (!session || (!session.ready && !session.previouslySynced)) return;
    const next = readLocal();
    const changes = changesBetween(session.baseline, next);
    session.baseline = next;
    if (!Object.keys(changes).length) return;
    session.pending = {...session.pending};
    for (const field of Object.keys(changes)) {
      session.pending[field] = {...session.pending[field], ...changes[field]};
    }
    persist(session);
    flush(session);
  }

  async function join(current) {
    if (session !== current || current.ready || current.joining) return;
    current.joining = true;
    updateStatus('클라우드 기록 확인 중…');
    try {
      // Create the account record once. An older device joining later reads it.
      const initial = await backend.change(current.uid, record => record ?? readLocal());
      if (session !== current) return;
      current.revision = initial.revision ?? 0;
      current.latestRecord = initial;
      current.baseline = overlay(initial, current.pending);
      current.ready = true;
      applyRemote(current.baseline);
      try { localStorage.setItem(current.outbox + ':linked', 'yes'); } catch {}
      current.stop = backend.watch(current.uid, record => applyRecord(current, record), () => {
        if (session === current) updateStatus('동기화 연결 실패 · 이 브라우저에 저장됨');
      });
      updateStatus('학습 기록 동기화됨');
      flush(current);
    } catch {
      if (session === current) {
        updateStatus('동기화 대기 중 · 이 브라우저에 저장됨');
        current.retry = setTimeout(() => join(current), 10000);
      }
    } finally {
      current.joining = false;
    }
  }

  backend.watchAuth(user => {
    session?.stop?.();
    clearTimeout(session?.retry);
    session = undefined;
    button.disabled = false;
    button.textContent = user ? '동기화 로그아웃' : 'Google로 동기화';
    if (!user) {
      updateStatus('이 브라우저에 저장됨');
      return;
    }
    const outbox = `gre-sprint-sync:${backend.projectId}:${user.uid}`;
    session = {uid: user.uid, outbox, pending: restorePending(outbox), baseline: readLocal()};
    try { session.previouslySynced = localStorage.getItem(outbox + ':linked') === 'yes'; } catch {}
    join(session);
  });

  button.onclick = async () => {
    if (authBusy) return;
    authBusy = true;
    button.disabled = true;
    try {
      if (backend.signedIn()) await backend.signOut();
      else await backend.signIn();
    } catch {
      updateStatus('로그인에 실패했습니다. 다시 시도해 주세요.');
    } finally {
      authBusy = false;
      button.disabled = false;
    }
  };
  window.addEventListener('online', () => {
    if (!session) return;
    clearTimeout(session.retry);
    if (session.ready) flush(session);
    else join(session);
  });
  return recordLocal;
}

async function firebaseBackend() {
  const response = await fetch('./firebase-config.json', {cache: 'no-store'});
  if (!response.ok) throw new Error('Firebase config unavailable');
  const config = await response.json();
  if (!config.projectId || !config.authDomain || !config.apiKey || !config.appId) throw new Error('Incomplete Firebase config');

  const base = 'https://www.gstatic.com/firebasejs/11.10.0';
  const [appSdk, authSdk, dbSdk] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const app = appSdk.initializeApp(config);
  const auth = authSdk.getAuth(app);
  const db = dbSdk.getFirestore(app);
  const accountDoc = uid => dbSdk.doc(db, 'studyProgress', uid);
  function decode(record) {
    if (!record) return undefined;
    const {[revisionKey]: revision = 0, ...rounds} = record.rounds ?? {};
    return {marks: record.marks ?? {}, rounds, revision};
  }
  return {
    projectId: config.projectId,
    watchAuth: receive => authSdk.onAuthStateChanged(auth, receive),
    signedIn: () => !!auth.currentUser,
    signIn: () => authSdk.signInWithPopup(auth, new authSdk.GoogleAuthProvider()),
    signOut: () => authSdk.signOut(auth),
    change: (uid, transform) => dbSdk.runTransaction(db, async transaction => {
      const doc = accountDoc(uid);
      const previous = decode((await transaction.get(doc)).data());
      const next = transform(previous);
      if (next === previous) return next;
      // Timestamps are intentionally avoided since transactions can be retried.
      const revision = Math.max(previous?.revision ?? 0, Date.now()) + 1;
      transaction.set(doc, {marks: next.marks, rounds: {...next.rounds, [revisionKey]: revision}});
      return {...next, revision};
    }),
    watch: (uid, receive, error) => dbSdk.onSnapshot(accountDoc(uid), {includeMetadataChanges: true}, snapshot => {
      if (!snapshot.metadata.hasPendingWrites && !snapshot.metadata.fromCache) receive(decode(snapshot.data()));
    }, error),
  };
}
