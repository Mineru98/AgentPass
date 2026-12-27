// Aside REPL 전용. 설정을 변경하거나 로그인하지 않는다. 실제 입력값은 탭 밖으로 반환하지 않는다.
return ({ tabs, openTab, closeTab, listBrowserTabs, attachBrowserTab, snapshot, sleep }) => {
  const names = /^(AgentPass( \(홈택스 자동 로그인\))?|홈택스 자동 로그인)$/;
  const existing = async url => {
    const attached = tabs.find(t => t.url() === url);
    if (attached) return attached;
    const tab = (await listBrowserTabs()).find(t => t.url === url);
    return tab ? attachBrowserTab(tab.targetId) : null;
  };

  async function open() {
    const managerUrl = 'chrome://extensions/';
    const old = await existing(managerUrl);
    const manager = old || await openTab(managerUrl);
    let id;
    try {
      await snapshot(manager, { interactive: true });
      const cards = manager.locator('extensions-item').filter({ has: manager.getByRole('heading', { name: names }) });
      const count = await cards.count();
      if (count !== 1) return { status: count ? 'AMBIGUOUS' : 'NOT_FOUND' };
      const enabled = await cards.getByRole('switch').getAttribute('aria-checked', { timeout: 2500 });
      if (enabled !== 'true') return { status: enabled === 'false' ? 'DISABLED' : 'UNKNOWN' };
      id = await cards.getAttribute('id');
      if (!/^[a-p]{32}$/.test(id || '')) return { status: 'UNKNOWN' };
    } finally {
      if (!old) await closeTab(manager);
    }
    const url = `chrome-extension://${id}/options.html`;
    const previous = await existing(url);
    const tab = previous || await openTab(url);
    const target = { tab, url, opened: !previous };
    await snapshot(tab, { selector: 'h1' });
    if (tab.url() !== url || !await tab.getByRole('heading', { level: 1, name: /^(AgentPass|홈택스 자동 로그인) 설정$/ }).count()) {
      if (!previous) await closeTab(tab);
      return { status: 'UNKNOWN' };
    }
    return { ...target, status: 'OPEN' };
  }

  // DOM에서 네이버 항목의 형식만 검사한다. 암호 입력란, 저장소, 확장 내부 API는 사용하지 않는다.
  async function check(target) {
    const { tab, url } = target;
    if (target.status !== 'OPEN' || !tab || tab.url() !== url) return { status: 'UNKNOWN' };
    const read = () => tab.evaluate(expected => {
      if (location.href !== expected) return { status: 'UNKNOWN' };
      const byId = id => document.getElementById(id);
      const visible = el => !!el?.getClientRects().length;
      if (visible(byId('consentCard'))) return { status: 'CONSENT' };
      const fields = ['naverName', 'naverBirth', 'naverPhone'].map(byId);
      if (!fields.every(visible)) return { status: 'LOADING' };
      const message = byId('naverStatus')?.textContent || '';
      if (/실패|못했/.test(message)) return { status: 'PROFILE_ERROR' };
      const digits = el => el.value.replace(/\D/g, '');
      const missing = [];
      if (!fields[0].value.trim()) missing.push('이름');
      if (!/^\d{8}$/.test(digits(fields[1]))) missing.push('생년월일');
      if (!/^(010)?\d{8}$/.test(digits(fields[2]))) missing.push('휴대폰 번호');
      const label = byId('vaultStatus')?.textContent.trim() || '';
      const certificate = /^저장됨/.test(label) ? 'SAVED' : /저장된 인증서 암호가 없습니다|삭제했습니다/.test(label) ? 'EMPTY' : 'UNKNOWN';
      return { status: missing.length ? 'PROFILE_NEEDED' : 'PROFILE_READY', missing, certificate };
    }, url);
    let result = await read();
    // 비동기 복원 중인 빈 칸을 미등록으로 단정하지 않는다.
    for (let i = 0; i < 5 && (result.status === 'LOADING' || result.status === 'PROFILE_NEEDED' || result.certificate === 'UNKNOWN'); i++) {
      await sleep(250);
      result = await read();
    }
    return result.status === 'LOADING' ? { status: 'UNKNOWN' } : result;
  }
  return { open, check };
};
