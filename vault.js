// 본인정보와 인증서 암호 보관함. 서비스 워커, 설정 페이지, 암호화 암호 입력 창이 함께 사용한다
const VAULT_MODES = ['always', 'session', 'device'];
const VAULT_DB_NAME = 'hometax-cert-v2';
const VAULT_DB_VERSION = 2;
const VAULT_STORE = 'vault';
const VAULT_RECORD_KEY = 'record';
const VAULT_UNLOCKED_KEY = 'vaultUnlocked';
const PROFILE_RECORD_KEY = 'profile';
const CONSENT_KEY = 'consent';
const CONSENT_VERSION = 1; // 안내 내용이 바뀌면 올려서 다시 동의를 받는다

// 보관 기한의 상한: 오늘로부터 1년 뒤 날짜의 마지막 순간
function vaultMaxExpiry() {
  const now = new Date();
  const limit = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate(), 23, 59, 59, 999);
  // 2월 29일의 1년 뒤는 3월 1일로 넘어가므로 2월 말일로 맞춘다
  if (limit.getMonth() !== now.getMonth()) limit.setDate(0);
  return limit.getTime();
}

function vaultDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    // 스토어를 새로 만들어, 복호화 키가 함께 저장된 이전 형식의 레코드가 남지 않게 한다
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(VAULT_STORE)) db.deleteObjectStore(VAULT_STORE);
      db.createObjectStore(VAULT_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function vaultTransaction(mode, work) {
  const db = await vaultDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, mode);
      const request = work(tx.objectStore(VAULT_STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    });
  } finally {
    db.close();
  }
}

// 레코드를 읽는 유일한 경로. 기한이 지난 레코드는 지우고 없는 것으로 취급한다
async function vaultRecord() {
  const record = await vaultTransaction('readonly', (store) => store.get(VAULT_RECORD_KEY));
  if (!record) return null;
  if (Date.now() >= record.expiresAt) {
    await vaultDelete();
    return null;
  }
  return record;
}

// 방식과 만료 시각을 인증 데이터로 묶어, 저장된 값을 고치면 복호화가 실패하게 한다
function vaultCipher(iv, mode, expiresAt) {
  return {
    name: 'AES-GCM',
    iv,
    additionalData: new TextEncoder().encode(`${mode}:${expiresAt}`),
  };
}

async function vaultDeriveKey(passphrase, salt) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function vaultDecrypt(record, key) {
  const plain = await crypto.subtle.decrypt(
    vaultCipher(record.iv, record.mode, record.expiresAt),
    key,
    record.data,
  );
  return new TextDecoder().decode(plain);
}

async function vaultStatus() {
  const record = await vaultRecord();
  return record ? { mode: record.mode, expiresAt: record.expiresAt } : null;
}

async function vaultSave({ certPassword, passphrase, mode, expiresAt }) {
  await requireConsent();
  if (!VAULT_MODES.includes(mode)) {
    throw new Error('사용 방식을 선택해 주세요.');
  }
  if (typeof certPassword !== 'string' || certPassword.length < 1 || certPassword.length > 256) {
    throw new Error('인증서 암호를 1자 이상 256자 이하로 입력해 주세요.');
  }
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > vaultMaxExpiry()) {
    throw new Error('보관 기한은 오늘부터 최대 1년 이내로 선택해 주세요.');
  }
  if (mode !== 'device') {
    if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 256) {
      throw new Error('암호화 암호를 12자 이상 256자 이하로 입력해 주세요.');
    }
    if (passphrase === certPassword) {
      throw new Error('암호화 암호는 인증서 암호와 다르게 설정해 주세요.');
    }
  }

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const record = { mode, iv, expiresAt };
  let key;
  if (mode === 'device') {
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    record.key = key;
  } else {
    record.salt = crypto.getRandomValues(new Uint8Array(16));
    key = await vaultDeriveKey(passphrase, record.salt);
  }
  record.data = await crypto.subtle.encrypt(
    vaultCipher(iv, mode, expiresAt),
    key,
    new TextEncoder().encode(certPassword),
  );

  await vaultTransaction('readwrite', (store) => store.put(record, VAULT_RECORD_KEY));
  await chrome.storage.session.remove(VAULT_UNLOCKED_KEY);
}

// 암호화 암호 없이 얻을 수 있는 평문. 없으면 null
async function vaultRead() {
  const record = await vaultRecord();
  if (!record) return null;
  if (record.mode === 'device') return vaultDecrypt(record, record.key);
  if (record.mode === 'session') {
    const stored = await chrome.storage.session.get(VAULT_UNLOCKED_KEY);
    const unlocked = stored[VAULT_UNLOCKED_KEY];
    return typeof unlocked === 'string' ? unlocked : null;
  }
  return null;
}

async function vaultOpen(passphrase) {
  const record = await vaultRecord();
  if (!record) {
    throw new Error('저장된 인증서 암호가 없습니다. 설정 페이지에서 저장해 주세요.');
  }
  if (record.mode === 'device') return vaultDecrypt(record, record.key);

  let certPassword;
  try {
    const key = await vaultDeriveKey(passphrase, record.salt);
    certPassword = await vaultDecrypt(record, key);
  } catch {
    throw new Error('암호화 암호가 올바르지 않습니다.');
  }
  if (record.mode === 'session') {
    await chrome.storage.session.set({ [VAULT_UNLOCKED_KEY]: certPassword });
  }
  return certPassword;
}

async function vaultDelete() {
  await vaultTransaction('readwrite', (store) => store.delete(VAULT_RECORD_KEY));
  await chrome.storage.session.remove(VAULT_UNLOCKED_KEY);
}

// ---------- 저장 동의 ----------
async function consentRead() {
  const { [CONSENT_KEY]: consent } = await chrome.storage.local.get(CONSENT_KEY);
  return consent?.version === CONSENT_VERSION ? consent : null;
}

async function consentSave() {
  await chrome.storage.local.set({ [CONSENT_KEY]: { version: CONSENT_VERSION, agreedAt: Date.now() } });
}

async function requireConsent() {
  if (!await consentRead()) throw new Error('설정 페이지에서 안내를 확인하고 먼저 동의해 주세요.');
}

// ---------- 네이버 간편인증 정보 ----------
// 추출할 수 없는 키로 암호화해 저장한다. 키도 같은 프로필에 있으므로 프로필 접근까지 막지는 못한다
function profileCipher(iv) {
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(PROFILE_RECORD_KEY) };
}

async function profileSave({ name, birth, phone }) {
  await requireConsent();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const data = await crypto.subtle.encrypt(
    profileCipher(iv),
    key,
    new TextEncoder().encode(JSON.stringify({ name, birth, phone })),
  );
  await vaultTransaction('readwrite', (store) => store.put({ iv, key, data }, PROFILE_RECORD_KEY));
}

// 동의하지 않았거나 저장한 값이 없으면 null
async function profileRead() {
  if (!await consentRead()) return null;
  const record = await vaultTransaction('readonly', (store) => store.get(PROFILE_RECORD_KEY));
  if (!record) return null;
  const plain = await crypto.subtle.decrypt(profileCipher(record.iv), record.key, record.data);
  return JSON.parse(new TextDecoder().decode(plain));
}

async function profileDelete() {
  await vaultTransaction('readwrite', (store) => store.delete(PROFILE_RECORD_KEY));
}

// 동의 철회: 이 확장 프로그램이 저장한 모든 것을 지운다
async function deleteEverything() {
  await vaultDelete();
  await profileDelete();
  await chrome.storage.local.clear();
}
