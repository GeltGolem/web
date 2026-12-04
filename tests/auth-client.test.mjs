import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

function client(options = {}) {
    const calls = [];
    const auth = {
        currentUser: options.currentUser || null,
        authStateReady: async () => {}
    };
    const snapshot = (exists, data) => ({ exists: () => exists, data: () => data });
    const user = { uid: 'uid-a', email: 'alice@users.geltcode.local' };
    const window = { dispatchEvent() {} };
    const sdk = {
        window, Event: class {}, console,
        initializeApp: () => ({}), getFirestore: () => ({}), getAuth: () => auth,
        doc: (_, collection, nick) => `${collection}/${nick}`,
        setDoc: async (...args) => { calls.push(['save', ...args]); },
        getDoc: async ref => {
            calls.push(['get', ref]);
            if (options.readError) throw new Error('offline');
            return ref.startsWith('usernames/')
                ? snapshot(!options.missingClaim, { uid: options.claimUid || 'uid-a' })
                : snapshot(!options.emptySave, { data: '{"xp":99}' });
        },
        signInWithEmailAndPassword: async (_, email, password) => {
            calls.push(['signIn', email, password]);
            if (options.signInError) throw Object.assign(new Error('signIn failed'), { code: options.signInError });
            auth.currentUser = user;
            return { user };
        },
        createUserWithEmailAndPassword: async (_, email, password) => {
            calls.push(['createUser', email, password]);
            auth.currentUser = user;
            return { user };
        },
        runTransaction: async (_, callback) => {
            if (options.claimError) throw Object.assign(new Error('claim denied'), { code: 'permission-denied' });
            await callback({
                get: async () => snapshot(!!options.existingClaim, {}),
                set: (...args) => calls.push(['claim', ...args])
            });
        },
        deleteUser: async () => { calls.push(['deleteUser']); auth.currentUser = null; },
        signOut: async () => { calls.push(['signOut']); auth.currentUser = null; }
    };
    const source = readFileSync('js/firebase.js', 'utf8').replace(/^import .*;\n/gm, '');
    runInNewContext(source, sdk);
    return { fb: window._fb, calls, auth };
}

test('sign-in uses normalized synthetic email and plaintext password only with Auth', async () => {
    const { fb, calls } = client();
    await fb.signIn('AL!Ice', 'my password');
    assert.deepEqual(calls[0], ['signIn', 'alice@users.geltcode.local', 'my password']);
    assert.ok(calls.every(call => !String(call[1]).startsWith('passwords/')));
    assert.equal(fb.checkPwd, undefined);
    assert.equal(fb.savePwd, undefined);
});
test('sign-in network and credential errors fail closed without legacy lookup', async () => {
    for (const code of ['auth/invalid-credential', 'auth/user-not-found', 'auth/network-request-failed']) {
        const { fb, calls } = client({ signInError: code });
        await assert.rejects(fb.signIn('alice', 'wrong'), { code });
        assert.equal(calls.length, 1);
        assert.equal(await fb.saveCloud('alice', { xp: 0 }), false);
    }
});
test('unclaimed Auth email cannot log into a legacy nickname', async () => {
    const { fb, calls } = client({ missingClaim: true });
    await assert.rejects(fb.signIn('alice', 'password'), { code: 'account/migration-required' });
    assert.deepEqual(calls.at(-1), ['signOut']);
});
test('claim uid must match authenticated user', async () => {
    const { fb } = client({ claimUid: 'attacker' });
    await assert.rejects(fb.signIn('alice', 'password'), { code: 'account/migration-required' });
});
test('registration claims uid atomically, then allows own save', async () => {
    const { fb, calls } = client();
    await fb.register('ALIce', 'password');
    const claim = calls.find(call => call[0] === 'claim');
    assert.equal(claim[1], 'usernames/alice');
    assert.equal(claim[2].uid, 'uid-a');
    assert.equal(await fb.saveCloud('alice', { xp: 7 }), true);
    assert.equal(calls.at(-1)[1], 'saves/alice');
});
test('failed legacy/racing claim removes only newly created Auth user', async () => {
    for (const options of [{ claimError: true }, { existingClaim: true }]) {
        const { fb, calls } = client(options);
        await assert.rejects(fb.register('alice', 'password'));
        assert.deepEqual(calls.at(-1), ['deleteUser']);
        assert.equal(await fb.saveCloud('alice', { xp: 0 }), false);
    }
});
test('reserved, empty and weak registrations do not create Auth accounts', async () => {
    const { fb, calls } = client();
    for (const [nick, pwd] of [['!!!', 'password'], ['imperor', 'password'], ['eenot', 'password'], ['alice', '12345']]) {
        await assert.rejects(fb.register(nick, pwd));
    }
    assert.equal(calls.length, 0);
});
test('anonymous and wrong-account autosaves stay local', async () => {
    for (const options of [{}, { currentUser: { uid: 'uid-b', email: 'bob@users.geltcode.local' } }]) {
        const { fb, calls } = client(options);
        assert.equal(await fb.saveCloud('alice', { xp: 0 }), false);
        assert.equal(calls.length, 0);
    }
});
test('autosave waits until existing cloud progress is installed by reload', async () => {
    const { fb, calls } = client();
    await fb.signIn('alice', 'password');
    assert.equal(await fb.saveCloud('alice', { xp: 0 }), false);
    const data = await fb.loadCloud('alice');
    assert.equal(data.xp, 99);
    assert.equal(await fb.saveCloud('alice', { xp: 0 }), false);
    assert.ok(calls.every(call => call[0] !== 'save'));
});
test('failed cloud read is not an empty save', async () => {
    const { fb } = client({ readError: true, currentUser: { uid: 'uid-a', email: 'alice@users.geltcode.local' } });
    await assert.rejects(fb.loadCloud('alice'), /offline/);
});

function loginFlow(fb) {
    const elements = {
        'pwd-modal-input': { value: 'password', disabled: false },
        'pwd-modal-error': { textContent: '' }
    };
    const calls = [];
    const context = {
        document: { getElementById: id => elements[id] },
        window: { _fb: fb, changePage: () => calls.push('page') },
        _pendingSetupUsername: 'alice', _pendingSetupName: 'Alice', _pendingSetupBio: '',
        mascotEvent() {}, vibrateWrong() {},
        accountErrorMessage: error => error.message,
        closePasswordLoginModal: () => calls.push('close'),
        localStorage: { setItem: () => calls.push('localWrite') },
        applyUsername: () => calls.push('apply'),
        showToast() {}, setTimeout() {}, location: {}, SAVE_KEY: 'save'
    };
    const source = readFileSync('js/main.js', 'utf8');
    const flow = source.slice(source.indexOf('async function confirmPasswordLogin()'), source.indexOf('\nfunction applyUsername('));
    runInNewContext(flow + '\nthis.login = confirmPasswordLogin;', context);
    return { login: context.login, elements, calls };
}
test('UI does not log in on Firebase missing, Auth errors or cloud read errors', async () => {
    for (const fb of [
        undefined,
        { signIn: async () => { throw new Error('wrong'); } },
        { signIn: async () => {}, loadCloud: async () => { throw new Error('offline'); } }
    ]) {
        const { login, elements, calls } = loginFlow(fb);
        await login();
        assert.equal(elements['pwd-modal-input'].disabled, false);
        assert.ok(elements['pwd-modal-error'].textContent);
        assert.deepEqual(calls, []);
    }
});

test('sign-in with an empty owned save enables first save after loading', async () => {
    const { fb } = client({ emptySave: true });
    await fb.signIn('alice', 'password');
    assert.equal(await fb.loadCloud('alice'), null);
    assert.equal(await fb.saveCloud('alice', { xp: 1 }), true);
});
