// 오른쪽에서 펼쳐 사용하는 홈택스 실행 버튼과 상태 토스트
const host = document.createElement('div');
host.id = 'hometax-floating-launcher';
host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:12px;top:80px';
const root = host.attachShadow({ mode: 'closed' });
const style = document.createElement('style');
style.textContent = ".bar,.status{font:14px/1.5 'Toss Product Sans',Pretendard,-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;letter-spacing:-.01em}" + '.bar{display:flex;align-items:stretch;min-height:44px;background:#fff;border:1px solid #e5e8eb;border-radius:16px;overflow:hidden;box-shadow:0 8px 24px rgba(0,23,51,.16)}' + 'button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;appearance:none;border:0;margin:0;padding:0;font:inherit;letter-spacing:inherit;line-height:1;cursor:pointer;transition:background .15s,transform .1s}' + 'button:focus-visible{outline:2px solid #3182f6;outline-offset:-3px;border-radius:14px}' + '.toggle{width:36px;background:#fff;color:#3182f6;font-size:20px;font-weight:700}.toggle:hover{background:#f2f4f6}' + '.move{width:26px;background:#fff;color:#8b95a1;cursor:grab;touch-action:none}.move:hover{background:#f2f4f6}' + '.start{height:36px;padding:0 16px;border-radius:10px;background:#3182f6;color:#fff;font-weight:600;white-space:nowrap}.start:hover{background:#1b64da}.start:active{transform:scale(.97)}.start:focus-visible{outline-offset:2px;border-radius:10px}.start:disabled{opacity:.5;cursor:wait}' + '.start.weak{background:#e8f3ff;color:#1b64da}.start.weak:hover{background:#c9e2ff}' +
    '.status{position:fixed;right:20px;bottom:20px;box-sizing:border-box;max-width:min(360px,calc(100vw - 40px));padding:14px 18px;border-radius:16px;background:#333d4b;color:#fff;font-weight:500;word-break:keep-all;overflow-wrap:anywhere;box-shadow:0 8px 24px rgba(0,23,51,.24)}.status:empty{display:none}';
const bar = document.createElement('div');
bar.className = 'bar';
const toggle = document.createElement('button');
toggle.type = 'button';
toggle.className = 'toggle';
toggle.textContent = '›';
toggle.setAttribute('aria-label', '홈택스 버튼 펼치기');
toggle.setAttribute('aria-expanded', 'false');
const handle = document.createElement('button');
handle.type = 'button';
handle.className = 'move';
handle.textContent = '⋮⋮';
handle.title = '드래그 또는 방향키로 이동';
handle.setAttribute('aria-label', '홈택스 버튼 위치 이동');
const start = document.createElement('button');
start.type = 'button';
start.className = 'start';
start.textContent = '홈택스 로그인';
start.title = '저장한 정보를 입력하고 필수 동의 항목을 체크한 뒤 네이버 인증을 요청';
const status = document.createElement('span');
status.className = 'status';
status.setAttribute('role', 'status');
let statusTimer;
const showStatus = (text) => { if (text) hideStar(); status.textContent = text || ''; clearTimeout(statusTimer); if (text) statusTimer = setTimeout(() => { status.textContent = ''; }, 3000); };
root.append(style, bar, status);
const cert = document.createElement('button');
cert.type = 'button';
cert.textContent = '\uacf5\uc778\uc778\uc99d\uc11c';
cert.className = 'start weak';
style.textContent += 'button[hidden]{display:none!important}'; cert.hidden = true; cert.disabled = true; let certAvailableNow = false; let certBusy = false;
const actions = document.createElement('div');
actions.className = 'actions';
const invoice = document.createElement('button');
invoice.type = 'button';
invoice.className = 'start';
invoice.textContent = '전자세금발행';
invoice.title = '사업자 상태를 확인하고 전자세금계산서 발급 화면으로 이동';
invoice.hidden = true;
actions.append(start, invoice, cert);
style.textContent += '.actions{display:flex;flex-direction:column;justify-content:center;gap:6px;padding:6px 2px}.bar:not(.expanded) .actions{display:none}';
toggle.addEventListener('click', () => queueMicrotask(() => { cert.hidden = !certAvailableNow || !bar.classList.contains('expanded'); }));
cert.onclick = e => e.isTrusted && chrome.runtime.sendMessage({type:'CERT_FILL'}).then(r => showStatus(r.message));
bar.append(handle, actions, toggle);

document.documentElement.append(host);
const certTick = async () => { if (certBusy) return; certBusy = true; try { const r = document.visibilityState === 'visible' && await chrome.runtime.sendMessage({ type: 'CERT_AVAILABLE' }); const active = !!r?.available && host.isConnected && document.visibilityState === 'visible'; if (active && !certAvailableNow) { bar.classList.add('expanded'); toggle.textContent = '‹'; toggle.setAttribute('aria-expanded', 'true'); toggle.setAttribute('aria-label', '홈택스 버튼 접기'); if (host.style.right === 'auto') { const b = host.getBoundingClientRect(); place(b.left, b.top); } } certAvailableNow = active; cert.disabled = !active; cert.hidden = !active || !bar.classList.contains('expanded'); } catch { certAvailableNow = false; cert.disabled = true; cert.hidden = true; } finally { certBusy = false; } };
const certTimer = setInterval(() => { if (!host.isConnected) { clearInterval(certTimer); return; } certTick(); }, 800); certTick();

start.hidden = true; let loginBusy = false;
async function loginTick() { if (loginBusy) return; loginBusy = true; try { const loggedIn = await chrome.runtime.sendMessage({ type: 'homeTaxLoginState' }); if (typeof loggedIn === 'boolean') { start.hidden = loggedIn; invoice.hidden = !loggedIn; } } catch (_) {} finally { loginBusy = false; } }
const loginTimer = setInterval(() => { if (!host.isConnected) { clearInterval(loginTimer); return; } if (document.visibilityState === 'visible') loginTick(); }, 3000); loginTick();


function place(x, y) { const maxX = Math.max(0, innerWidth - host.offsetWidth); const maxY = Math.max(0, innerHeight - host.offsetHeight); host.style.right = 'auto'; host.style.left = `${Math.max(0, Math.min(x, maxX))}px`; host.style.top = `${Math.max(0, Math.min(y, maxY))}px`; }
const savePosition = () => { const r = host.getBoundingClientRect(); return chrome.storage.local.set({ hometaxPositionV3: { x: r.left, y: r.top } }).catch(() => { }); };
chrome.storage.local.get('hometaxPositionV3').then(({ hometaxPositionV3: p }) => { if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) place(p.x, p.y); }).catch(() => { });
window.addEventListener('resize', () => { if (host.style.right === 'auto') { const r = host.getBoundingClientRect(); place(r.left, r.top); } });
toggle.addEventListener('click', (e) => { if (!e.isTrusted) return; const expanded = bar.classList.toggle('expanded'); toggle.textContent = expanded ? '‹' : '›'; toggle.setAttribute('aria-expanded', String(expanded)); toggle.setAttribute('aria-label', expanded ? '홈택스 버튼 접기' : '홈택스 버튼 펼치기'); if (host.style.right === 'auto') { const r = host.getBoundingClientRect(); place(r.left, r.top); } });
let dragState = null;
handle.addEventListener('pointerdown', (e) => { if (!e.isTrusted || e.button !== 0) return; const r = host.getBoundingClientRect(); dragState = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top }; handle.setPointerCapture(e.pointerId); e.preventDefault(); });
handle.addEventListener('pointermove', (e) => { if (dragState && e.pointerId === dragState.id) place(e.clientX - dragState.dx, e.clientY - dragState.dy); });
handle.addEventListener('pointerup', (e) => { if (dragState && e.pointerId === dragState.id) { dragState = null; savePosition(); } });
handle.addEventListener('pointercancel', () => { dragState = null; });
handle.addEventListener('keydown', (e) => { const d = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key]; if (!d) return; e.preventDefault(); const r = host.getBoundingClientRect(); place(r.left + d[0], r.top + d[1]); savePosition(); });
let resetTimer;
// 로그인 후에도 전자세금발행 버튼을 써야 하므로 바를 유지하고 시작 버튼만 되돌린다
const scheduleReset = () => { clearTimeout(resetTimer); resetTimer = setTimeout(() => { start.disabled = false; loginTick(); }, 3000); };
const updateProgress = (msg) => { if (msg.type === 'hometaxProgress') { start.disabled = true; showStatus(msg.text); } else if (msg.type === 'hometaxFinished') scheduleReset(); else if (msg.type === 'hometaxInvoice') { invoice.disabled = !msg.done; showStatus(msg.text); } };
chrome.runtime.onMessage.addListener(updateProgress);
async function launch(e) { if (!e.isTrusted) return; start.disabled = true; showStatus('진행 중...'); let needsSetup = false; try { const result = await chrome.runtime.sendMessage({ type: 'startAutoLogin' }); needsSetup = !!result?.needsSetup; showStatus(result?.text || '완료'); } catch (err) { showStatus('실행 실패: ' + err.message); } finally { if (needsSetup) start.disabled = false; else scheduleReset(); } }
start.addEventListener('click', launch);
invoice.addEventListener('click', async (e) => {
  if (!e.isTrusted) return;
  invoice.disabled = true;
  showStatus('진행 중...');
  try { const result = await chrome.runtime.sendMessage({ type: 'openInvoice' }); showStatus(result?.text || '완료'); }
  catch (err) { showStatus('실행 실패: ' + err.message); }
  finally { invoice.disabled = false; }
});

// GitHub 별 요청 카드. 언제 보여 줄지는 서비스 워커(star.js)가 정한다
const star = document.createElement('section');
star.className = 'star';
star.hidden = true;
star.setAttribute('aria-label', 'GitHub 별 요청');
const starTitle = document.createElement('strong');
starTitle.textContent = 'AgentPass가 도움이 되었나요?';
const starText = document.createElement('p');
starText.textContent = 'GitHub에 별을 남겨 주시면 큰 힘이 됩니다.';
const starButton = (className, text, type) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    hideStar();
    if (type) chrome.runtime.sendMessage({ type }).catch(() => { });
  });
  return button;
};
const starRow = document.createElement('div');
starRow.className = 'star-row';
starRow.append(starButton('star-link star-never', '다시 보지 않기', 'starNever'), starButton('star-link star-later', '다음에'));
star.append(starTitle, starText, starButton('start star-open', 'GitHub에서 별 주기', 'starOpen'), starRow);
style.textContent += ".star{position:fixed;right:20px;bottom:20px;box-sizing:border-box;width:min(280px,calc(100vw - 40px));padding:18px;border:1px solid #e5e8eb;border-radius:18px;background:#fff;color:#191f28;font:14px/1.5 'Toss Product Sans',Pretendard,-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;letter-spacing:-.01em;word-break:keep-all;box-shadow:0 8px 24px rgba(0,23,51,.16)}.star[hidden]{display:none}.star strong{font-size:15px;font-weight:600}.star p{margin:4px 0 14px;font-size:13px;color:#6b7684}.star-open{width:100%;height:40px}.star-row{display:flex;justify-content:space-between;margin-top:8px}.star-link{height:28px;padding:0 4px;background:none;font-size:12px;color:#6b7684}.star-link:hover{color:#191f28}";
root.append(star);
let starTimer;
function hideStar() { clearTimeout(starTimer); star.hidden = true; }
// 누르지 않으면 20초 뒤 스스로 닫힌다. 마우스나 포커스가 올라가 있으면 기다린다
const closeStarLater = (ms) => { starTimer = setTimeout(() => { if (star.matches(':hover, :focus-within')) closeStarLater(5000); else hideStar(); }, ms); };
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'starPrompt') return;
  // 로그인 완료 안내가 사라진 뒤 표시한다. 그 사이 다른 작업을 시작했으면 표시하지 않는다
  setTimeout(() => {
    const shown = !status.textContent && host.isConnected && document.visibilityState === 'visible';
    if (shown) { star.hidden = false; clearTimeout(starTimer); closeStarLater(20000); }
    sendResponse({ shown });
  }, 3500);
  return true;
});
