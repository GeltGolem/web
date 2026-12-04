import { initializeApp } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-app.js";
import { getFirestore, doc, setDoc, getDoc, runTransaction } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-firestore.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, deleteUser, signOut } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyChEIqqIPJPqlGoobvAXPRYCFoTpGssVR0",
    authDomain: "gelt-3cb09.firebaseapp.com",
    projectId: "gelt-3cb09",
    storageBucket: "gelt-3cb09.firebasestorage.app",
    messagingSenderId: "66252986689",
    appId: "1:66252986689:web:636a32eca15440845629c0"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const normalizeNick = username => (username || '').toLowerCase().replace(/[^a-z0-9_.]/g, '');
const emailFor = nick => `${nick}@users.geltcode.local`;
// Prevent background autosaves from overwriting progress while switching accounts.
let loadingAccount = false;

function accountError(code) {
    return Object.assign(new Error(code), { code });
}

async function ownNick(username) {
    await auth.authStateReady();
    const nick = normalizeNick(username);
    if (!nick || !auth.currentUser || auth.currentUser.email !== emailFor(nick)) {
        throw accountError('account/sign-in-required');
    }
    return nick;
}

window._fb = {
    async signIn(username, password) {
        const nick = normalizeNick(username);
        if (!nick) throw accountError('account/invalid-nickname');
        loadingAccount = true;
        await signInWithEmailAndPassword(auth, emailFor(nick), password);
        // An Auth email alone does not grant access to an old nickname.
        const snap = await getDoc(doc(db, 'usernames', nick));
        if (!snap.exists() || snap.data().uid !== auth.currentUser.uid) {
            await signOut(auth);
            throw accountError('account/migration-required');
        }
    },
    async register(username, password) {
        const nick = normalizeNick(username);
        if (!nick) throw accountError('account/invalid-nickname');
        if (['imperor', 'eenot'].includes(nick)) throw accountError('account/reserved-nickname');
        if (password.length < 6) throw accountError('auth/weak-password');
        loadingAccount = true;
        const credential = await createUserWithEmailAndPassword(auth, emailFor(nick), password);
        try {
            await runTransaction(db, async transaction => {
                const ref = doc(db, 'usernames', nick);
                if ((await transaction.get(ref)).exists()) throw accountError('auth/email-already-in-use');
                transaction.set(ref, { uid: credential.user.uid });
            });
            loadingAccount = false;
        } catch (error) {
            // Do not strand a newly created Auth email when a legacy nickname
            // is protected by rules or another registration wins the race.
            try { await deleteUser(credential.user); }
            catch (cleanupError) { console.error('FB registration cleanup:', cleanupError); }
            throw error;
        }
    },
    async saveCloud(username, data) {
        try {
            if (loadingAccount) return false;
            const nick = await ownNick(username);
            if (loadingAccount) return false;
            await setDoc(doc(db, 'saves', nick), { data: JSON.stringify(data), updatedAt: Date.now() });
            return true;
        } catch (error) {
            if (error.code !== 'account/sign-in-required') console.error('FB save:', error);
            return false;
        }
    },
    async loadCloud(username) {
        const nick = await ownNick(username);
        const snap = await getDoc(doc(db, 'saves', nick));
        const data = snap.exists() ? JSON.parse(snap.data().data) : null;
        // Existing cloud data is installed by a page reload. Keep autosaves
        // paused until then so the previous in-memory profile cannot win.
        loadingAccount = data !== null;
        return data;
    },
    async usernameExists(username) {
        const nick = normalizeNick(username);
        if (!nick) throw accountError('account/invalid-nickname');
        return (await getDoc(doc(db, 'usernames', nick))).exists();
    }
};
window._fbReady = true;
window.dispatchEvent(new Event('fbready'));
