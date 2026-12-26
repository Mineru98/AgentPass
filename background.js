importScripts('hometax.js', 'vault.js', 'cert-fill.js', 'star.js');

// 열려 있는 홈택스 탭의 런처를 새 버전으로 바꾼다
async function reinjectLauncher() {
  const tabs = await chrome.tabs.query({ url: HOMETAX_URLS });
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => document.getElementById('hometax-floating-launcher')?.remove(),
      });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['floating.js'] });
    } catch (e) {
      console.warn('Floating UI reload failed', e);
    }
  }
}

// 보관함을 한 번 읽어 DB 형식을 맞추고 기한이 지난 암호를 지운다
function refreshVault() {
  vaultStatus().catch((e) => console.warn('Vault check failed', e));
}

chrome.runtime.onInstalled.addListener(() => {
  refreshVault();
  // 프로필에 남아 있을 수 있는 이전 저장 형식의 암호문을 지운다
  chrome.storage.local.remove('certVault');
  reinjectLauncher();
});
chrome.runtime.onStartup.addListener(refreshVault);

// 메인 페이지가 열려 있으면 그 탭으로 이동하고, 없으면 새 탭으로 연다. 아이콘 클릭과 설정 페이지의 버튼이 사용한다
async function openMainPage() {
  const [opened] = await findPageContexts('main.html');
  if (opened) {
    await chrome.tabs.update(opened.tabId, { active: true });
    await chrome.windows.update(opened.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('main.html') });
}
chrome.action.onClicked.addListener(openMainPage);

// 탭이나 창으로 열려 있는 이 확장 프로그램의 페이지
async function findPageContexts(page) {
  const url = chrome.runtime.getURL(page);
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  return contexts.filter((context) => context.documentUrl?.split(/[?#]/)[0] === url);
}

// 홈택스 자동 로그인: 흐름 전체를 background(service worker)에서 진행한다.
// 메인 페이지와 홈택스 런처는 시작 신호만 보낸다.

// 설정 페이지의 "네이버 간편인증"에서 저장한 값을 읽는다. 형식이 맞지 않으면 null
async function readNaverInfo() {
  const naverInfo = await profileRead();
  if (!naverInfo) return null;
  const digits = (s) => (s || '').replace(/\D/g, '');
  const name = (naverInfo.name || '').trim();
  const birth = digits(naverInfo.birth);
  const phone = digits(naverInfo.phone).replace(/^010(?=\d{8}$)/, '');
  return name && /^\d{8}$/.test(birth) && /^\d{8}$/.test(phone) ? { name, birth, phone } : null;
}

const HOMETAX_MAIN = 'https://hometax.go.kr/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function report(type, text, ok) {
  console.log(`[hometax] ${text}`);
  chrome.runtime.sendMessage({ type, text, ok }).catch(() => { });
}

// ---------- 메시지 처리 ----------
// 발신자 분류
// 'page': 이 확장 프로그램의 페이지
// 'hometax': 홈택스 탭의 최상위 프레임 content script
function senderKind(sender) {
  if (sender.url?.startsWith(chrome.runtime.getURL(''))) return 'page';
  const topFrameOfTab = sender.frameId === 0 && typeof sender.tab?.id === 'number';
  if (topFrameOfTab && isHometax(sender.url) && isHometax(sender.tab.url)) return 'hometax';
  return null;
}

async function handleStartAutoLogin(msg, sender) {
  let result;
  try {
    result = await run({ dryRun: !!msg.dryRun, originTabId: sender.tab?.id });
  } catch (e) {
    result = { ok: false, text: '실패: ' + e.message };
  }
  report('result', result.text, result.ok);
  return result;
}

// 홈택스 탭 중 하나라도 로그인돼 있으면 true. 동의하기 전에는 화면을 읽지 않는다
async function handleLoginState() {
  try {
    if (!await consentRead()) return false;
    const tabs = await chrome.tabs.query({ url: HOMETAX_URLS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        const states = await exec(tab.id, pageFindLoginEntry, [false]);
        if (states.includes('loggedIn')) return true;
      } catch (_) { }
    }
  } catch (_) { }
  return false;
}

async function handleCertAvailable(msg, sender) {
  try {
    if (!await consentRead()) return { available: false };
    return { available: !!(await certLocate(sender.tab.id)) };
  } catch (_) {
    return { available: false };
  }
}

// 암호화 암호 없이 쓸 수 있으면 바로 입력하고, 아니면 암호화 암호 입력 창을 연다
async function handleCertFill(msg, sender) {
  const tabId = sender.tab.id;
  const failed = { message: '자동 입력에 실패했습니다. 직접 입력해 주세요.' };
  try {
    if (!await consentRead()) return { message: '설정 페이지에서 안내를 확인하고 먼저 동의해 주세요.' };
    if (!await vaultStatus()) return { message: '설정 페이지에서 인증서 암호를 저장해 주세요.' };
    if (!await certLocate(tabId)) return { message: '인증서 암호 입력칸을 하나만 열어 주세요.' };
    const certPassword = await vaultRead();
    if (certPassword === null) {
      await openUnlockWindow(tabId);
      return { message: '암호화 암호 입력 창을 열었습니다.' };
    }
    const filled = await certFill(tabId, certPassword);
    return filled ? { message: '인증서 암호를 입력했습니다. 화면에서 확인해 주세요.' } : failed;
  } catch (_) {
    return failed;
  }
}

// 이미 열린 입력 창은 닫고 새로 연다
async function openUnlockWindow(tabId) {
  const opened = await findPageContexts('unlock.html');
  await Promise.all(opened.map((context) => chrome.tabs.remove(context.tabId).catch(() => { })));
  await chrome.windows.create({
    url: chrome.runtime.getURL(`unlock.html?tab=${tabId}`),
    type: 'popup',
    width: 380,
    height: 260,
  });
}

const MESSAGE_ROUTES = {
  startAutoLogin: { senders: ['page', 'hometax'], handle: handleStartAutoLogin },
  openMainPage: { senders: ['page'], handle: openMainPage },
  homeTaxLoginState: { senders: ['hometax'], handle: handleLoginState },
  openInvoice: { senders: ['hometax'], handle: handleOpenInvoice },
  CERT_AVAILABLE: { senders: ['hometax'], handle: handleCertAvailable },
  CERT_FILL: { senders: ['hometax'], handle: handleCertFill },
  starOpen: { senders: ['page', 'hometax'], handle: handleStarOpen },
  starNever: { senders: ['hometax'], handle: handleStarNever },
};

// 표에 없는 type 이거나 허용되지 않은 발신자면 응답하지 않는다
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = msg?.type;
  if (typeof type !== 'string' || !Object.hasOwn(MESSAGE_ROUTES, type)) return;
  const route = MESSAGE_ROUTES[type];
  if (!route.senders.includes(senderKind(sender))) return;
  route.handle(msg, sender).then(sendResponse);
  return true;
});

// ---------- 탭 준비 ----------
async function waitTabComplete(tabId, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete') return t;
    await sleep(300);
  }
  throw new Error('홈택스 페이지 로딩 시간 초과');
}

async function withRetry(fn, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(400); // "Tabs cannot be edited right now" 대응
    }
  }
}

async function getHometaxTab() {
  // 우선순위: 지금 보고 있는 창의 활성 홈택스 탭 > 아무 창의 활성 홈택스 탭 > 첫 홈택스 탭
  const [focused] = await chrome.tabs.query({ url: HOMETAX_URLS, active: true, lastFocusedWindow: true });
  const tabs = await chrome.tabs.query({ url: HOMETAX_URLS });
  let tab = focused || tabs.find((t) => t.active) || tabs[0];
  if (tab) {
    report('progress', '열려 있는 홈택스 탭으로 이동합니다.');
    await withRetry(() => chrome.tabs.update(tab.id, { active: true }));
    await withRetry(() => chrome.windows.update(tab.windowId, { focused: true }));
  } else {
    report('progress', '홈택스를 새 탭으로 엽니다.');
    tab = await withRetry(() => chrome.tabs.create({ url: HOMETAX_MAIN, active: true }));
  }
  return waitTabComplete(tab.id);
}

async function exec(tabId, func, args = [], allFrames = false) {
  const res = await chrome.scripting.executeScript({ target: { tabId, allFrames }, func, args });
  return res.map((r) => r.result);
}

// ---------- 페이지 안에서 실행되는 함수 (직렬화되어 주입됨) ----------

// 메인 프레임: 로그인 상태 확인 + "개인용 간편인증" 클릭
// doClick=false 면 상태만 확인
function pageFindLoginEntry(doClick) {
  const norm = (s) => (s || '').replace(/\s+/g, '');
  const visible = (el) => !!(el && el.getClientRects().length && el.offsetWidth > 0);
  // 화면을 내리면 홈택스가 상단 줄(.top_info)을 통째로 숨긴다. 이때는 그 안에서 개별로 숨긴 항목만 숨김으로 본다
  const shown = (el) => {
    if (!el) return false;
    if (el.getClientRects().length) return true;
    const bar = el.closest('.top_info');
    if (!bar || bar.getClientRects().length) return false;
    for (let e = el; e && e !== bar; e = e.parentElement) {
      const css = getComputedStyle(e);
      if (css.display === 'none' || css.visibility !== 'visible') return false;
    }
    return true;
  };
  if (document.readyState !== 'complete') return 'notReady';
  const links = [...document.querySelectorAll('a, button, [role="button"]')];
  const hasLogout = links.some((a) => norm(a.textContent) === '로그아웃' && shown(a));
  const hasLogin = links.some((a) => norm(a.textContent) === '로그인' && shown(a));
  if (hasLogout && !hasLogin) return 'loggedIn';
  // 간편인증 창이 이미 떠 있으면 클릭 불필요
  const oacx = [...document.querySelectorAll('iframe')].find((f) => /\/oacx\//.test(f.src || '') && visible(f));
  if (oacx) return 'opened';
  const entry = document.getElementById('mf_txppWframe_loginboxFrame_anchor23')
    || links.find((a) => norm(a.textContent) === '개인용간편인증' && visible(a));
  if (!entry || !visible(entry)) return 'notFound';
  if (!doClick) return 'found';
  entry.scrollIntoView({ block: 'center' });
  const r = entry.getBoundingClientRect();
  const opt = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((t) =>
    entry.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, opt)));
  entry.click();
  return 'clicked';
}

// 간편인증 iframe 이 떴는지(네이버 버튼까지 렌더링됐는지) 확인
function frameHasNaver() {
  return /\/oacx\//.test(location.pathname) && !!document.querySelector('span.label-nm');
}

// 간편인증 iframe(/oacx/): 네이버 선택 -> 정보 입력 -> 동의 -> 인증 요청
async function frameDoNaverAuth(info, dryRun) {
  const onHometax = location.hostname === 'hometax.go.kr' || location.hostname.endsWith('.hometax.go.kr');
  if (location.protocol !== 'https:' || !onHometax || !location.pathname.includes('/oacx/')) return null;

  const naver = document.querySelector('span.label-nm[aria-label="네이버"]')
    || [...document.querySelectorAll('span.label-nm, [role="button"]')].find((e) => e.textContent.trim() === '네이버');
  if (!naver) return null; // 이 프레임이 아님(또는 아직 로딩 중)

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);

  // 1) 네이버 선택 (목록 순서가 매번 랜덤이므로 위치가 아닌 aria-label 로 찾음)
  naver.scrollIntoView({ block: 'center' });
  naver.click();
  await sleep(400);
  const selected = !!naver.closest('li')?.className.includes('on') || /네이버/.test(document.querySelector('.title, header, h1')?.textContent || '');

  // 2) 본인인증 정보 입력
  const setVal = (el, v) => {
    if (!el) throw new Error('입력칸을 찾을 수 없습니다.');
    el.focus();
    el.value = v;
    ['input', 'change', 'keyup', 'blur'].forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));
  };
  setVal($('oacx_name'), info.name);
  setVal($('oacx_birth'), info.birth);
  setVal($('oacx_phone2'), info.phone);

  // 3) 필수 동의 항목만 체크 (개인정보 이용, 제3자정보제공)
  // 전체동의는 선택 항목이 추가되면 함께 체크되므로 누르지 않는다
  const required = ['privacy', 'policy4'];
  required.forEach((id) => { const c = $(id); if (c && !c.checked) c.click(); });
  await sleep(200);
  const agreed = required.every((id) => !!$(id)?.checked);

  // 결과는 화면과 콘솔에 표시되므로 본인정보 값은 담지 않고 입력 여부만 알린다
  const state = {
    naverSelected: selected,
    nameFilled: $('oacx_name').value === info.name,
    birthFilled: $('oacx_birth').value === info.birth,
    phoneFilled: $('oacx_phone2').value === info.phone,
    agreed
  };
  if (dryRun) return { ...state, requested: false };

  // 4) 인증 요청
  const reqBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, '') === '인증요청');
  if (!reqBtn) throw new Error('인증 요청 버튼을 찾을 수 없습니다.');
  const requestedAt = Date.now(); reqBtn.click();
  await sleep(1500);

  // 결과: 안내 팝업(오류) 또는 "인증 완료" 대기 화면
  const alertText = [...document.querySelectorAll('[role="dialog"], .alert, .layer-pop, .pop')]
    .filter((d) => d.getClientRects().length).map((d) => d.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
  const waitingDone = [...document.querySelectorAll('button')].some((b) => b.textContent.replace(/\s+/g, '') === '인증완료' && b.getClientRects().length);
  return { ...state, requested: true, requestedAt, waitingDone, alertText };
}

// ---------- 메인 흐름 ----------
async function run({ dryRun, originTabId }) {
  const info = await readNaverInfo();
  if (!info) return { ok: false, needsSetup: true, text: '설정 페이지에서 안내에 동의한 뒤 이름, 생년월일 8자리, 휴대폰 번호를 저장해 주세요.' };
  const tab = await getHometaxTab();
  const uiTabs = [...new Set([originTabId, tab.id].filter(Number.isInteger))];
  const notify = (type, text) => uiTabs.forEach((id) => chrome.tabs.sendMessage(id, { type, text }).catch(() => { }));
  try {

    // 로그인 상태 확인 + 개인용 간편인증 클릭
    // 새 탭 직후엔 버튼이 보여도 클릭 핸들러가 아직 안 붙어 클릭이 무시될 수 있음
    // -> 버튼이 안정적으로 보인 뒤 클릭하고, 간편인증 창이 실제로 뜨는지 확인, 안 뜨면 재클릭
    report('progress', '로그인 상태를 확인합니다.');
    const safeExec = async (...a) => { try { return await exec(tab.id, ...a); } catch (e) { return []; } };
    const deadline = Date.now() + 40000;
    let navigated = false, stableSince = 0, loggedSince = 0, clicks = 0, opened = false;
    while (Date.now() < deadline && !opened) {
      const [state] = await safeExec(pageFindLoginEntry, [false]);
      // 로딩 중 순간적인 헤더 상태에 속지 않도록 1.5초 이상 유지될 때만 로그인으로 판정
      if (state === 'loggedIn') {
        if (!loggedSince) loggedSince = Date.now();
        if (Date.now() - loggedSince >= 1500) return { ok: true, text: '이미 로그인되어 있습니다.' };
        await sleep(250);
        continue;
      }
      loggedSince = 0;
      if (state === 'opened') { opened = true; break; }
      if (state !== 'found') {
        stableSince = 0;
        if (!navigated && Date.now() > deadline - 30000) {
          navigated = true;
          report('progress', '메인 화면으로 이동합니다.');
          await chrome.tabs.update(tab.id, { url: HOMETAX_MAIN });
          await waitTabComplete(tab.id);
        }
        await sleep(300);
        continue;
      }
      if (!stableSince) stableSince = Date.now();
      if (Date.now() - stableSince < 800) { await sleep(200); continue; } // 버튼이 0.8초 이상 유지된 뒤 클릭

      clicks++;
      report('progress', `"개인용 간편인증" 클릭 (${clicks}회)`);
      await safeExec(pageFindLoginEntry, [true]);
      // 최대 4초간 간편인증 창(네이버 버튼) 출현 확인
      for (let w = 0; w < 20 && !opened; w++) {
        await sleep(200);
        const fr = await safeExec(frameHasNaver, [], true);
        if (fr.some(Boolean)) opened = true;
      }
      if (!opened) { stableSince = 0; await sleep(500); }
    }
    if (!opened) throw new Error('"개인용 간편인증" 창이 열리지 않았습니다. (클릭 ' + clicks + '회)');

    // 간편인증 iframe 로딩 대기 후 네이버 인증 진행
    report('progress', '간편인증 화면 로딩을 기다립니다.');
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      let results;
      try {
        results = await exec(tab.id, frameDoNaverAuth, [info, dryRun], true);
      } catch (e) {
        continue; // 프레임 교체 중 등 일시 오류
      }
      const r = results.find((x) => x);
      if (!r) continue;

      if (dryRun) return { ok: true, text: '[테스트] 입력 완료 ' + JSON.stringify(r), clicks };
      if (r.waitingDone || (r.requested && !r.alertText)) {
        const finish = (ok, text) => { notify('hometaxProgress', text); return { ok, text }; };
        const countDown = async (target, label) => {
          while (Date.now() < target) {
            const remaining = target - Date.now();
            const text = `${label} ${Math.ceil(remaining / 1000)}초`;
            notify('hometaxProgress', text);
            report('progress', text);
            await sleep(Math.min(1000, Math.max(1, remaining)));
          }
        };
        let target = r.requestedAt + 9000;
        for (let attempt = 0; attempt <= 5; attempt++) {
          await countDown(target, attempt ? `인증 완료 재시도 ${attempt}/5까지` : '인증 완료 자동 클릭까지');
          notify('hometaxProgress', '인증 완료 클릭 중...');
          const done = await safeExec(() => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.replace(/\s+/g, '') === '인증완료' && e.getClientRects().length && !e.disabled); if (!b) return false; b.click(); return true; }, [], true);
          if (!done.some(Boolean)) return finish(false, '인증 완료 버튼을 찾지 못했습니다. 화면을 확인하세요.');
          let dismissed = false;
          for (let i = 0; i < 40; i++) {
            await sleep(500);
            const [state] = await safeExec(pageFindLoginEntry, [false]);
            if (state === 'loggedIn') {
              starAfterLogin(tab.id).catch(() => { });
              return finish(true, '로그인이 완료되었습니다.');
            }
            const alerts = await safeExec(() => { const content = document.querySelector('#alertContent'); if (!content || !content.getClientRects().length) return null; if (!/서명되지 않았습니다/.test(content.textContent)) return 'other'; const dialog = content.closest('[role="dialog"]'); const button = dialog && [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === '확인' && b.getClientRects().length && !b.disabled); if (!button) return 'noButton'; button.click(); return 'dismissed'; }, [], true);
            if (alerts.includes('other')) return finish(false, '인증 안내를 확인하세요.');
            if (alerts.includes('noButton')) return finish(false, '미서명 안내의 확인 버튼을 찾지 못했습니다.');
            if (alerts.includes('dismissed')) { dismissed = true; break; }

          }
          if (!dismissed) return finish(false, '인증 결과를 확인하지 못했습니다. 화면을 확인하세요.');
          if (attempt === 5) return finish(false, '미서명으로 재시도 5회를 마쳤습니다.');
          target = Date.now() + 10000;

        }

      }
      return { ok: false, text: '인증 요청 결과를 확인하세요.' };
    }
    throw new Error('간편인증 화면(네이버 버튼)을 찾지 못했습니다.');
  } finally { notify('hometaxFinished'); }
}

// ---------- 전자세금발행: 사업자 상태 확인 -> 필요 시 전환 -> 건별발급 입력 화면 열기 ----------
const INVOICE_MENU_ID = '4601010100'; // 전자(세금)계산서 건별발급
let invoiceRunning = false;

async function handleOpenInvoice(msg, sender) {
  if (invoiceRunning) return { ok: false, text: '이미 이동을 진행하고 있습니다.' };
  invoiceRunning = true;
  let result;
  try {
    await requireConsent();
    result = await openInvoice(sender.tab?.id);
  } catch (e) {
    result = { ok: false, text: '실패: ' + e.message };
  } finally {
    invoiceRunning = false;
  }
  if (result.ok) starCountUse().catch(() => { });
  report('result', result.text, result.ok);
  return result;
}

// 메인 프레임: 'business' | 'personal' | 'loggedOut' | 'unknown' | 'notReady'
function pageBusinessState() {
  const norm = (s) => (s || '').replace(/\s+/g, '');
  const visible = (el) => !!(el && el.getClientRects().length);
  // 화면을 내리면 홈택스가 상단 줄(.top_info)을 통째로 숨긴다. 이때는 그 안에서 개별로 숨긴 항목만 숨김으로 본다
  const shown = (el) => {
    if (!el) return false;
    if (el.getClientRects().length) return true;
    const bar = el.closest('.top_info');
    if (!bar || bar.getClientRects().length) return false;
    for (let e = el; e && e !== bar; e = e.parentElement) {
      const css = getComputedStyle(e);
      if (css.display === 'none' || css.visibility !== 'visible') return false;
    }
    return true;
  };
  if (document.readyState !== 'complete') return 'notReady';
  const links = [...document.querySelectorAll('a, button, [role="button"]')].filter(shown).map((a) => norm(a.textContent));
  if (!links.includes('로그아웃')) return links.includes('로그인') ? 'loggedOut' : 'notReady';
  const btn = document.getElementById('mf_wfHeader_group1508');
  const label = shown(btn) ? norm(btn.value || btn.textContent) : '';
  const user = document.getElementById('mf_txppWframe_userName'); // 메인 화면에만 있음
  const userType = visible(user) ? norm(user.textContent) : '';
  const byLabel = label === '개인으로전환' ? 'business' : label === '사업자전환' ? 'personal' : '';
  const byUser = /사업자$/.test(userType) ? 'business' : userType === '개인' ? 'personal' : '';
  // 로딩 직후에는 사업자 상태여도 헤더 버튼이 잠깐 "사업자전환"으로 보인다
  if (byLabel && byUser && byLabel !== byUser) return 'notReady';
  return byLabel || byUser || 'unknown';
}

function pageOpenBusinessSwitch() {
  const popup = document.querySelector('.w2window[id$="_UTXPPAAA24"]');
  if (popup && popup.getClientRects().length) return true;
  const btn = document.getElementById('mf_wfHeader_group1508');
  if (!btn || (btn.value || btn.textContent).replace(/\s+/g, '') !== '사업자전환') return false;
  btn.click();
  return true;
}

// 전환 창의 사업자 목록 수. 창이 없으면 -1
function pageCountBusinesses() {
  const popup = document.querySelector('.w2window[id$="_UTXPPAAA24"]');
  if (!popup || !popup.getClientRects().length) return -1;
  return [...popup.querySelectorAll('[id$="_btn_bman"]')].filter((b) => b.getClientRects().length).length;
}

function pageSelectOnlyBusiness() {
  const buttons = [...document.querySelectorAll('.w2window[id$="_UTXPPAAA24"] [id$="_btn_bman"]')].filter((b) => b.getClientRects().length);
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return true;
}

function pageConfirmBusinessSwitch() {
  const dialog = [...document.querySelectorAll('.w2window[id*="_UTXPPAAA24_wframe_confirm"]')]
    .filter((d) => d.getClientRects().length && /선택한 사업장으로 전환합니다/.test(d.textContent)).pop();
  const button = dialog?.querySelector('[id$="_btn_confirm"]');
  if (!button) return false;
  button.click();
  return true;
}

// 발급 단계: 'form' 입력 화면 | 'formLoading' 공급자 정보 로딩 중 | 'guide' 인증서 안내 창 | 'popup' 그 외 창 | 'other'
// 화면이 바뀌어도 주소가 그대로인 경우가 있어 주소가 아닌 화면 요소로 판정한다
function pageInvoiceStage() {
  const visible = (el) => !!(el && el.getClientRects().length);
  if (document.readyState !== 'complete') return 'notReady';
  const popups = [...document.querySelectorAll('.w2window')].filter(visible);
  if (popups.some((w) => w.id.endsWith('_UTEETZZD02'))) return 'guide';
  const issue = [...document.querySelectorAll('#mf_txppWframe input[type="button"]')].some((b) => b.value.trim() === '발급하기' && visible(b));
  if (issue && document.title.includes('건별발급')) {
    const supplier = document.getElementById('mf_txppWframe_edtSplrTnmNmTop');
    // 로딩이 끝나면 제목이 "전자세금계산서 일반(사업자)"처럼 바뀌고 공급자 상호가 채워진다
    const title = document.getElementById('mf_txppWframe_lblTtl')?.textContent.trim();
    return title === '전자세금계산서' && !supplier?.value ? 'formLoading' : 'form';
  }
  return popups.length ? 'popup' : 'other';
}

function pageConfirmInvoiceGuide() {
  const button = [...document.querySelectorAll('.w2window[id$="_UTEETZZD02"] [id$="_btnProcess"]')].find((b) => b.getClientRects().length);
  if (!button) return false;
  button.click();
  return true;
}

function pageClickMenu(menuId) {
  const menu = document.getElementById('menuAtag_' + menuId) || document.getElementById('combineMenuAtag_' + menuId);
  if (!menu) return false;
  menu.click();
  return true;
}

async function openInvoice(originTabId) {
  const tab = await getHometaxTab();
  const uiTabs = [...new Set([originTabId, tab.id].filter(Number.isInteger))];
  const notify = (text, done = false) => {
    if (!done) report('progress', text);
    uiTabs.forEach((id) => chrome.tabs.sendMessage(id, { type: 'hometaxInvoice', text, done }).catch(() => { }));
  };
  const finish = (ok, text) => { notify(text, true); return { ok, text }; };
  // 화면 전환 중 주입 실패는 undefined 로 돌려 다음 폴링에서 재시도한다
  const call = async (func, ...args) => { try { return (await exec(tab.id, func, args))[0]; } catch (_) { return undefined; } };
  const waitFor = async (check, timeout, interval = 300) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) return true;
      await sleep(interval);
    }
    return false;
  };
  // 같은 상태가 1.5초 이상 유지될 때만 확정한다
  const stableState = async (accept, timeout) => {
    let current, since = 0;
    const settled = await waitFor(async () => {
      const state = await call(pageBusinessState);
      if (state !== current) { current = state; since = Date.now(); }
      return accept.includes(state) && Date.now() - since >= 1500;
    }, timeout);
    return settled ? current : null;
  };

  try {
    notify('사업자 전환 여부를 확인합니다.');
    const known = ['business', 'personal', 'loggedOut'];
    let state = await stableState(known, 10000);
    if (!state) {
      notify('메인 화면으로 이동해 다시 확인합니다.');
      await chrome.tabs.update(tab.id, { url: HOMETAX_MAIN });
      state = await stableState(known, 25000);
    }
    if (!state) return finish(false, '개인/사업자 상태를 확인하지 못했습니다. 화면을 확인하세요.');
    if (state === 'loggedOut') return finish(false, '로그인이 필요합니다. 로그인 후 다시 눌러 주세요.');

    if (state === 'personal') {
      notify('개인 상태입니다. 사업자로 전환합니다.');
      if (!await call(pageOpenBusinessSwitch)) return finish(false, '사업자전환 버튼을 찾지 못했습니다.');
      let count = -1, countSince = 0;
      const listed = await waitFor(async () => {
        const n = (await call(pageCountBusinesses)) ?? -1;
        if (n !== count) { count = n; countSince = Date.now(); }
        return n > 0 && Date.now() - countSince >= 800;
      }, 15000);
      if (!listed) return finish(false, '전환할 사업자를 찾지 못했습니다. 화면을 확인하세요.');
      if (count > 1) return finish(false, `사업자가 ${count}개입니다. 직접 선택해 전환한 뒤 다시 눌러 주세요.`);
      if (!await call(pageSelectOnlyBusiness)) return finish(false, '사업자를 선택하지 못했습니다. 화면을 확인하세요.');
      if (!await waitFor(() => call(pageConfirmBusinessSwitch), 10000)) return finish(false, '사업자 전환 확인 창을 찾지 못했습니다.');
      if (!await stableState(['business'], 30000)) return finish(false, '사업자 전환을 확인하지 못했습니다. 화면을 확인하세요.');
    }

    // 이미 발급 화면이면 작성 중인 내용을 지키기 위해 다시 열지 않는다
    if (await call(pageInvoiceStage) === 'form') return finish(true, '이미 전자세금계산서 입력 화면입니다.');

    notify('전자세금계산서 발급 화면으로 이동합니다.');
    let stage, menuClicks = 0, menuRetryAt = 0, guideRetryAt = 0, loadingSince = 0;
    const arrived = await waitFor(async () => {
      stage = await call(pageInvoiceStage);
      if (stage === 'form') return true;
      if (stage !== 'formLoading') loadingSince = 0;
      else if (!loadingSince) loadingSince = Date.now();
      else if (Date.now() - loadingSince > 12000) {
        // 홈택스 로딩이 간헐적으로 끝나지 않아 입력 전 빈 화면을 다시 연다
        notify('홈택스 로딩이 멈춰 다시 엽니다.');
        await chrome.tabs.update(tab.id, { url: HOMETAX_MAIN });
        await stableState(['business'], 25000);
        loadingSince = menuRetryAt = guideRetryAt = 0;
        return false;
      }
      if (stage === 'guide' && Date.now() >= guideRetryAt && await call(pageConfirmInvoiceGuide)) {
        notify('인증서 안내를 확인하고 입력 화면을 엽니다.');
        guideRetryAt = Date.now() + 3000;
        menuRetryAt = Date.now() + 15000;
      } else if (stage === 'other' && menuClicks < 3 && Date.now() >= menuRetryAt && await call(pageClickMenu, INVOICE_MENU_ID)) {
        menuClicks++;
        menuRetryAt = Date.now() + 10000;
      }
      return false;
    }, 90000);
    if (arrived) return finish(true, '전자세금계산서 입력 화면을 열었습니다.');
    return finish(false, stage === 'popup' ? '홈택스 안내 창이 떠 있어 멈췄습니다. 내용을 확인하세요.' : '입력 화면을 열지 못했습니다. 화면을 확인하세요.');
  } catch (e) {
    return finish(false, '실패: ' + e.message);
  }
}
