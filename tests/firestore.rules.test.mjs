import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';

let env;
const email = nick => ({ email: `${nick}@users.geltcode.local` });
const user = (uid, nick = uid) => env.authenticatedContext(uid, email(nick)).firestore();
before(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-geltcode',
        firestore: { rules: readFileSync('firestore.rules', 'utf8') }
    });
});
beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await setDoc(doc(db, 'usernames', 'alice'), { uid: 'uid-a' });
        await setDoc(doc(db, 'saves', 'alice'), { data: '{"xp":42}' });
        await setDoc(doc(db, 'passwords', 'legacy'), { pwdHash: 'legacy-hash' });
        await setDoc(doc(db, 'saves', 'legacy'), { data: '{"xp":99}' });
        await setDoc(doc(db, 'saves', 'orphan'), { data: '{"xp":17}' });
    });
});
after(async () => { await env?.cleanup(); });

test('anonymous cannot create, update or delete legacy passwords', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(db, 'passwords', 'x'), { pwdHash: 'attacker' }));
    await assertFails(setDoc(doc(db, 'passwords', 'legacy'), { pwdHash: 'attacker' }));
    await assertFails(deleteDoc(doc(db, 'passwords', 'legacy')));
});
test('anonymous cannot write or read saves', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(db, 'saves', 'x'), { data: '{}' }));
    await assertFails(setDoc(doc(db, 'saves', 'alice'), { data: '{}' }));
    await assertFails(getDoc(doc(db, 'saves', 'alice')));
});
test('user B cannot read or overwrite user A save', async () => {
    const db = user('uid-b', 'bob');
    await assertFails(getDoc(doc(db, 'saves', 'alice')));
    await assertFails(setDoc(doc(db, 'saves', 'alice'), { data: '{}' }));
    await assertFails(deleteDoc(doc(db, 'saves', 'alice')));
});
test('user B cannot overwrite, delete or claim user A username', async () => {
    const db = user('uid-b', 'alice');
    await assertFails(setDoc(doc(db, 'usernames', 'alice'), { uid: 'uid-b' }));
    await assertFails(deleteDoc(doc(db, 'usernames', 'alice')));
});
test('owner can read and write own save', async () => {
    const db = user('uid-a', 'alice');
    await assertSucceeds(getDoc(doc(db, 'saves', 'alice')));
    await assertSucceeds(setDoc(doc(db, 'saves', 'alice'), { data: '{"xp":43}' }));
});
test('new user can claim matching nickname and save, but cannot reassign it', async () => {
    const db = user('uid-b', 'bob');
    await assertSucceeds(setDoc(doc(db, 'usernames', 'bob'), { uid: 'uid-b' }));
    await assertSucceeds(setDoc(doc(db, 'saves', 'bob'), { data: '{}' }));
    await assertFails(setDoc(doc(db, 'usernames', 'bob'), { uid: 'uid-c' }));
});
test('claim requires authentication, matching email, uid and exact fields', async () => {
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'usernames', 'x'), { uid: 'x' }));
    const db = user('uid-b', 'bob');
    await assertFails(setDoc(doc(db, 'usernames', 'carol'), { uid: 'uid-b' }));
    await assertFails(setDoc(doc(db, 'usernames', 'bob'), { uid: 'uid-a' }));
    await assertFails(setDoc(doc(db, 'usernames', 'bob'), { uid: 'uid-b', admin: true }));
});
test('legacy account cannot be stolen by creating its synthetic Auth email', async () => {
    const db = user('attacker', 'legacy');
    await assertFails(setDoc(doc(db, 'usernames', 'legacy'), { uid: 'attacker' }));
    await assertFails(getDoc(doc(db, 'saves', 'legacy')));
    await assertFails(setDoc(doc(db, 'saves', 'legacy'), { data: '{}' }));
    await assertFails(deleteDoc(doc(db, 'passwords', 'legacy')));
});
test('orphan legacy save and developer names cannot be claimed', async () => {
    for (const nick of ['orphan', 'imperor', 'eenot']) {
        await assertFails(setDoc(doc(user('attacker', nick), 'usernames', nick), { uid: 'attacker' }));
    }
});
test('legacy hashes cannot be fetched or enumerated; authenticated writes denied', async () => {
    for (const db of [env.unauthenticatedContext().firestore(), user('uid-a', 'alice')]) {
        await assertFails(getDoc(doc(db, 'passwords', 'legacy')));
        await assertFails(getDocs(collection(db, 'passwords')));
        await assertFails(setDoc(doc(db, 'passwords', 'legacy'), { pwdHash: 'attacker' }));
        await assertFails(setDoc(doc(db, 'passwords', 'x'), { pwdHash: 'attacker' }));
    }
});
test('administrative migration preserves existing save and permits owner cleanup only', async () => {
    await env.withSecurityRulesDisabled(context =>
        setDoc(doc(context.firestore(), 'usernames', 'legacy'), { uid: 'migrated-uid' }));
    const db = user('migrated-uid', 'legacy');
    const snap = await assertSucceeds(getDoc(doc(db, 'saves', 'legacy')));
    if (JSON.parse(snap.data().data).xp !== 99) throw new Error('Legacy progress lost');
    await assertSucceeds(deleteDoc(doc(db, 'passwords', 'legacy')));
    await assertSucceeds(setDoc(doc(db, 'saves', 'legacy'), { data: '{"xp":100}' }));
});
test('collections cannot be enumerated', async () => {
    const db = user('uid-a', 'alice');
    await assertFails(getDocs(collection(db, 'usernames')));
    await assertFails(getDocs(collection(db, 'saves')));
});
