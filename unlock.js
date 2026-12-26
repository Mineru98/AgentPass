// 인증서 암호를 입력할 홈택스 탭
const targetTabId = Number(new URLSearchParams(location.search).get('tab'));
const passInput = document.getElementById('unlockPass');
const statusEl = document.getElementById('unlockStatus');

let busy = false;
document.getElementById('unlockForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const passphrase = passInput.value;
  passInput.value = '';
  statusEl.textContent = '확인 중...';
  try {
    let certPassword;
    try {
      certPassword = await vaultOpen(passphrase);
    } catch (error) {
      statusEl.textContent = error.message;
      return;
    }
    const filled = await certFill(targetTabId, certPassword).catch(() => false);
    if (filled) {
      window.close();
      return;
    }
    statusEl.textContent = '자동 입력에 실패했습니다. 홈택스 화면에서 직접 입력해 주세요.';
  } finally {
    busy = false;
  }
});
