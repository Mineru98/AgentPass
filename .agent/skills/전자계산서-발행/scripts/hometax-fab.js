// 홈택스 확장(HomeTexAutoLogin) 플로팅 버튼을 눌러 전자세금계산서 입력 화면까지 여는 헬퍼
// REPL 로드: const fab = new Function(await fs.readFile(경로, 'utf8'))()({ page, sleep, listBrowserTabs });
// 버튼은 closed shadow DOM 안에 있어 snapshot 과 locator 로 찾을 수 없다. 호스트 위치로 좌표를 계산해 누른다.
return ({ page, sleep, listBrowserTabs }) => {
  const read = () => page.evaluate(() => {
    const visible = (el) => !!(el && el.getClientRects().length);
    const norm = (s) => (s || '').replace(/\s+/g, '');
    const host = document.getElementById('hometax-floating-launcher');
    const r = host?.getBoundingClientRect();
    const links = [...document.querySelectorAll('a, button, [role="button"]')].filter(visible).map((a) => norm(a.textContent));
    const popups = [...document.querySelectorAll('.w2window')].filter(visible);
    const switchPopup = popups.find((w) => w.id.endsWith('_UTXPPAAA24'));
    const formTitle = document.getElementById('mf_txppWframe_lblTtl')?.textContent.trim() || '';
    const supplier = document.getElementById('mf_txppWframe_edtSplrTnmNmTop')?.value.trim() || '';
    const issue = [...document.querySelectorAll('#mf_txppWframe input[type="button"]')].some((b) => b.value.trim() === '발급하기' && visible(b));
    return {
      loaded: document.readyState === 'complete',
      tabVisible: document.visibilityState === 'visible',
      login: links.includes('로그아웃') ? 'in' : links.includes('로그인') ? 'out' : 'unknown',
      fab: r && r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
      form: issue && document.title.includes('건별발급') && !!supplier && formTitle !== '전자세금계산서',
      formTitle,
      supplier,
      businessCount: switchPopup ? [...switchPopup.querySelectorAll('[id$="_btn_bman"]')].filter(visible).length : 0,
      popupText: popups.map((w) => w.textContent.replace(/\s+/g, ' ').trim().slice(0, 300)),
    };
  }).catch(() => null); // 화면 전환 중이면 다음 확인에서 다시 읽는다

  const result = (status, s, extra = {}) => ({ status, formTitle: s?.formTitle, supplier: s?.supplier, popupText: s?.popupText, ...extra });

  // 클릭 지점이 실제로 플로팅 버튼 위인지 확인한 뒤에만 누른다
  const clickAt = async (x, y) => {
    const hit = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.id === 'hometax-floating-launcher', [x, y]);
    if (hit) await page.mouse.click(x, y);
    return hit;
  };

  // 바를 펼치고 유일한 실행 버튼(로그인 전: 홈택스 로그인, 로그인 후: 전자세금발행)을 누른다
  const pressMain = async () => {
    let s = await read();
    if (!s?.fab) return false;
    if (s.fab.w < 100) {
      if (!await clickAt(s.fab.x + s.fab.w - 18, s.fab.y + s.fab.h / 2)) return false;
      await sleep(400);
      s = await read();
    }
    // 버튼이 두 줄이면 공인인증서 버튼이 함께 보이는 상태이므로 누르지 않는다
    if (!s?.fab || s.fab.w < 100 || s.fab.h > 70) return false;
    return clickAt(s.fab.x + 27 + (s.fab.w - 64) / 2, s.fab.y + s.fab.h / 2);
  };

  // 실행 전 점검. 막는 사유가 없으면 null
  const precheck = async () => {
    const tabs = (await listBrowserTabs()).filter((t) => {
      try { const h = new URL(t.url).hostname; return h === 'hometax.go.kr' || h.endsWith('.hometax.go.kr'); } catch { return false; }
    });
    if (tabs.length > 1) return { status: 'MULTIPLE_TABS', count: tabs.length };
    let s = null;
    for (let i = 0; i < 20 && !(s?.loaded && s.login !== 'unknown' && s.fab); i++) { s = await read(); await sleep(500); }
    if (s?.form) return result('READY', s, { alreadyOpen: true });
    if (!s?.fab) return result('FAB_MISSING', s);
    if (!s.tabVisible) return result('TAB_HIDDEN', s);
    if (s.login === 'unknown') return result('UNKNOWN_LOGIN', s);
    return null;
  };

  // 클릭 없이 결과만 기다린다. RUNNING 이면 이 함수만 다시 부른다
  const waitInvoice = async (timeout = 95000) => {
    const end = Date.now() + timeout;
    let s, outSince = 0;
    while (Date.now() < end) {
      s = await read() || s;
      if (s?.form) return result('READY', s, { alreadyOpen: false });
      if (s?.businessCount > 1) return result('SELECT_BUSINESS', s, { count: s.businessCount });
      outSince = s?.login === 'out' ? outSince || Date.now() : 0;
      if (outSince && Date.now() - outSince > 5000) return result('LOGIN_REQUIRED', s);
      await sleep(500);
    }
    return result('RUNNING', s);
  };

  const openInvoice = async () => {
    const blocked = await precheck();
    if (blocked) return blocked;
    if ((await read())?.login !== 'in') return { status: 'LOGIN_REQUIRED' };
    await sleep(3500); // 로그인 직후 버튼이 전자세금발행으로 바뀌는 주기(3초)를 기다린다
    if (!await pressMain()) return { status: 'CLICK_FAILED' };
    return waitInvoice();
  };

  const waitLogin = async (timeout = 95000) => {
    const end = Date.now() + timeout;
    let since = 0;
    while (Date.now() < end) {
      since = (await read())?.login === 'in' ? since || Date.now() : 0;
      if (since && Date.now() - since >= 1500) return { status: 'LOGGED_IN' };
      await sleep(500);
    }
    return { status: 'AUTH_PENDING' };
  };

  // 휴대폰으로 네이버 인증 요청이 전송된다. 한 번만 부르고 이후에는 waitLogin 만 쓴다
  const requestLogin = async () => {
    const blocked = await precheck();
    if (blocked) return blocked;
    if ((await read())?.login === 'in') return { status: 'LOGGED_IN' };
    return { status: await pressMain() ? 'AUTH_REQUESTED' : 'CLICK_FAILED' };
  };

  return { read, precheck, openInvoice, waitInvoice, requestLogin, waitLogin };
};
