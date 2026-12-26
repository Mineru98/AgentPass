const $ = (id) => document.getElementById(id);

// 암호 입력칸마다 보기 버튼을 붙인다
const PASSWORD_FIELDS = ['certPassword', 'vaultPass', 'vaultConfirm'];
PASSWORD_FIELDS.forEach((id) => {
  const input = $(id);
  const wrap = document.createElement('div');
  wrap.className = 'password-wrap';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reveal';
  const render = (shown) => {
    const label = shown ? '암호 숨기기' : '암호 보기';
    input.type = shown ? 'text' : 'password';
    button.textContent = shown ? '숨기기' : '보기';
    button.setAttribute('aria-pressed', String(shown));
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  render(false);
  input.before(wrap);
  wrap.append(input, button);
  button.addEventListener('click', () => render(input.type === 'password'));
});

// 네이버 간편인증 정보: 입력하는 즉시 암호화해 저장. 빠르게 입력해도 순서가 바뀌지 않게 차례로 저장한다
const naverStatus = $('naverStatus');
let naverSaving = Promise.resolve();
const naverEntries = [['name', 'naverName'], ['birth', 'naverBirth'], ['phone', 'naverPhone']]
  .map(([key, id]) => [key, $(id)]);
naverEntries.forEach(([, input]) => {
  input.addEventListener('input', () => {
    const value = Object.fromEntries(naverEntries.map(([k, el]) => [k, el.value]));
    const empty = !Object.values(value).some(Boolean);
    naverSaving = naverSaving.then(() => (empty ? profileDelete() : profileSave(value))).then(
      () => { naverStatus.textContent = empty ? '저장한 정보를 지웠습니다' : '암호화해 저장했습니다'; },
      () => { naverStatus.textContent = '저장에 실패했습니다'; },
    );
  });
});
profileRead().then((profile) => {
  naverEntries.forEach(([key, input]) => { input.value = profile?.[key] || ''; });
}).catch(() => { naverStatus.textContent = '저장된 정보를 불러오지 못했습니다'; });

// 공인인증서 암호
const vaultStatusEl = $('vaultStatus');
const expiryInput = $('vaultExpiry');
const modeInputs = [...document.querySelectorAll('input[name="vaultMode"]')];

const selectedMode = () => modeInputs.find((input) => input.checked)?.value;
const modeLabel = (mode) => modeInputs
  .find((input) => input.value === mode)
  ?.closest('label')
  .querySelector('strong')
  .textContent;

// 타임스탬프를 date 입력칸의 값(로컬 날짜)으로 바꾼다
const toDateValue = (timestamp) => {
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// date 입력칸의 값을 그날의 마지막 순간(로컬) 타임스탬프로 바꾼다
const endOfDay = (dateValue) => {
  const [year, month, day] = dateValue.split('-').map(Number);
  return new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
};

const clearPasswords = () => PASSWORD_FIELDS.forEach((id) => { $(id).value = ''; });

const renderMode = () => { $('vaultPassFields').hidden = selectedMode() === 'device'; };

async function renderVault(message) {
  const saved = await vaultStatus();
  $('vaultDelete').hidden = !saved;
  if (message) {
    vaultStatusEl.textContent = message;
  } else if (saved) {
    vaultStatusEl.textContent = `저장됨: ${modeLabel(saved.mode)}, ${toDateValue(saved.expiresAt)}까지 보관`;
  } else {
    vaultStatusEl.textContent = '저장된 인증서 암호가 없습니다.';
  }
}

let vaultBusy = false;
function bindVaultButton(id, action) {
  $(id).addEventListener('click', async (event) => {
    if (!event.isTrusted || vaultBusy) return;
    vaultBusy = true;
    try {
      await action();
    } catch (error) {
      vaultStatusEl.textContent = error.message;
    } finally {
      vaultBusy = false;
    }
  });
}

bindVaultButton('vaultSave', async () => {
  const mode = selectedMode();
  const passphrase = $('vaultPass').value;
  if (mode !== 'device' && passphrase !== $('vaultConfirm').value) {
    throw new Error('암호화 암호 확인이 일치하지 않습니다.');
  }
  await vaultSave({
    certPassword: $('certPassword').value,
    passphrase,
    mode,
    expiresAt: endOfDay(expiryInput.value),
  });
  clearPasswords();
  await renderVault();
});

bindVaultButton('vaultDelete', async () => {
  await vaultDelete();
  clearPasswords();
  await renderVault('저장된 인증서 암호를 삭제했습니다.');
});

expiryInput.min = toDateValue(Date.now());
expiryInput.max = toDateValue(vaultMaxExpiry());
expiryInput.value = expiryInput.max;
modeInputs.forEach((input) => input.addEventListener('change', renderMode));
renderMode();
renderVault().catch(() => { vaultStatusEl.textContent = '저장 상태를 확인하지 못했습니다.'; });

// 저장 동의: 동의하기 전에는 입력칸을 보여 주지 않는다
async function renderConsent() {
  const consent = await consentRead();
  $('consentCard').hidden = !!consent;
  $('settings').hidden = !consent;
  if (consent) $('consentInfo').textContent = `${toDateValue(consent.agreedAt)}에 정보 저장과 자동 입력에 동의했습니다. 철회하면 이름, 생년월일, 휴대폰 번호, 인증서 암호, 버튼 위치, 사용 횟수를 모두 지웁니다.`;
}

$('consentAgree').addEventListener('click', async (event) => {
  if (!event.isTrusted) return;
  try {
    await consentSave();
    await renderConsent();
  } catch {
    $('consentStatus').textContent = '동의를 저장하지 못했습니다. 다시 시도해 주세요.';
  }
});

$('deleteEverything').addEventListener('click', async (event) => {
  if (!event.isTrusted || !confirm('동의를 철회하고 저장한 정보를 모두 지울까요?')) return;
  try {
    await naverSaving;
    await deleteEverything();
    location.reload();
  } catch {
    $('consentInfo').textContent = '모두 지우지 못했습니다. 다시 시도해 주세요.';
  }
});

renderConsent().catch(() => { $('consentCard').hidden = false; });

// 메인 페이지로 돌아가기
$('openMain').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'openMainPage' });
});
