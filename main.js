const startButton = document.getElementById('start');
const statusEl = document.getElementById('status');

// 서비스 워커가 보내는 진행 상황
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'progress') statusEl.textContent = message.text;
});

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  statusEl.textContent = '진행 중...';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'startAutoLogin' });
    statusEl.textContent = result?.text || '완료';
  } catch (error) {
    statusEl.textContent = '실행 실패: ' + error.message;
  } finally {
    startButton.disabled = false;
  }
});

document.getElementById('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById('openStar').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'starOpen' });
});
